import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { deleteApp, type FirebaseApp, initializeApp } from "firebase/app";
import {
  type Auth,
  connectAuthEmulator,
  initializeAuth,
  inMemoryPersistence,
  signInAnonymously,
  signOut,
  type User,
} from "firebase/auth";
import {
  connectFirestoreEmulator,
  doc,
  type Firestore,
  getDoc,
  initializeFirestore,
  memoryLocalCache,
  setDoc,
  Timestamp,
  terminate,
} from "firebase/firestore";
import {
  decodeFirestoreDocument,
  encodeFirestoreDocument,
} from "../apps/web/app/state/remote/firestore-document";
import {
  bootstrapGame,
  bootstrapPlayerSession,
  processCommandEffects,
} from "../apps/web/app/state/remote/snapmatch-command-processor";
import {
  commandDocumentPath,
  createRemoteCommand,
  hasSameImmutableCommandIdentity,
  hasSameReceiptIdentity,
  ownReceiptDocumentPath,
  subscribeOwnCommandReceipt,
} from "../apps/web/app/state/remote/snapmatch-command-transport";
import {
  type Command,
  CommandReceiptSchema,
  CommandSchema,
  CURRENT_SCHEMA_VERSION,
  type Game,
  GameIdSchema,
  GameSchema,
  gamePath,
  ParticipantSchema,
  PHASE_DURATION_MS,
  type PlayerSessionId,
  PlayerSessionIdSchema,
  PlayerSessionSchema,
  PURGE_DELAY_MS,
  participantPath,
  playerSessionPath,
  RemoteCommandSchema,
  ResolvedTimestampSchema,
  RevealSnapshotSchema,
  VotingWindowIdSchema,
  WorldIdSchema,
  WorldSchema,
  worldPath,
} from "../packages/schemas/src/index";
import { makeRevealSnapshot } from "../packages/schemas/src/test-fixtures";

const PROJECT_ID = "demo-snapmatch";
const WORLD_ID = WorldIdSchema.parse("main");
const FIRESTORE_HOST = "127.0.0.1";
const FIRESTORE_PORT = 8080;
const AUTH_URL = "http://127.0.0.1:9099";
const GAME_ID = GameIdSchema.parse("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01");
const VOTING_WINDOW_ID = VotingWindowIdSchema.parse("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01");
const LEFT_SESSION_ID = PlayerSessionIdSchema.parse("11111111-1111-4111-8111-111111111101");
const RIGHT_SESSION_ID = PlayerSessionIdSchema.parse("22222222-2222-4222-8222-222222222202");
const AUDIENCE_SESSION_ID = PlayerSessionIdSchema.parse("33333333-3333-4333-8333-333333333303");
const TAB_CLAIM_HASH = "a".repeat(64);
const COMMAND_DEADLINE_MS = 60_000;
const TIMED_COMMAND_DEADLINE_MS = 5_000;

type Actor = {
  app: FirebaseApp;
  auth: Auth;
  firestore: Firestore;
  user: User;
  sessionId: PlayerSessionId;
  displayName: string;
};

type ReceiptObserver = {
  promise: Promise<ReturnType<typeof CommandReceiptSchema.parse>>;
  diagnostics: Array<{ fromCache: boolean; hasPendingWrites: boolean }>;
  cancel: () => void;
};

let testEnvironment: RulesTestEnvironment;
let commandSequence = 1;

setDefaultTimeout(120_000);

function requireEmulatorEnvironment(): void {
  const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (firestoreHost !== `${FIRESTORE_HOST}:${FIRESTORE_PORT}` || authHost !== "127.0.0.1:9099") {
    throw new Error(
      "This integration test is emulator-only. Run it through firebase emulators:exec with the demo-snapmatch Auth and Firestore emulators.",
    );
  }
}

function resolvedAt(epochMilliseconds: number) {
  return ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });
}

function nextCommandId(): string {
  const suffix = commandSequence.toString().padStart(12, "0");
  commandSequence += 1;
  return `70000000-0000-4000-8000-${suffix}`;
}

function payloadHash(kind: string, payload: unknown): string {
  return createHash("sha256").update(JSON.stringify({ kind, payload })).digest("hex");
}

function baseCommand(input: {
  actorSessionId: string;
  kind: Command["kind"];
  targetType: "session" | "game";
  targetId: string;
  gameId: string | null;
  expectedGameRevision: number | null;
  expectedGameStatus: Game["status"] | null;
  expectedGamePhase: Game["phase"];
  payload: unknown;
  deadlineMilliseconds?: number;
  nowEpochMilliseconds?: number;
}): Command {
  const now = input.nowEpochMilliseconds ?? Date.now();
  const notAfter = now + (input.deadlineMilliseconds ?? COMMAND_DEADLINE_MS);
  return CommandSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId: nextCommandId(),
    actorSessionId: input.actorSessionId,
    worldId: WORLD_ID,
    targetType: input.targetType,
    targetId: input.targetId,
    gameId: input.gameId,
    expectedGameRevision: input.expectedGameRevision,
    expectedGameStatus: input.expectedGameStatus,
    expectedGamePhase: input.expectedGamePhase,
    payloadHash: payloadHash(input.kind, input.payload),
    clientCreatedAt: resolvedAt(now),
    submittedAt: {
      state: "pending",
      localEstimateEpochMilliseconds: now,
    },
    notAfter: resolvedAt(notAfter),
    expiresAt: resolvedAt(notAfter),
    purgeAt: resolvedAt(notAfter + PURGE_DELAY_MS),
    kind: input.kind,
    payload: input.payload,
  });
}

function sessionCommand(
  actor: Actor,
  kind: "create-session" | "heartbeat" | "abandon-session",
  payload: unknown,
  nowEpochMilliseconds?: number,
): Command {
  return baseCommand({
    actorSessionId: actor.sessionId,
    kind,
    targetType: "session",
    targetId: actor.sessionId,
    gameId: null,
    expectedGameRevision: null,
    expectedGameStatus: null,
    expectedGamePhase: null,
    payload,
    deadlineMilliseconds: kind === "heartbeat" ? 60_000 : 5 * 60_000,
    ...(nowEpochMilliseconds === undefined ? {} : { nowEpochMilliseconds }),
  });
}

function gameCommand(
  actor: Actor,
  game: Game,
  kind: Exclude<
    Command["kind"],
    "create-session" | "heartbeat" | "abandon-session" | "create-game"
  >,
  payload: unknown,
  deadlineMilliseconds = COMMAND_DEADLINE_MS,
): Command {
  return baseCommand({
    actorSessionId: actor.sessionId,
    kind,
    targetType: "game",
    targetId: game.id,
    gameId: game.id,
    expectedGameRevision: game.revision,
    expectedGameStatus: game.status,
    expectedGamePhase: game.status === "in-game" ? game.phase : null,
    payload,
    deadlineMilliseconds,
  });
}

function createGameCommand(actor: Actor): Command {
  return baseCommand({
    actorSessionId: actor.sessionId,
    kind: "create-game",
    targetType: "game",
    targetId: GAME_ID,
    gameId: GAME_ID,
    expectedGameRevision: null,
    expectedGameStatus: null,
    expectedGamePhase: null,
    payload: { catalogVersion: 1 },
  });
}

async function createActor(
  label: string,
  sessionId: PlayerSessionId,
  displayName: string,
): Promise<Actor> {
  const app = initializeApp(
    {
      apiKey: "demo-api-key",
      authDomain: `${PROJECT_ID}.firebaseapp.com`,
      projectId: PROJECT_ID,
      appId: `1:000000000000:web:${label}`,
    },
    `runtime-emulator-${label}-${Date.now()}`,
  );
  const auth = initializeAuth(app, { persistence: inMemoryPersistence });
  connectAuthEmulator(auth, AUTH_URL, { disableWarnings: true });
  const firestore = initializeFirestore(app, { localCache: memoryLocalCache() });
  connectFirestoreEmulator(firestore, FIRESTORE_HOST, FIRESTORE_PORT);
  const user = (await signInAnonymously(auth)).user;
  expect(user.isAnonymous).toBe(true);
  return { app, auth, firestore, user, sessionId, displayName };
}

async function disposeActor(actor: Actor): Promise<void> {
  await signOut(actor.auth).catch(() => undefined);
  await terminate(actor.firestore).catch(() => undefined);
  await deleteApp(actor.app).catch(() => undefined);
}

async function seedWorld(): Promise<void> {
  const now = Date.now();
  const world = WorldSchema.parse({
    id: WORLD_ID,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    status: "open",
    publishedCatalogVersion: 1,
    policyVersion: 1,
    createdAt: resolvedAt(now - 60_000),
    updatedAt: resolvedAt(now - 60_000),
  });
  await testEnvironment.withSecurityRulesDisabled(async (context) => {
    await setDoc(
      doc(context.firestore(), worldPath(WORLD_ID)),
      encodeFirestoreDocument(WorldSchema, world),
    );
  });
}

async function readGame(firestore: Firestore): Promise<Game> {
  const snapshot = await getDoc(doc(firestore, gamePath(WORLD_ID, GAME_ID)));
  if (!snapshot.exists()) throw new Error("Expected the live Game document");
  return decodeFirestoreDocument(GameSchema, snapshot.data());
}

async function readPlayer(actor: Actor) {
  const snapshot = await getDoc(doc(actor.firestore, playerSessionPath(WORLD_ID, actor.sessionId)));
  if (!snapshot.exists()) throw new Error(`Expected PlayerSession ${actor.sessionId}`);
  return decodeFirestoreDocument(PlayerSessionSchema, snapshot.data());
}

async function readParticipant(firestore: Firestore, sessionId: PlayerSessionId) {
  const snapshot = await getDoc(doc(firestore, participantPath(WORLD_ID, GAME_ID, sessionId)));
  if (!snapshot.exists()) throw new Error(`Expected Participant ${sessionId}`);
  return decodeFirestoreDocument(ParticipantSchema, snapshot.data());
}

async function assertExactPersistedReceipt(
  firestore: Firestore,
  command: Command,
  expectedOutcome: "accepted" | "rejected",
) {
  const [receiptSnapshot, commandSnapshot] = await Promise.all([
    getDoc(doc(firestore, ownReceiptDocumentPath(command))),
    getDoc(doc(firestore, commandDocumentPath(command))),
  ]);
  expect(receiptSnapshot.exists()).toBe(true);
  expect(commandSnapshot.exists()).toBe(true);
  const receipt = decodeFirestoreDocument(CommandReceiptSchema, receiptSnapshot.data());
  const remoteCommand = decodeFirestoreDocument(RemoteCommandSchema, commandSnapshot.data());
  expect(receipt.outcome).toBe(expectedOutcome);
  expect(hasSameReceiptIdentity(command, receipt)).toBe(true);
  expect(hasSameImmutableCommandIdentity(command, remoteCommand)).toBe(true);
  expect(remoteCommand.submittedAt.state).toBe("resolved");
  return receipt;
}

function observeExactReceipt(firestore: Firestore, command: Command): ReceiptObserver {
  const diagnostics: ReceiptObserver["diagnostics"] = [];
  let unsubscribe: () => void = () => undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<ReturnType<typeof CommandReceiptSchema.parse>>((resolve, reject) => {
    const finish = (result: ReturnType<typeof CommandReceiptSchema.parse> | Error) => {
      if (timeout !== undefined) clearTimeout(timeout);
      unsubscribe();
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    unsubscribe = subscribeOwnCommandReceipt(firestore, command, {
      onReceipt: (receipt) => finish(receipt),
      onDiagnostics: (metadata) => diagnostics.push(metadata),
      onError: (error) => finish(error),
    });
    timeout = setTimeout(
      () => finish(new Error(`Timed out observing receipt ${command.commandId}`)),
      10_000,
    );
  });
  return {
    promise,
    diagnostics,
    cancel() {
      if (timeout !== undefined) clearTimeout(timeout);
      unsubscribe();
    },
  };
}

async function expectPermissionDenied(action: () => Promise<unknown>): Promise<void> {
  let observed: unknown;
  try {
    await action();
  } catch (error) {
    observed = error;
  }
  expect(observed).toBeDefined();
  expect(String((observed as { code?: unknown }).code)).toContain("permission-denied");
}

async function moveCurrentDeadlineIntoPast(): Promise<void> {
  await testEnvironment.withSecurityRulesDisabled(async (context) => {
    const reference = doc(context.firestore(), gamePath(WORLD_ID, GAME_ID));
    const snapshot = await getDoc(reference);
    if (!snapshot.exists()) throw new Error("Cannot advance a missing Game");
    const current = snapshot.data();
    let endEpochMilliseconds = Date.now() - 5;
    if (current.phase === "vote") {
      const voteSnapshot = await getDoc(
        doc(context.firestore(), `${gamePath(WORLD_ID, GAME_ID)}/votes/${AUDIENCE_SESSION_ID}`),
      );
      const updatedAt = voteSnapshot.data()?.updatedAt;
      if (updatedAt instanceof Timestamp && updatedAt.toMillis() >= endEpochMilliseconds) {
        const waitMilliseconds = updatedAt.toMillis() - endEpochMilliseconds + 10;
        await Bun.sleep(waitMilliseconds);
        endEpochMilliseconds = Date.now() - 5;
      }
    }
    if (current.status === "loading") {
      const startedAt = Timestamp.fromMillis(endEpochMilliseconds - 5_000);
      await setDoc(reference, {
        ...current,
        preparationStartedAt: startedAt,
        preparationEndsAt: Timestamp.fromMillis(endEpochMilliseconds),
        rosterLockedAt: startedAt,
      });
      return;
    }
    if (current.status !== "in-game") {
      throw new Error(`Cannot advance ${String(current.status)} Game timing`);
    }
    const phase = current.phase as keyof typeof PHASE_DURATION_MS;
    const phaseDuration = PHASE_DURATION_MS[phase];
    const startedAt = Timestamp.fromMillis(endEpochMilliseconds - phaseDuration);
    const endsAt = Timestamp.fromMillis(endEpochMilliseconds);
    const report =
      phase === "report"
        ? {
            ...current.report,
            calculatedAt: startedAt,
            publishedAt: startedAt,
            reportEndsAt: endsAt,
            returnToLobbyAt: endsAt,
            expiresAt: endsAt,
          }
        : current.report;
    await setDoc(reference, {
      ...current,
      phaseStartedAt: startedAt,
      phaseEndsAt: endsAt,
      report,
    });
  });
}

async function submitAndProcessAccepted(
  actorFirestore: Firestore,
  processorFirestore: Firestore,
  command: Command,
) {
  expect((await createRemoteCommand(actorFirestore, command)).state).toBe("created");
  const receipt = await processCommandEffects(processorFirestore, command);
  expect(receipt.outcome).toBe("accepted");
  const persisted = await assertExactPersistedReceipt(actorFirestore, command, "accepted");
  expect(persisted.commandId).toBe(receipt.commandId);
  return persisted;
}

beforeAll(async () => {
  requireEmulatorEnvironment();
  testEnvironment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host: FIRESTORE_HOST,
      port: FIRESTORE_PORT,
      rules: await readFile("firestore.rules", "utf8"),
    },
  });
});

afterAll(async () => {
  await testEnvironment?.cleanup();
});

describe("actual Snapmatch Web-SDK runtime against Auth + Firestore emulators", () => {
  test("runs anonymous sessions through audience voting, exact receipts, report, and return", async () => {
    await testEnvironment.clearFirestore();
    await seedWorld();
    const actors: Actor[] = [];
    try {
      const left = await createActor("left", LEFT_SESSION_ID, "Left Player");
      const right = await createActor("right", RIGHT_SESSION_ID, "Right Player");
      const audience = await createActor("audience", AUDIENCE_SESSION_ID, "Audience Player");
      actors.push(left, right, audience);
      expect(new Set(actors.map((actor) => actor.user.uid)).size).toBe(3);

      for (const actor of actors) {
        const command = sessionCommand(actor, "create-session", {
          displayName: actor.displayName,
          tabClaimIdHash: TAB_CLAIM_HASH,
        });
        const receipt = await bootstrapPlayerSession(actor.firestore, actor.user.uid, command);
        expect(receipt.outcome).toBe("accepted");
        await assertExactPersistedReceipt(actor.firestore, command, "accepted");
        const player = await readPlayer(actor);
        expect(player.displayName).toBe(actor.displayName);
        expect(player.state).toBe("lobby");
        if (actor === left) {
          const idempotentReceipt = await bootstrapPlayerSession(
            actor.firestore,
            actor.user.uid,
            command,
          );
          expect(idempotentReceipt.commandId).toBe(command.commandId);
        }
      }

      const heartbeatNow = Date.now();
      const heartbeatCommand = sessionCommand(
        left,
        "heartbeat",
        {
          leaseExpiresAt: resolvedAt(heartbeatNow + 90_000),
        },
        heartbeatNow,
      );
      await submitAndProcessAccepted(left.firestore, left.firestore, heartbeatCommand);

      const createGame = createGameCommand(left);
      const receipt = await bootstrapGame(left.firestore, createGame);
      expect(receipt.outcome).toBe("accepted");
      const observer = observeExactReceipt(left.firestore, createGame);
      try {
        const observedReceipt = await observer.promise;
        expect(hasSameReceiptIdentity(createGame, observedReceipt)).toBe(true);
        expect(
          observer.diagnostics.some(
            (metadata) => !metadata.fromCache && !metadata.hasPendingWrites,
          ),
        ).toBe(true);
      } finally {
        observer.cancel();
      }
      await assertExactPersistedReceipt(left.firestore, createGame, "accepted");
      const idempotentGameReceipt = await bootstrapGame(left.firestore, createGame);
      expect(idempotentGameReceipt.commandId).toBe(createGame.commandId);

      let game = await readGame(left.firestore);
      expect(game.status).toBe("pending");
      expect(game.leftPerformerSessionId).toBe(left.sessionId);
      expect(game.pendingEndsAt.epochMilliseconds - game.createdAt.epochMilliseconds).toBe(60_000);
      expect(game.purgeAt.epochMilliseconds - game.pendingEndsAt.epochMilliseconds).toBe(
        PURGE_DELAY_MS,
      );

      const joinRight = gameCommand(right, game, "join-as-performer", {});
      await submitAndProcessAccepted(right.firestore, left.firestore, joinRight);
      game = await readGame(left.firestore);
      expect(game.rightPerformerSessionId).toBe(right.sessionId);

      const audienceOffer = gameCommand(audience, game, "join-as-performer", {});
      expect((await createRemoteCommand(audience.firestore, audienceOffer)).state).toBe("created");
      const offerReceipt = await processCommandEffects(left.firestore, audienceOffer);
      expect(offerReceipt.outcome).toBe("rejected");
      if (offerReceipt.outcome === "rejected") {
        expect(offerReceipt.code).toBe("audience-consent-required");
      }
      await assertExactPersistedReceipt(audience.firestore, audienceOffer, "rejected");

      const joinAudience = gameCommand(audience, game, "join-as-audience", {
        audienceOfferCommandId: audienceOffer.commandId,
      });
      await submitAndProcessAccepted(audience.firestore, left.firestore, joinAudience);
      game = await readGame(left.firestore);
      expect(game.participantCount).toBe(3);
      expect(game.audienceCount).toBe(1);

      const readyPayload = {
        ready: true,
        mediaConsent: {
          camera: "granted",
          microphone: "granted",
          audienceReactionOptIn: true,
        },
      } as const;
      for (const actor of actors) {
        await submitAndProcessAccepted(
          actor.firestore,
          actor.firestore,
          gameCommand(actor, game, "set-ready", readyPayload),
        );
      }

      await submitAndProcessAccepted(
        left.firestore,
        left.firestore,
        gameCommand(left, game, "mark-disconnected", {
          participantSessionId: right.sessionId,
        }),
      );
      expect(
        (await readParticipant(left.firestore, right.sessionId)).disconnectedAt,
      ).not.toBeNull();
      await submitAndProcessAccepted(
        left.firestore,
        left.firestore,
        gameCommand(left, game, "resume-participant", {
          participantSessionId: right.sessionId,
        }),
      );
      expect((await readParticipant(left.firestore, right.sessionId)).disconnectedAt).toBeNull();

      const baseReveal = makeRevealSnapshot();
      const matchupSnapshot = RevealSnapshotSchema.parse({
        ...baseReveal,
        leftPlayer: { playerSessionId: left.sessionId, displayName: left.displayName },
        rightPlayer: { playerSessionId: right.sessionId, displayName: right.displayName },
      });
      await submitAndProcessAccepted(
        left.firestore,
        left.firestore,
        gameCommand(left, game, "start-loading", { matchupSnapshot }),
      );
      game = await readGame(left.firestore);
      expect(game.status).toBe("loading");

      await moveCurrentDeadlineIntoPast();
      game = await readGame(left.firestore);
      await submitAndProcessAccepted(
        left.firestore,
        left.firestore,
        gameCommand(left, game, "begin-reveal", {}, TIMED_COMMAND_DEADLINE_MS),
      );
      game = await readGame(left.firestore);
      expect(game.status).toBe("in-game");
      expect(game.phase).toBe("reveal");

      const timedPhases = [
        ["reveal", "snap-left"],
        ["snap-left", "intermission"],
        ["intermission", "snap-right"],
        ["snap-right", "comeback"],
      ] as const;
      for (const [expectedPhase, nextPhase] of timedPhases) {
        expect(game.phase).toBe(expectedPhase);
        await moveCurrentDeadlineIntoPast();
        game = await readGame(left.firestore);
        await submitAndProcessAccepted(
          left.firestore,
          left.firestore,
          gameCommand(left, game, "advance-timed-phase", { nextPhase }, TIMED_COMMAND_DEADLINE_MS),
        );
        game = await readGame(left.firestore);
        expect(game.phase).toBe(nextPhase);
      }

      await moveCurrentDeadlineIntoPast();
      game = await readGame(left.firestore);
      await submitAndProcessAccepted(
        left.firestore,
        left.firestore,
        gameCommand(
          left,
          game,
          "begin-vote",
          { votingWindowId: VOTING_WINDOW_ID },
          TIMED_COMMAND_DEADLINE_MS,
        ),
      );
      game = await readGame(left.firestore);
      expect(game.phase).toBe("vote");
      const audienceParticipant = await readParticipant(left.firestore, audience.sessionId);
      expect(audienceParticipant.voteEligible).toBe(true);
      expect(audienceParticipant.votingWindowId).toBe(VOTING_WINDOW_ID);

      const ballot = gameCommand(
        audience,
        game,
        "submit-ballot",
        { votingWindowId: VOTING_WINDOW_ID, positionMilli: 750 },
        10_000,
      );
      await submitAndProcessAccepted(audience.firestore, audience.firestore, ballot);
      const lateBallot = gameCommand(
        audience,
        game,
        "submit-ballot",
        { votingWindowId: VOTING_WINDOW_ID, positionMilli: 250 },
        10_000,
      );

      await moveCurrentDeadlineIntoPast();
      game = await readGame(left.firestore);
      const closeVote = gameCommand(
        left,
        game,
        "close-vote-and-publish-report",
        {
          votingWindowId: VOTING_WINDOW_ID,
          eligibleAudienceCount: 1,
          connectedAudienceCount: 1,
        },
        TIMED_COMMAND_DEADLINE_MS,
      );
      await submitAndProcessAccepted(left.firestore, left.firestore, closeVote);
      game = await readGame(left.firestore);
      expect(game.phase).toBe("report");
      if (game.status !== "in-game" || game.phase !== "report") {
        throw new Error("Expected report phase after closing the vote");
      }
      expect(game.report.receivedBallotCount).toBe(1);
      expect(game.report.sumPositionMilli).toBe(750);
      expect(game.report.leftScore).toEqual({ numerator: 250, denominator: 1_000 });
      expect(game.report.rightScore).toEqual({ numerator: 750, denominator: 1_000 });
      expect(game.report.outcome).toBe("right");
      const committedReport = structuredClone(game.report);

      await expectPermissionDenied(() => createRemoteCommand(audience.firestore, lateBallot));
      game = await readGame(left.firestore);
      if (game.status !== "in-game" || game.phase !== "report") {
        throw new Error("Late ballot changed the terminal report phase");
      }
      expect(game.report).toEqual(committedReport);

      await moveCurrentDeadlineIntoPast();
      game = await readGame(left.firestore);
      const returnToLobby = gameCommand(left, game, "return-to-lobby", {});
      await submitAndProcessAccepted(left.firestore, left.firestore, returnToLobby);
      game = await readGame(left.firestore);
      expect(game.endedAt).not.toBeNull();
      expect(game.endReason).toBe("completed");
      for (const actor of actors) {
        expect((await readPlayer(actor)).state).toBe("lobby");
      }

      for (const actor of actors) {
        const abandon = sessionCommand(actor, "abandon-session", { reason: "user-request" });
        await submitAndProcessAccepted(actor.firestore, actor.firestore, abandon);
        expect((await readPlayer(actor)).state).toBe("abandoned");
      }
    } finally {
      await Promise.allSettled(actors.map(disposeActor));
      await testEnvironment.clearFirestore();
    }
  });
});
