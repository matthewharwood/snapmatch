import {
  AcceptedCommandReceiptSchema,
  type Command,
  type CommandReceipt,
  CommandReceiptSchema,
  CommandSchema,
  CURRENT_SCHEMA_VERSION,
  type Game,
  GameSchema,
  gamePath,
  MAX_GAME_PARTICIPANTS,
  type Participant,
  ParticipantSchema,
  type PlayerSession,
  type PlayerSessionId,
  PlayerSessionSchema,
  PURGE_DELAY_MS,
  participantPath,
  playerSessionPath,
  RejectedCommandReceiptSchema,
  type RemoteCommand,
  RemoteCommandSchema,
  type ResolvedTimestamp,
  ResolvedTimestampSchema,
  reduceAuthoritativeCommand,
  SessionBindingSchema,
  sessionBindingPath,
  type Vote,
  VoteSchema,
} from "@snapmatch/schemas";
import {
  collection,
  type DocumentData,
  type DocumentReference,
  doc,
  type Firestore,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  type Transaction,
  where,
  writeBatch,
} from "firebase/firestore";

import { decodeFirestoreDocument, encodeFirestoreDocument } from "./firestore-document";
import {
  commandDocumentPath,
  encodeRemoteCommandCreate,
  hasSameImmutableCommandIdentity,
  hasSameReceiptIdentity,
  ownReceiptDocumentPath,
} from "./snapmatch-command-transport";

const SESSION_LIFETIME_MS = 24 * 60 * 60 * 1_000;
const PRESENCE_LEASE_MS = 90_000;
const DISCONNECT_GRACE_MS = 15_000;

function resolvedAt(epochMilliseconds: number): ResolvedTimestamp {
  return ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });
}

function proposedNow(): ResolvedTimestamp {
  return resolvedAt(Date.now());
}

function plus(value: ResolvedTimestamp, milliseconds: number): ResolvedTimestamp {
  return resolvedAt(value.epochMilliseconds + milliseconds);
}

function withServerTimestamp(
  document: Record<string, unknown>,
  field: string,
): Record<string, unknown> {
  return { ...document, [field]: serverTimestamp() };
}

function encodeReceipt(receipt: CommandReceipt): Record<string, unknown> {
  const encoded = encodeFirestoreDocument(CommandReceiptSchema, receipt);
  return withServerTimestamp(encoded, receipt.outcome === "accepted" ? "acceptedAt" : "rejectedAt");
}

function encodeGame(game: Game, created: boolean): Record<string, unknown> {
  const encoded = encodeFirestoreDocument(GameSchema, game);
  return created ? encoded : withServerTimestamp(encoded, "updatedAt");
}

function encodePlayerWithServerUpdate(player: PlayerSession): Record<string, unknown> {
  return withServerTimestamp(encodeFirestoreDocument(PlayerSessionSchema, player), "updatedAt");
}

function initialParticipant(
  command: RemoteCommand,
  player: PlayerSession,
  game: Game,
  processedAt: ResolvedTimestamp,
): Participant {
  let performerSide: "left" | "right" | null = null;
  if (game.leftPerformerSessionId === command.actorSessionId) {
    performerSide = "left";
  } else if (game.rightPerformerSessionId === command.actorSessionId) {
    performerSide = "right";
  }
  return ParticipantSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    playerSessionId: command.actorSessionId,
    displayNameSnapshot: player.displayName,
    role: performerSide === null ? "audience" : "performer",
    performerSide,
    joinedAt: processedAt,
    readyAt: null,
    rosterRevision: game.revision,
    voteEligible: false,
    votingWindowId: null,
    mediaConsent: {
      camera: "unknown",
      microphone: "unknown",
      audienceReactionOptIn: false,
    },
    mediaReadiness: "permission-needed",
    disconnectedAt: null,
    disconnectGraceEndsAt: null,
    expiresAt: null,
    purgeAt: game.purgeAt,
  });
}

function membershipPlayer(
  player: PlayerSession,
  participant: Participant,
  game: Game,
  processedAt: ResolvedTimestamp,
): PlayerSession {
  if (player.state !== "lobby") throw new Error("Only a lobby PlayerSession can join a Game");
  let gameRole: "audience" | "performer-left" | "performer-right" = "audience";
  if (participant.role === "performer") {
    gameRole = participant.performerSide === "left" ? "performer-left" : "performer-right";
  }
  return PlayerSessionSchema.parse({
    ...player,
    state: "game",
    currentGameId: game.id,
    gameRole,
    revision: player.revision + 1,
    updatedAt: processedAt,
  });
}

function lobbyPlayer(player: PlayerSession, processedAt: ResolvedTimestamp): PlayerSession {
  if (player.state === "expired" || player.state === "abandoned" || player.currentGameId === null) {
    throw new Error("Only an active Game PlayerSession can return to the lobby");
  }
  return PlayerSessionSchema.parse({
    ...player,
    state: "lobby",
    currentGameId: null,
    gameRole: null,
    revision: player.revision + 1,
    updatedAt: processedAt,
  });
}

function expireParticipant(participant: Participant, expiresAt: ResolvedTimestamp): Participant {
  return ParticipantSchema.parse({
    ...participant,
    expiresAt,
    purgeAt: plus(expiresAt, PURGE_DELAY_MS),
  });
}

function acceptedSessionReceipt(command: Command, processedAt: ResolvedTimestamp): CommandReceipt {
  return AcceptedCommandReceiptSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId: command.commandId,
    actorSessionId: command.actorSessionId,
    targetType: command.targetType,
    targetId: command.targetId,
    commandKind: command.kind,
    payloadHash: command.payloadHash,
    acceptedRevision: 0,
    expiresAt: command.expiresAt,
    purgeAt: command.purgeAt,
    outcome: "accepted",
    acceptedAt: processedAt,
  });
}

function rejectedSessionReceipt(
  command: RemoteCommand,
  processedAt: ResolvedTimestamp,
): Extract<CommandReceipt, { outcome: "rejected" }> {
  return RejectedCommandReceiptSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId: command.commandId,
    actorSessionId: command.actorSessionId,
    targetType: command.targetType,
    targetId: command.targetId,
    commandKind: command.kind,
    payloadHash: command.payloadHash,
    acceptedRevision: null,
    expiresAt: command.expiresAt,
    purgeAt: command.purgeAt,
    outcome: "rejected",
    code: "conflict",
    message: "Leave or abort the active Game before abandoning this browser session",
    observedGameRevision: null,
    observedGameStatus: null,
    observedGamePhase: null,
    rejectedAt: processedAt,
  });
}

export async function bootstrapPlayerSession(
  firestore: Firestore,
  authUid: string,
  rawCommand: unknown,
): Promise<CommandReceipt> {
  const command = CommandSchema.parse(rawCommand);
  if (command.kind !== "create-session") {
    throw new Error("Session bootstrap requires create-session");
  }
  const receiptReference = doc(firestore, ownReceiptDocumentPath(command));
  const playerReference = doc(
    firestore,
    playerSessionPath(command.worldId, command.actorSessionId),
  );
  // PlayerSession reads are public to authenticated lobby clients. Use that
  // document as the idempotence discriminator because the private receipt is
  // intentionally unreadable until the atomic binding bootstrap exists.
  const existingPlayer = await getDoc(playerReference);
  if (existingPlayer.exists()) {
    decodeFirestoreDocument(PlayerSessionSchema, existingPlayer.data());
    const existingReceipt = await getDoc(receiptReference);
    if (!existingReceipt.exists()) {
      throw new Error("Existing PlayerSession is missing its atomic bootstrap receipt");
    }
    const receipt = decodeFirestoreDocument(CommandReceiptSchema, existingReceipt.data());
    if (!hasSameReceiptIdentity(command, receipt)) {
      throw new Error("Existing session receipt conflicts with the bootstrap command");
    }
    return receipt;
  }
  const processedAt = proposedNow();
  const bindingExpiresAt = plus(processedAt, SESSION_LIFETIME_MS);
  const binding = SessionBindingSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    playerSessionId: command.actorSessionId,
    authUid,
    tabClaimIdHash: command.payload.tabClaimIdHash,
    createdAt: processedAt,
    expiresAt: bindingExpiresAt,
    purgeAt: plus(bindingExpiresAt, PURGE_DELAY_MS),
  });
  const player = PlayerSessionSchema.parse({
    id: command.actorSessionId,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    displayName: command.payload.displayName,
    state: "lobby",
    currentGameId: null,
    gameRole: null,
    revision: 0,
    createdAt: processedAt,
    updatedAt: processedAt,
    lastSeenAt: processedAt,
    leaseExpiresAt: plus(processedAt, PRESENCE_LEASE_MS),
    expiresAt: null,
    purgeAt: binding.purgeAt,
    mediaReadiness: "permission-needed",
  });
  const receipt = acceptedSessionReceipt(command, processedAt);
  const batch = writeBatch(firestore);
  batch.set(
    doc(firestore, sessionBindingPath(command.worldId, command.actorSessionId)),
    withServerTimestamp(encodeFirestoreDocument(SessionBindingSchema, binding), "createdAt"),
  );
  batch.set(playerReference, encodeFirestoreDocument(PlayerSessionSchema, player));
  batch.set(doc(firestore, commandDocumentPath(command)), encodeRemoteCommandCreate(command));
  batch.set(receiptReference, encodeReceipt(receipt));
  try {
    await batch.commit();
    return receipt;
  } catch (error) {
    // A retry may race the first successful batch. Only an exact immutable
    // receipt converts that race into success.
    const raced = await getDoc(receiptReference);
    if (!raced.exists()) throw error;
    const racedReceipt = decodeFirestoreDocument(CommandReceiptSchema, raced.data());
    if (!hasSameReceiptIdentity(command, racedReceipt)) throw error;
    return racedReceipt;
  }
}

export async function bootstrapGame(
  firestore: Firestore,
  rawCommand: unknown,
): Promise<CommandReceipt> {
  const command = CommandSchema.parse(rawCommand);
  if (command.kind !== "create-game") throw new Error("Game bootstrap requires create-game");
  const gameReference = doc(firestore, gamePath(command.worldId, command.gameId));
  const existingGame = await getDoc(gameReference);
  if (existingGame.exists()) {
    const existingReceipt = await getDoc(doc(firestore, ownReceiptDocumentPath(command)));
    if (!existingReceipt.exists()) throw new Error("Game exists without the bootstrap receipt");
    const receipt = decodeFirestoreDocument(CommandReceiptSchema, existingReceipt.data());
    if (!hasSameReceiptIdentity(command, receipt)) {
      throw new Error("Existing Game receipt conflicts with the bootstrap command");
    }
    return receipt;
  }
  const playerSnapshot = await getDoc(
    doc(firestore, playerSessionPath(command.worldId, command.actorSessionId)),
  );
  if (!playerSnapshot.exists()) throw new Error("Game creator PlayerSession does not exist");
  const player = decodeFirestoreDocument(PlayerSessionSchema, playerSnapshot.data());
  const processedAt = proposedNow();
  const remoteCommand = RemoteCommandSchema.parse({ ...command, submittedAt: processedAt });
  const result = reduceAuthoritativeCommand(null, remoteCommand, {
    processedAt,
    actorDisplayName: player.displayName,
    closedVotes: [],
    existingReceipt: null,
  });
  if (result.state !== "accepted" || result.game === null) {
    throw new Error("create-game reducer rejected the bootstrap command");
  }
  const participant = initialParticipant(remoteCommand, player, result.game, processedAt);
  const batch = writeBatch(firestore);
  batch.set(doc(firestore, commandDocumentPath(command)), encodeRemoteCommandCreate(command));
  batch.set(gameReference, encodeGame(result.game, true));
  let encodedParticipant = encodeFirestoreDocument(ParticipantSchema, participant);
  encodedParticipant = withServerTimestamp(encodedParticipant, "joinedAt");
  batch.set(
    doc(firestore, participantPath(command.worldId, command.gameId, command.actorSessionId)),
    encodedParticipant,
  );
  batch.set(
    doc(firestore, playerSessionPath(command.worldId, command.actorSessionId)),
    encodePlayerWithServerUpdate(membershipPlayer(player, participant, result.game, processedAt)),
  );
  batch.set(doc(firestore, ownReceiptDocumentPath(command)), encodeReceipt(result.receipt));
  await batch.commit();
  return result.receipt;
}

type BoundedContext = {
  participantIds: readonly PlayerSessionId[];
  voteIds: readonly PlayerSessionId[];
};

export function participantIdsForTransaction(
  command: Command,
  roster: readonly Pick<Participant, "playerSessionId" | "role">[],
): readonly PlayerSessionId[] {
  switch (command.kind) {
    case "set-ready":
      return [command.actorSessionId];
    case "mark-disconnected":
    case "resume-participant":
      return [command.payload.participantSessionId];
    case "begin-vote":
      return roster
        .filter((participant) => participant.role === "audience")
        .map((participant) => participant.playerSessionId);
    case "leave-game":
    case "abort-game":
    case "return-to-lobby":
      return roster.map((participant) => participant.playerSessionId);
    default:
      return [];
  }
}

async function loadBoundedContext(firestore: Firestore, command: Command): Promise<BoundedContext> {
  if (command.gameId === null) return { participantIds: [], voteIds: [] };
  const gameRoot = gamePath(command.worldId, command.gameId);
  const needsParticipantWrites =
    command.kind === "begin-vote" ||
    command.kind === "leave-game" ||
    command.kind === "abort-game" ||
    command.kind === "return-to-lobby";
  const needsVotes =
    command.kind === "close-vote-and-publish-report" || command.kind === "return-to-lobby";
  const needsRoster = needsParticipantWrites || needsVotes;
  const participants = needsRoster
    ? await getDocs(
        query(
          collection(firestore, `${gameRoot}/participants`),
          where("expiresAt", "==", null),
          limit(MAX_GAME_PARTICIPANTS),
        ),
      )
    : null;
  const roster =
    participants?.docs.map((snapshot) =>
      decodeFirestoreDocument(ParticipantSchema, snapshot.data()),
    ) ?? [];
  const rosterIds = roster.map((participant) => participant.playerSessionId);
  // Voting starts after the roster is locked. Reading every roster member's
  // Vote document inside the close transaction (including missing documents)
  // makes a concurrent ballot creation retry the close instead of becoming a
  // phantom that was accepted but omitted from the immutable report.
  const voteIds = needsVotes ? [...rosterIds] : [];
  if (command.kind === "submit-ballot") voteIds.push(command.actorSessionId);
  return {
    participantIds: participantIdsForTransaction(command, roster),
    voteIds,
  };
}

type ReadSet = {
  commandReference: DocumentReference<DocumentData>;
  receiptReference: DocumentReference<DocumentData>;
  commandExists: boolean;
  command: RemoteCommand;
  game: Game | null;
  actorPlayer: PlayerSession;
  participants: ReadonlyMap<PlayerSessionId, Participant>;
  players: ReadonlyMap<PlayerSessionId, PlayerSession>;
  votes: readonly Vote[];
};

export function playerIdsForTransaction(
  command: Command,
  participantIds: Iterable<PlayerSessionId>,
): readonly PlayerSessionId[] {
  const playerIds = new Set<PlayerSessionId>([command.actorSessionId]);
  if (
    command.kind === "leave-game" ||
    command.kind === "abort-game" ||
    command.kind === "return-to-lobby"
  ) {
    for (const id of participantIds) playerIds.add(id);
  }
  return [...playerIds];
}

async function readTransactionSet(
  transaction: Transaction,
  firestore: Firestore,
  localCommand: Command,
  processedAt: ResolvedTimestamp,
  bounded: BoundedContext,
): Promise<ReadSet | CommandReceipt> {
  const commandReference = doc(firestore, commandDocumentPath(localCommand));
  const receiptReference = doc(firestore, ownReceiptDocumentPath(localCommand));
  const gameReference =
    localCommand.gameId === null
      ? null
      : doc(firestore, gamePath(localCommand.worldId, localCommand.gameId));
  const participantIds = new Set(bounded.participantIds);
  const playerIds = playerIdsForTransaction(localCommand, participantIds);
  const participantReferences =
    localCommand.gameId === null
      ? []
      : [...participantIds].map((id) =>
          doc(firestore, participantPath(localCommand.worldId, localCommand.gameId, id)),
        );
  const playerReferences = playerIds.map((id) =>
    doc(firestore, playerSessionPath(localCommand.worldId, id)),
  );
  const voteReferences =
    localCommand.gameId === null
      ? []
      : bounded.voteIds.map((id) =>
          doc(firestore, `${gamePath(localCommand.worldId, localCommand.gameId)}/votes/${id}`),
        );

  const [
    commandSnapshot,
    receiptSnapshot,
    gameSnapshot,
    participantSnapshots,
    playerSnapshots,
    voteSnapshots,
  ] = await Promise.all([
    transaction.get(commandReference),
    transaction.get(receiptReference),
    gameReference === null ? Promise.resolve(null) : transaction.get(gameReference),
    Promise.all(participantReferences.map((reference) => transaction.get(reference))),
    Promise.all(playerReferences.map((reference) => transaction.get(reference))),
    Promise.all(voteReferences.map((reference) => transaction.get(reference))),
  ]);

  if (receiptSnapshot.exists()) {
    const receipt = decodeFirestoreDocument(CommandReceiptSchema, receiptSnapshot.data());
    if (!hasSameReceiptIdentity(localCommand, receipt)) {
      throw new Error("Existing receipt conflicts with the immutable command");
    }
    return receipt;
  }

  let command: RemoteCommand;
  if (commandSnapshot.exists()) {
    command = decodeFirestoreDocument(RemoteCommandSchema, commandSnapshot.data());
    if (!hasSameImmutableCommandIdentity(localCommand, command)) {
      throw new Error("Remote command conflicts with the local immutable identity");
    }
  } else {
    command = RemoteCommandSchema.parse({ ...localCommand, submittedAt: processedAt });
  }
  if (
    !gameSnapshot?.exists() &&
    localCommand.kind !== "create-game" &&
    localCommand.gameId !== null
  ) {
    throw new Error("Target Game does not exist");
  }
  const game = gameSnapshot?.exists()
    ? decodeFirestoreDocument(GameSchema, gameSnapshot.data())
    : null;
  const participants = new Map<PlayerSessionId, Participant>();
  for (const snapshot of participantSnapshots) {
    if (!snapshot.exists()) continue;
    const participant = decodeFirestoreDocument(ParticipantSchema, snapshot.data());
    participants.set(participant.playerSessionId, participant);
  }
  const players = new Map<PlayerSessionId, PlayerSession>();
  for (const snapshot of playerSnapshots) {
    if (!snapshot.exists()) continue;
    const player = decodeFirestoreDocument(PlayerSessionSchema, snapshot.data());
    players.set(player.id, player);
  }
  const actorPlayer = players.get(command.actorSessionId);
  if (!actorPlayer) throw new Error("Actor PlayerSession does not exist");
  const votes = voteSnapshots
    .filter((snapshot) => snapshot.exists())
    .map((snapshot) => decodeFirestoreDocument(VoteSchema, snapshot.data()));
  return {
    commandReference,
    receiptReference,
    commandExists: commandSnapshot.exists(),
    command,
    game,
    actorPlayer,
    participants,
    players,
    votes,
  };
}

function writeParticipant(
  transaction: Transaction,
  firestore: Firestore,
  command: RemoteCommand,
  participant: Participant,
  joined: boolean,
): void {
  if (command.gameId === null) throw new Error("Participant writes require a Game");
  let encoded = encodeFirestoreDocument(ParticipantSchema, participant);
  if (joined) encoded = withServerTimestamp(encoded, "joinedAt");
  transaction.set(
    doc(firestore, participantPath(command.worldId, command.gameId, participant.playerSessionId)),
    encoded,
  );
}

function requireNextGame(command: RemoteCommand, nextGame: Game | null): Game {
  if (nextGame === null) throw new Error(`${command.kind} reducer omitted the Game`);
  return nextGame;
}

function writeJoinEffects(
  transaction: Transaction,
  firestore: Firestore,
  readSet: ReadSet,
  nextGame: Game | null,
  processedAt: ResolvedTimestamp,
): void {
  const { command, actorPlayer } = readSet;
  const game = requireNextGame(command, nextGame);
  if (command.gameId === null) throw new Error("Join effects require a Game target");
  const participant = initialParticipant(command, actorPlayer, game, processedAt);
  transaction.set(
    doc(firestore, gamePath(command.worldId, command.gameId)),
    encodeGame(game, false),
  );
  writeParticipant(transaction, firestore, command, participant, true);
  transaction.set(
    doc(firestore, playerSessionPath(command.worldId, actorPlayer.id)),
    encodePlayerWithServerUpdate(membershipPlayer(actorPlayer, participant, game, processedAt)),
  );
}

function writeLeaveEffects(
  transaction: Transaction,
  firestore: Firestore,
  readSet: ReadSet,
  nextGame: Game | null,
  processedAt: ResolvedTimestamp,
): void {
  const { command, game: currentGame, participants, players } = readSet;
  const game = requireNextGame(command, nextGame);
  if (command.gameId === null) throw new Error("Leave effects require a Game target");
  transaction.set(
    doc(firestore, gamePath(command.worldId, command.gameId)),
    encodeGame(game, false),
  );
  const cleanupAll = command.actorSessionId === currentGame?.createdBySessionId;
  const cleanupIds = cleanupAll ? [...participants.keys()] : [command.actorSessionId];
  const expiresAt = game.expiresAt ?? processedAt;
  for (const id of cleanupIds) {
    const participant = participants.get(id);
    const player = players.get(id);
    if (participant) {
      writeParticipant(
        transaction,
        firestore,
        command,
        expireParticipant(participant, expiresAt),
        false,
      );
    }
    if (player && player.state !== "expired" && player.state !== "abandoned") {
      transaction.set(
        doc(firestore, playerSessionPath(command.worldId, id)),
        encodePlayerWithServerUpdate(lobbyPlayer(player, processedAt)),
      );
    }
  }
}

function writeReadyEffect(
  transaction: Transaction,
  firestore: Firestore,
  readSet: ReadSet,
  processedAt: ResolvedTimestamp,
): void {
  const { command, participants } = readSet;
  if (command.kind !== "set-ready") throw new Error("Ready effects require set-ready");
  const participant = participants.get(command.actorSessionId);
  if (!participant) throw new Error("set-ready actor is not a Participant");
  const denied =
    command.payload.mediaConsent.camera === "denied" ||
    command.payload.mediaConsent.microphone === "denied";
  let mediaReadiness: "permission-needed" | "denied" | "live" = "permission-needed";
  if (command.payload.ready) mediaReadiness = denied ? "denied" : "live";
  writeParticipant(
    transaction,
    firestore,
    command,
    ParticipantSchema.parse({
      ...participant,
      readyAt: command.payload.ready ? processedAt : null,
      mediaConsent: command.payload.mediaConsent,
      mediaReadiness,
    }),
    false,
  );
}

function writeDisconnectEffect(
  transaction: Transaction,
  firestore: Firestore,
  readSet: ReadSet,
  processedAt: ResolvedTimestamp,
): void {
  const { command, participants } = readSet;
  if (command.kind !== "mark-disconnected" && command.kind !== "resume-participant") {
    throw new Error("Disconnect effects require a disconnect command");
  }
  const participant = participants.get(command.payload.participantSessionId);
  if (!participant) throw new Error("Disconnect target is not a Participant");
  const disconnected = command.kind === "mark-disconnected";
  writeParticipant(
    transaction,
    firestore,
    command,
    ParticipantSchema.parse({
      ...participant,
      disconnectedAt: disconnected ? processedAt : null,
      disconnectGraceEndsAt: disconnected ? plus(processedAt, DISCONNECT_GRACE_MS) : null,
    }),
    false,
  );
}

function writeBallotEffect(
  transaction: Transaction,
  firestore: Firestore,
  readSet: ReadSet,
  processedAt: ResolvedTimestamp,
): void {
  const { command, game } = readSet;
  if (command.kind !== "submit-ballot") throw new Error("Ballot effects require submit-ballot");
  if (command.gameId === null || game?.status !== "in-game" || game.phase !== "vote") {
    throw new Error("A ballot requires the active vote phase");
  }
  const existing = readSet.votes.find((vote) => vote.playerSessionId === command.actorSessionId);
  const vote = VoteSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    playerSessionId: command.actorSessionId,
    gameId: command.gameId,
    votingWindowId: command.payload.votingWindowId,
    expectedGameRevision: command.expectedGameRevision,
    expectedPhase: "vote",
    positionMilli: command.payload.positionMilli,
    commandId: command.commandId,
    submittedAt: existing?.submittedAt ?? processedAt,
    updatedAt: processedAt,
    expiresAt: null,
    purgeAt: game.purgeAt,
  });
  let encoded = withServerTimestamp(encodeFirestoreDocument(VoteSchema, vote), "updatedAt");
  if (!existing) encoded = withServerTimestamp(encoded, "submittedAt");
  transaction.set(
    doc(firestore, `${gamePath(command.worldId, command.gameId)}/votes/${command.actorSessionId}`),
    encoded,
  );
}

function writeBeginVoteEffects(
  transaction: Transaction,
  firestore: Firestore,
  readSet: ReadSet,
  nextGame: Game | null,
): void {
  const { command, participants } = readSet;
  const game = requireNextGame(command, nextGame);
  if (
    command.gameId === null ||
    game.status !== "in-game" ||
    game.phase !== "vote" ||
    game.votingWindowId === null
  ) {
    throw new Error("begin-vote reducer omitted the vote Game");
  }
  transaction.set(
    doc(firestore, gamePath(command.worldId, command.gameId)),
    encodeGame(game, false),
  );
  for (const participant of participants.values()) {
    if (participant.role !== "audience") continue;
    writeParticipant(
      transaction,
      firestore,
      command,
      ParticipantSchema.parse({
        ...participant,
        voteEligible: true,
        votingWindowId: game.votingWindowId,
      }),
      false,
    );
  }
}

function writeTerminalEffects(
  transaction: Transaction,
  firestore: Firestore,
  readSet: ReadSet,
  nextGame: Game | null,
  processedAt: ResolvedTimestamp,
): void {
  const { command, participants, players } = readSet;
  const game = requireNextGame(command, nextGame);
  if (command.gameId === null) throw new Error("Terminal effects require a Game target");
  transaction.set(
    doc(firestore, gamePath(command.worldId, command.gameId)),
    encodeGame(game, false),
  );
  if (game.expiresAt === null) return;
  for (const [id, participant] of participants) {
    writeParticipant(
      transaction,
      firestore,
      command,
      expireParticipant(participant, game.expiresAt),
      false,
    );
    const player = players.get(id);
    if (player && player.state !== "expired" && player.state !== "abandoned") {
      transaction.set(
        doc(firestore, playerSessionPath(command.worldId, id)),
        encodePlayerWithServerUpdate(lobbyPlayer(player, processedAt)),
      );
    }
  }
  if (command.kind !== "return-to-lobby") return;
  for (const vote of readSet.votes) {
    const expiredVote = VoteSchema.parse({
      ...vote,
      expiresAt: game.expiresAt,
      purgeAt: plus(game.expiresAt, PURGE_DELAY_MS),
    });
    transaction.set(
      doc(firestore, `${gamePath(command.worldId, command.gameId)}/votes/${vote.playerSessionId}`),
      encodeFirestoreDocument(VoteSchema, expiredVote),
    );
  }
}

function writeGameOnlyEffect(
  transaction: Transaction,
  firestore: Firestore,
  command: RemoteCommand,
  nextGame: Game | null,
): void {
  const game = requireNextGame(command, nextGame);
  if (command.gameId === null) throw new Error("Game effects require a Game target");
  transaction.set(
    doc(firestore, gamePath(command.worldId, command.gameId)),
    encodeGame(game, false),
  );
}

function writeGameAndMembershipEffects(
  transaction: Transaction,
  firestore: Firestore,
  readSet: ReadSet,
  nextGame: Game | null,
  processedAt: ResolvedTimestamp,
): void {
  switch (readSet.command.kind) {
    case "join-as-performer":
    case "join-as-audience":
      writeJoinEffects(transaction, firestore, readSet, nextGame, processedAt);
      return;
    case "leave-game":
      writeLeaveEffects(transaction, firestore, readSet, nextGame, processedAt);
      return;
    case "set-ready":
      writeReadyEffect(transaction, firestore, readSet, processedAt);
      return;
    case "mark-disconnected":
    case "resume-participant":
      writeDisconnectEffect(transaction, firestore, readSet, processedAt);
      return;
    case "submit-ballot":
      writeBallotEffect(transaction, firestore, readSet, processedAt);
      return;
    case "begin-vote":
      writeBeginVoteEffects(transaction, firestore, readSet, nextGame);
      return;
    case "abort-game":
    case "return-to-lobby":
      writeTerminalEffects(transaction, firestore, readSet, nextGame, processedAt);
      return;
    case "start-loading":
    case "begin-reveal":
    case "advance-timed-phase":
    case "close-vote-and-publish-report":
      writeGameOnlyEffect(transaction, firestore, readSet.command, nextGame);
      return;
    default:
      return;
  }
}

function writeSessionEffects(
  transaction: Transaction,
  firestore: Firestore,
  readSet: ReadSet,
  processedAt: ResolvedTimestamp,
): void {
  const { command, actorPlayer } = readSet;
  const playerReference = doc(
    firestore,
    playerSessionPath(command.worldId, command.actorSessionId),
  );
  if (command.kind === "heartbeat") {
    const heartbeatAt = plus(command.payload.leaseExpiresAt, -PRESENCE_LEASE_MS);
    const player = PlayerSessionSchema.parse({
      ...actorPlayer,
      updatedAt: heartbeatAt,
      lastSeenAt: heartbeatAt,
      leaseExpiresAt: command.payload.leaseExpiresAt,
    });
    transaction.set(playerReference, encodeFirestoreDocument(PlayerSessionSchema, player));
  } else if (command.kind === "abandon-session") {
    const player = PlayerSessionSchema.parse({
      ...actorPlayer,
      state: "abandoned",
      currentGameId: null,
      gameRole: null,
      revision: actorPlayer.revision + 1,
      updatedAt: processedAt,
      abandonedAt: processedAt,
      expiresAt: processedAt,
      purgeAt: plus(processedAt, PURGE_DELAY_MS),
      reason: command.payload.reason,
    });
    transaction.set(playerReference, encodeFirestoreDocument(PlayerSessionSchema, player));
  }
}

export async function processCommandEffects(
  firestore: Firestore,
  rawCommand: unknown,
): Promise<CommandReceipt> {
  const localCommand = CommandSchema.parse(rawCommand);
  if (localCommand.kind === "create-session") {
    throw new Error("Use bootstrapPlayerSession for create-session");
  }
  if (localCommand.kind === "create-game") {
    throw new Error("Use bootstrapGame for create-game");
  }
  try {
    const bounded = await loadBoundedContext(firestore, localCommand);
    const processedAt = proposedNow();
    return await runTransaction(firestore, async (transaction) => {
      const readSetOrReceipt = await readTransactionSet(
        transaction,
        firestore,
        localCommand,
        processedAt,
        bounded,
      );
      if (!("command" in readSetOrReceipt)) return readSetOrReceipt;
      const readSet = readSetOrReceipt;
      if (!readSet.commandExists) {
        transaction.set(readSet.commandReference, encodeRemoteCommandCreate(localCommand));
      }
      let result: ReturnType<typeof reduceAuthoritativeCommand>;
      if (
        readSet.command.kind === "abandon-session" &&
        readSet.actorPlayer.currentGameId !== null
      ) {
        result = {
          state: "rejected" as const,
          game: null,
          report: null,
          receipt: rejectedSessionReceipt(readSet.command, processedAt),
        };
      } else {
        result = reduceAuthoritativeCommand(readSet.game, readSet.command, {
          processedAt,
          actorDisplayName: readSet.actorPlayer.displayName,
          closedVotes: readSet.votes,
          existingReceipt: null,
        });
      }
      if (result.state === "accepted") {
        if (readSet.command.targetType === "session") {
          writeSessionEffects(transaction, firestore, readSet, processedAt);
        } else {
          writeGameAndMembershipEffects(transaction, firestore, readSet, result.game, processedAt);
        }
      }
      transaction.set(readSet.receiptReference, encodeReceipt(result.receipt));
      return result.receipt;
    });
  } catch (error) {
    // Another browser coordinator or an earlier in-flight attempt can commit
    // the immutable receipt before this transaction reaches the server. Only
    // an exact receipt converts that stale-write failure into success.
    const raced = await getDocFromServer(
      doc(firestore, ownReceiptDocumentPath(localCommand)),
    ).catch(() => null);
    if (raced === null || !raced.exists()) throw error;
    let racedReceipt: CommandReceipt;
    try {
      racedReceipt = decodeFirestoreDocument(CommandReceiptSchema, raced.data());
    } catch {
      throw error;
    }
    if (!hasSameReceiptIdentity(localCommand, racedReceipt)) throw error;
    return racedReceipt;
  }
}
