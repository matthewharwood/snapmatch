import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { readFile } from "node:fs/promises";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  collection,
  type DocumentData,
  deleteDoc,
  doc,
  type Firestore,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";

const PROJECT_ID = "demo-snapmatch";
const WORLD_ID = "main";
const GAME_ID = "50000000-0000-4000-8000-000000000001";
const VOTING_WINDOW_ID = "60000000-0000-4000-8000-000000000001";
const ABORT_WINDOW_ID = "60000000-0000-4000-8000-000000000002";
const HASH = "a".repeat(64);
const OTHER_HASH = "b".repeat(64);
const OLD_COMMAND_ID = "70000000-0000-4000-8000-000000000000";

const LEFT = {
  uid: "anonymous-auth-uid-left-0001",
  sessionId: "10000000-0000-4000-8000-000000000001",
  displayName: "Left Player",
} as const;
const RIGHT = {
  uid: "anonymous-auth-uid-right-0002",
  sessionId: "20000000-0000-4000-8000-000000000002",
  displayName: "Right Player",
} as const;
const AUDIENCE = {
  uid: "anonymous-auth-uid-audience-03",
  sessionId: "30000000-0000-4000-8000-000000000003",
  displayName: "Audience Player",
} as const;
const OUTSIDER = {
  uid: "anonymous-auth-uid-outsider-04",
  sessionId: "40000000-0000-4000-8000-000000000004",
  displayName: "Outside Player",
} as const;

type SessionFixture = typeof LEFT | typeof RIGHT | typeof AUDIENCE | typeof OUTSIDER;
type SeedEntry = readonly [path: string, data: DocumentData];
type GamePhase =
  | "reveal"
  | "snap-left"
  | "intermission"
  | "snap-right"
  | "comeback"
  | "vote"
  | "report";

let testEnvironment: RulesTestEnvironment;

setDefaultTimeout(30_000);

function commandId(index: number): string {
  return `70000000-0000-4000-8000-${index.toString().padStart(12, "0")}`;
}

function timestamp(milliseconds: number): Timestamp {
  return Timestamp.fromMillis(milliseconds);
}

function fromNow(offsetMilliseconds: number): Timestamp {
  return timestamp(Date.now() + offsetMilliseconds);
}

function addMilliseconds(value: Timestamp, milliseconds: number): Timestamp {
  return timestamp(value.toMillis() + milliseconds);
}

function worldPath(): string {
  return `worlds/${WORLD_ID}`;
}

function bindingPath(sessionId: string): string {
  return `${worldPath()}/sessionBindings/${sessionId}`;
}

function sessionCommandPath(sessionId: string, id: string): string {
  return `${bindingPath(sessionId)}/commands/${id}`;
}

function sessionReceiptPath(sessionId: string, id: string): string {
  return `${bindingPath(sessionId)}/receipts/${id}`;
}

function playerPath(sessionId: string): string {
  return `${worldPath()}/players/${sessionId}`;
}

function gamePath(): string {
  return `${worldPath()}/games/${GAME_ID}`;
}

function participantPath(sessionId: string): string {
  return `${gamePath()}/participants/${sessionId}`;
}

function gameCommandPath(id: string): string {
  return `${gamePath()}/commands/${id}`;
}

function gameReceiptPath(id: string): string {
  return `${gamePath()}/receipts/${id}`;
}

function votePath(sessionId: string): string {
  return `${gamePath()}/votes/${sessionId}`;
}

function anonymousFirestore(session: SessionFixture): Firestore {
  return testEnvironment
    .authenticatedContext(session.uid, {
      firebase: { sign_in_provider: "anonymous" },
    })
    .firestore() as unknown as Firestore;
}

function passwordFirestore(session: SessionFixture): Firestore {
  return testEnvironment
    .authenticatedContext(session.uid, {
      firebase: { sign_in_provider: "password" },
    })
    .firestore() as unknown as Firestore;
}

function worldFixture(now = Date.now()): DocumentData {
  return {
    id: WORLD_ID,
    schemaVersion: 1,
    status: "open",
    publishedCatalogVersion: 1,
    policyVersion: 1,
    createdAt: timestamp(now - 60_000),
    updatedAt: timestamp(now - 60_000),
  };
}

function bindingFixture(session: SessionFixture, now = Date.now()): DocumentData {
  const expiresAt = timestamp(now + 60 * 60 * 1000);
  return {
    schemaVersion: 1,
    playerSessionId: session.sessionId,
    authUid: session.uid,
    tabClaimIdHash: HASH,
    createdAt: timestamp(now - 30_000),
    expiresAt,
    purgeAt: addMilliseconds(expiresAt, 60 * 60 * 1000),
  };
}

function playerFixture(
  session: SessionFixture,
  options: {
    state?: "lobby" | "game";
    gameRole?: "performer-left" | "performer-right" | "audience" | null;
    revision?: number;
    now?: number;
  } = {},
): DocumentData {
  const now = options.now ?? Date.now();
  const state = options.state ?? "game";
  const gameRole = options.gameRole ?? null;
  const lastSeenAt = timestamp(now - 5_000);
  return {
    id: session.sessionId,
    schemaVersion: 1,
    displayName: session.displayName,
    state,
    currentGameId: state === "game" ? GAME_ID : null,
    gameRole: state === "game" ? gameRole : null,
    revision: options.revision ?? 1,
    createdAt: timestamp(now - 60_000),
    updatedAt: timestamp(now - 5_000),
    lastSeenAt,
    leaseExpiresAt: addMilliseconds(lastSeenAt, 90_000),
    expiresAt: null,
    purgeAt: timestamp(now + 2 * 60 * 60 * 1000),
    mediaReadiness: "live",
  };
}

function mediaConsent(): DocumentData {
  return {
    camera: "granted",
    microphone: "granted",
    audienceReactionOptIn: true,
  };
}

function participantFixture(
  session: SessionFixture,
  options: {
    role: "performer" | "audience";
    side?: "left" | "right" | null;
    revision?: number;
    voteEligible?: boolean;
    votingWindowId?: string | null;
    disconnectedAt?: Timestamp | null;
    purgeAt?: Timestamp;
    now?: number;
  },
): DocumentData {
  const now = options.now ?? Date.now();
  const disconnectedAt = options.disconnectedAt ?? null;
  const voteEligible = options.voteEligible ?? false;
  return {
    schemaVersion: 1,
    playerSessionId: session.sessionId,
    displayNameSnapshot: session.displayName,
    role: options.role,
    performerSide: options.role === "performer" ? options.side : null,
    joinedAt: timestamp(now - 40_000),
    readyAt: timestamp(now - 30_000),
    rosterRevision: options.revision ?? 1,
    voteEligible,
    votingWindowId: voteEligible ? (options.votingWindowId ?? VOTING_WINDOW_ID) : null,
    mediaConsent: mediaConsent(),
    mediaReadiness: "live",
    disconnectedAt,
    disconnectGraceEndsAt: disconnectedAt === null ? null : addMilliseconds(disconnectedAt, 15_000),
    expiresAt: null,
    purgeAt: options.purgeAt ?? timestamp(now + 60 * 60 * 1000),
  };
}

function asset(path: string, hash = HASH): DocumentData {
  return { path, contentHash: hash };
}

function avatar(id: string, hash = HASH): DocumentData {
  return {
    id,
    version: 1,
    displayName: id === "snap-king" ? "Snap King" : "Comeback Queen",
    description: "A bounded test avatar snapshot.",
    portraitAsset: asset(`/catalog/${id}/portrait.webp`, hash),
    fullBodyAsset: asset(`/catalog/${id}/full-body.webp`, hash),
    staticAsset: asset(`/catalog/${id}/static.webp`, hash),
    accessibilityLabel: `${id} avatar`,
  };
}

function matchupSnapshot(): DocumentData {
  return {
    catalogVersion: 1,
    leftPlayer: {
      playerSessionId: LEFT.sessionId,
      displayName: LEFT.displayName,
    },
    rightPlayer: {
      playerSessionId: RIGHT.sessionId,
      displayName: RIGHT.displayName,
    },
    leftAvatar: avatar("snap-king"),
    rightAvatar: avatar("comeback-queen", OTHER_HASH),
    stage: {
      id: "barbershop",
      version: 1,
      displayName: "The Barbershop",
      description: "A bounded test stage snapshot.",
      sceneAsset: asset("/catalog/stages/barbershop/scene.webp"),
      backgroundAsset: asset("/catalog/stages/barbershop/background.webp"),
      accessibilityLabel: "A barbershop stage",
    },
    prompt: {
      id: "zombie-apocalypse",
      version: 1,
      locale: "en-US",
      text: "What would this player be hilariously useless at during a zombie apocalypse?",
      category: "playful-roast",
      target: "opponent",
      safetyTier: "teen",
      moderationTags: ["fictional", "playful-roast"],
    },
  };
}

function rolePolicy(camera: string, microphone: string): DocumentData {
  return { camera, microphone };
}

function mediaPolicy(key: "loading" | GamePhase): DocumentData {
  const receive = rolePolicy("receive", "receive");
  const cameraOnly = rolePolicy("publish", "off");
  const publish = rolePolicy("publish", "publish");
  const off = rolePolicy("off", "off");
  const values: Record<string, readonly [DocumentData, DocumentData, DocumentData]> = {
    loading: [off, off, off],
    reveal: [cameraOnly, cameraOnly, receive],
    "snap-left": [publish, cameraOnly, receive],
    intermission: [cameraOnly, cameraOnly, receive],
    "snap-right": [cameraOnly, publish, receive],
    comeback: [publish, publish, receive],
    vote: [cameraOnly, cameraOnly, publish],
    report: [off, off, off],
  };
  const [leftPerformer, rightPerformer, audience] = values[key] ?? [off, off, off];
  return { key, revision: 1, leftPerformer, rightPerformer, audience };
}

function gameCommon(now = Date.now(), revision = 5): DocumentData {
  const createdAt = timestamp(now - 120_000);
  const pendingEndsAt = addMilliseconds(createdAt, 60_000);
  return {
    id: GAME_ID,
    worldId: WORLD_ID,
    schemaVersion: 1,
    revision,
    createdBySessionId: LEFT.sessionId,
    coordinatorSessionId: LEFT.sessionId,
    leftPerformerSessionId: LEFT.sessionId,
    rightPerformerSessionId: RIGHT.sessionId,
    participantCount: 3,
    audienceCount: 1,
    catalogVersion: 1,
    createdAt,
    pendingEndsAt,
    updatedAt: timestamp(now - 5_000),
    endedAt: null,
    returnToLobbyAt: null,
    expiresAt: null,
    purgeAt: addMilliseconds(pendingEndsAt, 60 * 60 * 1000),
    endReason: null,
    lastAcceptedCommandId: OLD_COMMAND_ID,
  };
}

function pendingGameFixture(
  options: { right?: boolean; audienceCount?: number; revision?: number; now?: number } = {},
): DocumentData {
  const now = options.now ?? Date.now();
  const right = options.right ?? true;
  const audienceCount = options.audienceCount ?? 0;
  const createdAt = timestamp(now - 30_000);
  const pendingEndsAt = addMilliseconds(createdAt, 60_000);
  return {
    ...gameCommon(now, options.revision ?? 0),
    rightPerformerSessionId: right ? RIGHT.sessionId : null,
    participantCount: 1 + (right ? 1 : 0) + audienceCount,
    audienceCount,
    createdAt,
    pendingEndsAt,
    purgeAt: addMilliseconds(pendingEndsAt, 60 * 60 * 1000),
    status: "pending",
    phase: null,
    preparationStartedAt: null,
    preparationEndsAt: null,
    phaseStartedAt: null,
    phaseEndsAt: null,
    currentTurn: "none",
    rosterLockedAt: null,
    matchupSnapshot: null,
    mediaPolicy: null,
    report: null,
  };
}

function loadingGameFixture(now = Date.now(), revision = 5): DocumentData {
  const preparationStartedAt = timestamp(now - 6_000);
  return {
    ...gameCommon(now, revision),
    status: "loading",
    phase: null,
    preparationStartedAt,
    preparationEndsAt: addMilliseconds(preparationStartedAt, 5_000),
    phaseStartedAt: null,
    phaseEndsAt: null,
    currentTurn: "none",
    rosterLockedAt: preparationStartedAt,
    matchupSnapshot: matchupSnapshot(),
    mediaPolicy: mediaPolicy("loading"),
    report: null,
  };
}

const PHASE_DURATION_MS: Record<GamePhase, number> = {
  reveal: 8_000,
  "snap-left": 30_000,
  intermission: 5_000,
  "snap-right": 30_000,
  comeback: 30_000,
  vote: 20_000,
  report: 12_000,
};

function phaseTurn(phase: GamePhase): string {
  if (phase === "snap-left") return "left";
  if (phase === "snap-right") return "right";
  if (phase === "comeback") return "both";
  return "none";
}

function reportFixture(options: {
  closedRevision: number;
  reportRevision: number;
  commandId: string;
  publishedAt: Timestamp;
  votingWindowId?: string;
  receivedBallotCount?: number;
  sumPositionMilli?: number;
}): DocumentData {
  const count = options.receivedBallotCount ?? 1;
  const sum = options.sumPositionMilli ?? 250;
  const denominator = count * 1000;
  const outcome =
    count === 0
      ? "no-contest"
      : sum * 2 < denominator
        ? "left"
        : sum * 2 > denominator
          ? "right"
          : "tie";
  const reportEndsAt = addMilliseconds(options.publishedAt, 12_000);
  return {
    schemaVersion: 1,
    gameId: GAME_ID,
    closedGameRevision: options.closedRevision,
    reportRevision: options.reportRevision,
    votingWindowId: options.votingWindowId ?? VOTING_WINDOW_ID,
    leftPerformer: {
      player: matchupSnapshot().leftPlayer,
      avatar: matchupSnapshot().leftAvatar,
    },
    rightPerformer: {
      player: matchupSnapshot().rightPlayer,
      avatar: matchupSnapshot().rightAvatar,
    },
    eligibleAudienceCount: 1,
    connectedAudienceCount: count === 0 ? 0 : 1,
    receivedBallotCount: count,
    sumPositionMilli: sum,
    leftScore: count === 0 ? null : { numerator: denominator - sum, denominator },
    rightScore: count === 0 ? null : { numerator: sum, denominator },
    outcome,
    winnerSessionId:
      outcome === "left" ? LEFT.sessionId : outcome === "right" ? RIGHT.sessionId : null,
    calculatedAt: options.publishedAt,
    publishedAt: options.publishedAt,
    coordinatorSessionId: LEFT.sessionId,
    commandId: options.commandId,
    reportEndsAt,
    returnToLobbyAt: reportEndsAt,
    expiresAt: reportEndsAt,
  };
}

function inGameFixture(
  phase: GamePhase,
  options: {
    revision?: number;
    phaseEnded?: boolean;
    reportCommandId?: string;
    now?: number;
  } = {},
): DocumentData {
  const now = options.now ?? Date.now();
  const revision = options.revision ?? 5;
  const duration = PHASE_DURATION_MS[phase];
  const startedAt = timestamp(options.phaseEnded ? now - duration - 1_000 : now - 1_000);
  const game: DocumentData = {
    ...gameCommon(now, revision),
    status: "in-game",
    phase,
    preparationStartedAt: timestamp(now - 80_000),
    preparationEndsAt: timestamp(now - 75_000),
    phaseStartedAt: startedAt,
    phaseEndsAt: addMilliseconds(startedAt, duration),
    currentTurn: phaseTurn(phase),
    rosterLockedAt: timestamp(now - 80_000),
    matchupSnapshot: matchupSnapshot(),
    mediaPolicy: mediaPolicy(phase),
    report: null,
  };
  if (phase === "vote") game.votingWindowId = VOTING_WINDOW_ID;
  if (phase === "report") {
    game.report = reportFixture({
      closedRevision: revision - 1,
      reportRevision: revision,
      commandId: options.reportCommandId ?? commandId(90),
      publishedAt: startedAt,
    });
  }
  return game;
}

function commandFixture(options: {
  id: string;
  actor: SessionFixture;
  kind: string;
  game?: DocumentData | null;
  payload: DocumentData;
  targetType?: "session" | "game";
  notAfter?: Timestamp;
}): DocumentData {
  const current = options.game ?? null;
  const targetType = options.targetType ?? "game";
  const notAfter = options.notAfter ?? fromNow(60_000);
  return {
    schemaVersion: 1,
    commandId: options.id,
    actorSessionId: options.actor.sessionId,
    worldId: WORLD_ID,
    targetType,
    targetId: targetType === "game" ? GAME_ID : options.actor.sessionId,
    gameId: targetType === "game" ? GAME_ID : null,
    expectedGameRevision: current?.revision ?? null,
    expectedGameStatus: current?.status ?? null,
    expectedGamePhase: current?.phase ?? null,
    payloadHash: HASH,
    clientCreatedAt: fromNow(-1_000),
    submittedAt: timestamp(Date.now()),
    notAfter,
    expiresAt: notAfter,
    purgeAt: addMilliseconds(notAfter, 60 * 60 * 1000),
    kind: options.kind,
    payload: options.payload,
  };
}

function remoteCommandForWrite(data: DocumentData): DocumentData {
  return { ...data, submittedAt: serverTimestamp() };
}

function acceptedReceipt(command: DocumentData, revision: number | null): DocumentData {
  return {
    schemaVersion: 1,
    commandId: command.commandId,
    actorSessionId: command.actorSessionId,
    targetType: command.targetType,
    targetId: command.targetId,
    commandKind: command.kind,
    payloadHash: command.payloadHash,
    acceptedRevision: revision,
    expiresAt: command.expiresAt,
    purgeAt: command.purgeAt,
    outcome: "accepted",
    acceptedAt: serverTimestamp(),
  };
}

function voteFixture(
  command: DocumentData,
  positionMilli = 250,
  purgeAt: Timestamp = command.purgeAt,
): DocumentData {
  return {
    schemaVersion: 1,
    playerSessionId: AUDIENCE.sessionId,
    gameId: GAME_ID,
    votingWindowId: VOTING_WINDOW_ID,
    expectedGameRevision: command.expectedGameRevision,
    expectedPhase: "vote",
    positionMilli,
    commandId: command.commandId,
    submittedAt: timestamp(Date.now() - 500),
    updatedAt: timestamp(Date.now() - 500),
    expiresAt: null,
    purgeAt,
  };
}

function coreEntries(game: DocumentData): SeedEntry[] {
  const now = Date.now();
  return [
    [worldPath(), worldFixture(now)],
    [bindingPath(LEFT.sessionId), bindingFixture(LEFT, now)],
    [bindingPath(RIGHT.sessionId), bindingFixture(RIGHT, now)],
    [bindingPath(AUDIENCE.sessionId), bindingFixture(AUDIENCE, now)],
    [bindingPath(OUTSIDER.sessionId), bindingFixture(OUTSIDER, now)],
    [playerPath(LEFT.sessionId), playerFixture(LEFT, { gameRole: "performer-left", now })],
    [playerPath(RIGHT.sessionId), playerFixture(RIGHT, { gameRole: "performer-right", now })],
    [playerPath(AUDIENCE.sessionId), playerFixture(AUDIENCE, { gameRole: "audience", now })],
    [playerPath(OUTSIDER.sessionId), playerFixture(OUTSIDER, { state: "lobby", now })],
    [gamePath(), game],
    [
      participantPath(LEFT.sessionId),
      participantFixture(LEFT, { role: "performer", side: "left", purgeAt: game.purgeAt, now }),
    ],
    [
      participantPath(RIGHT.sessionId),
      participantFixture(RIGHT, { role: "performer", side: "right", purgeAt: game.purgeAt, now }),
    ],
    [
      participantPath(AUDIENCE.sessionId),
      participantFixture(AUDIENCE, {
        role: "audience",
        voteEligible: game.phase === "vote" || game.phase === "report",
        votingWindowId: VOTING_WINDOW_ID,
        purgeAt: game.purgeAt,
        now,
      }),
    ],
  ];
}

async function seed(entries: readonly SeedEntry[]): Promise<void> {
  await testEnvironment.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await Promise.all(entries.map(([path, data]) => setDoc(doc(firestore, path), data)));
  });
}

async function seedCore(game: DocumentData): Promise<void> {
  await seed(coreEntries(game));
}

beforeAll(async () => {
  const rules = await readFile(new URL("../firestore.rules", import.meta.url), "utf8");
  testEnvironment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { host: "127.0.0.1", port: 8080, rules },
  });
});

beforeEach(async () => {
  await testEnvironment.clearFirestore();
});

afterAll(async () => {
  await testEnvironment.cleanup();
});

describe("immutable sentinel and anonymous session boundary", () => {
  test("allows the public sentinel get but denies every browser write", async () => {
    await seed([["connectionChecks/web", { ok: true }]]);
    const unauthenticated = testEnvironment.unauthenticatedContext().firestore();

    await assertSucceeds(getDoc(doc(unauthenticated, "connectionChecks/web")));
    await assertFails(setDoc(doc(unauthenticated, "connectionChecks/web"), { ok: false }));
    await assertFails(deleteDoc(doc(anonymousFirestore(LEFT), "connectionChecks/web")));
  });

  test("creates binding, player, command, and receipt atomically for an anonymous tab", async () => {
    await seed([[worldPath(), worldFixture()]]);
    const firestore = anonymousFirestore(LEFT);
    const now = timestamp(Date.now());
    const expiresAt = fromNow(60 * 60 * 1000);
    const purgeAt = addMilliseconds(expiresAt, 60 * 60 * 1000);
    const id = commandId(1);
    const command = commandFixture({
      id,
      actor: LEFT,
      kind: "create-session",
      targetType: "session",
      game: null,
      payload: { displayName: LEFT.displayName, tabClaimIdHash: HASH },
      notAfter: fromNow(60_000),
    });
    const batch = writeBatch(firestore);
    batch.set(doc(firestore, bindingPath(LEFT.sessionId)), {
      schemaVersion: 1,
      playerSessionId: LEFT.sessionId,
      authUid: LEFT.uid,
      tabClaimIdHash: HASH,
      createdAt: serverTimestamp(),
      expiresAt,
      purgeAt,
    });
    batch.set(doc(firestore, playerPath(LEFT.sessionId)), {
      ...playerFixture(LEFT, { state: "lobby", revision: 0 }),
      createdAt: now,
      updatedAt: now,
      lastSeenAt: now,
      leaseExpiresAt: addMilliseconds(now, 90_000),
      purgeAt,
      mediaReadiness: "permission-needed",
    });
    batch.set(
      doc(firestore, sessionCommandPath(LEFT.sessionId, id)),
      remoteCommandForWrite(command),
    );
    batch.set(doc(firestore, sessionReceiptPath(LEFT.sessionId, id)), acceptedReceipt(command, 0));

    await assertSucceeds(batch.commit());
  });

  test("rejects non-anonymous binding creation and cross-session reads", async () => {
    await seed([
      [worldPath(), worldFixture()],
      [bindingPath(LEFT.sessionId), bindingFixture(LEFT)],
    ]);
    const expiresAt = fromNow(60_000);

    await assertFails(
      setDoc(doc(passwordFirestore(OUTSIDER), bindingPath(OUTSIDER.sessionId)), {
        schemaVersion: 1,
        playerSessionId: OUTSIDER.sessionId,
        authUid: OUTSIDER.uid,
        tabClaimIdHash: HASH,
        createdAt: serverTimestamp(),
        expiresAt,
        purgeAt: addMilliseconds(expiresAt, 60 * 60 * 1000),
      }),
    );
    await assertFails(getDoc(doc(anonymousFirestore(OUTSIDER), bindingPath(LEFT.sessionId))));
  });

  test("allows owner heartbeat without a semantic revision and denies role forgery", async () => {
    const now = Date.now();
    const lobby = playerFixture(LEFT, { state: "lobby", revision: 8, now });
    await seed([
      [worldPath(), worldFixture(now)],
      [bindingPath(LEFT.sessionId), bindingFixture(LEFT, now)],
      [playerPath(LEFT.sessionId), lobby],
    ]);
    const firestore = anonymousFirestore(LEFT);
    const heartbeatAt = timestamp(Date.now());

    await assertSucceeds(
      updateDoc(doc(firestore, playerPath(LEFT.sessionId)), {
        displayName: "Left Renamed",
        updatedAt: heartbeatAt,
        lastSeenAt: heartbeatAt,
        leaseExpiresAt: addMilliseconds(heartbeatAt, 90_000),
        mediaReadiness: "muted",
      }),
    );
    await assertFails(
      updateDoc(doc(firestore, playerPath(LEFT.sessionId)), {
        revision: 9,
        state: "game",
        currentGameId: GAME_ID,
        gameRole: "performer-left",
      }),
    );

    const shortPurgePlayer = {
      ...lobby,
      purgeAt: fromNow(60_000),
    };
    await testEnvironment.clearFirestore();
    await seed([
      [worldPath(), worldFixture(now)],
      [bindingPath(LEFT.sessionId), bindingFixture(LEFT, now)],
      [playerPath(LEFT.sessionId), shortPurgePlayer],
    ]);
    const laterHeartbeat = timestamp(Date.now());
    await assertFails(
      updateDoc(doc(firestore, playerPath(LEFT.sessionId)), {
        updatedAt: laterHeartbeat,
        lastSeenAt: laterHeartbeat,
        leaseExpiresAt: addMilliseconds(laterHeartbeat, 90_000),
      }),
    );
  });

  test("accepts a bounded heartbeat command but never extends the immutable 24h binding", async () => {
    const now = Date.now();
    const lobby = playerFixture(LEFT, { state: "lobby", revision: 8, now });
    await seed([
      [worldPath(), worldFixture(now)],
      [bindingPath(LEFT.sessionId), bindingFixture(LEFT, now)],
      [playerPath(LEFT.sessionId), lobby],
    ]);
    const firestore = anonymousFirestore(LEFT);
    const id = commandId(2);
    const leaseBase = timestamp(Date.now());
    const command = commandFixture({
      id,
      actor: LEFT,
      kind: "heartbeat",
      targetType: "session",
      game: null,
      payload: { leaseExpiresAt: addMilliseconds(leaseBase, 90_000) },
      notAfter: fromNow(60_000),
    });

    await assertSucceeds(
      setDoc(
        doc(firestore, sessionCommandPath(LEFT.sessionId, id)),
        remoteCommandForWrite(command),
      ),
    );
    await assertFails(
      updateDoc(doc(firestore, bindingPath(LEFT.sessionId)), {
        expiresAt: fromNow(48 * 60 * 60 * 1000),
        purgeAt: fromNow(49 * 60 * 60 * 1000),
      }),
    );
  });

  test("allows an owner to abandon but rejects a cross-user terminal mutation", async () => {
    const now = Date.now();
    const lobby = playerFixture(LEFT, { state: "lobby", revision: 2, now });
    await seed([
      [worldPath(), worldFixture(now)],
      [bindingPath(LEFT.sessionId), bindingFixture(LEFT, now)],
      [bindingPath(OUTSIDER.sessionId), bindingFixture(OUTSIDER, now)],
      [playerPath(LEFT.sessionId), lobby],
      [playerPath(OUTSIDER.sessionId), playerFixture(OUTSIDER, { state: "lobby", now })],
    ]);
    const abandonedAt = timestamp(Date.now());
    const abandoned = {
      ...lobby,
      state: "abandoned",
      currentGameId: null,
      gameRole: null,
      revision: 3,
      updatedAt: abandonedAt,
      abandonedAt,
      expiresAt: abandonedAt,
      purgeAt: addMilliseconds(abandonedAt, 60 * 60 * 1000),
      reason: "user-request",
    };

    await assertSucceeds(
      setDoc(doc(anonymousFirestore(LEFT), playerPath(LEFT.sessionId)), abandoned),
    );
    await assertFails(
      setDoc(doc(anonymousFirestore(OUTSIDER), playerPath(LEFT.sessionId)), abandoned),
    );

    const activeGame = inGameFixture("snap-left");
    const activePlayer = playerFixture(LEFT, { gameRole: "performer-left" });
    const activeAbandonedAt = timestamp(Date.now());
    await testEnvironment.clearFirestore();
    await seedCore(activeGame);
    await assertFails(
      setDoc(doc(anonymousFirestore(LEFT), playerPath(LEFT.sessionId)), {
        ...activePlayer,
        state: "abandoned",
        currentGameId: null,
        gameRole: null,
        revision: 2,
        updatedAt: activeAbandonedAt,
        abandonedAt: activeAbandonedAt,
        expiresAt: activeAbandonedAt,
        purgeAt: addMilliseconds(activeAbandonedAt, 60 * 60 * 1000),
        reason: "user-request",
      }),
    );
  });
});

describe("typed immutable commands and receipts", () => {
  test("accepts one exact ballot command and rejects stale, malformed, and cross-user variants", async () => {
    const game = inGameFixture("vote");
    await seedCore(game);
    const id = commandId(10);
    const valid = commandFixture({
      id,
      actor: AUDIENCE,
      kind: "submit-ballot",
      game,
      payload: { votingWindowId: VOTING_WINDOW_ID, positionMilli: 250 },
      notAfter: game.phaseEndsAt,
    });

    await assertSucceeds(
      setDoc(doc(anonymousFirestore(AUDIENCE), gameCommandPath(id)), remoteCommandForWrite(valid)),
    );
    await assertFails(
      setDoc(
        doc(anonymousFirestore(OUTSIDER), gameCommandPath(commandId(11))),
        remoteCommandForWrite({ ...valid, commandId: commandId(11) }),
      ),
    );
    await assertFails(
      setDoc(
        doc(anonymousFirestore(AUDIENCE), gameCommandPath(commandId(12))),
        remoteCommandForWrite({
          ...valid,
          commandId: commandId(12),
          expectedGameRevision: game.revision - 1,
        }),
      ),
    );
    await assertFails(
      setDoc(
        doc(anonymousFirestore(AUDIENCE), gameCommandPath(commandId(13))),
        remoteCommandForWrite({
          ...valid,
          commandId: commandId(13),
          payload: { ...valid.payload, unexpected: true },
        }),
      ),
    );
  });

  test("rejects out-of-range ballot payloads and performer ballot commands", async () => {
    const game = inGameFixture("vote");
    await seedCore(game);
    const outOfRange = commandFixture({
      id: commandId(14),
      actor: AUDIENCE,
      kind: "submit-ballot",
      game,
      payload: { votingWindowId: VOTING_WINDOW_ID, positionMilli: 1001 },
      notAfter: game.phaseEndsAt,
    });
    const performer = commandFixture({
      id: commandId(15),
      actor: LEFT,
      kind: "submit-ballot",
      game,
      payload: { votingWindowId: VOTING_WINDOW_ID, positionMilli: 500 },
      notAfter: game.phaseEndsAt,
    });
    const oversizedReport = commandFixture({
      id: commandId(67),
      actor: LEFT,
      kind: "close-vote-and-publish-report",
      game,
      payload: {
        votingWindowId: VOTING_WINDOW_ID,
        eligibleAudienceCount: 7,
        connectedAudienceCount: 7,
      },
      notAfter: game.phaseEndsAt,
    });

    await assertFails(
      setDoc(
        doc(anonymousFirestore(AUDIENCE), gameCommandPath(outOfRange.commandId)),
        remoteCommandForWrite(outOfRange),
      ),
    );
    await assertFails(
      setDoc(
        doc(anonymousFirestore(LEFT), gameCommandPath(performer.commandId)),
        remoteCommandForWrite(performer),
      ),
    );
    await assertFails(
      setDoc(
        doc(anonymousFirestore(LEFT), gameCommandPath(oversizedReport.commandId)),
        remoteCommandForWrite(oversizedReport),
      ),
    );
  });

  test("keeps command and receipt documents immutable and payload-hash bound", async () => {
    const game = inGameFixture("vote");
    const id = commandId(16);
    const command = commandFixture({
      id,
      actor: AUDIENCE,
      kind: "submit-ballot",
      game,
      payload: { votingWindowId: VOTING_WINDOW_ID, positionMilli: 250 },
      notAfter: game.phaseEndsAt,
    });
    const vote = voteFixture(command, 250, game.purgeAt);
    await seed([
      ...coreEntries(game),
      [gameCommandPath(id), command],
      [votePath(AUDIENCE.sessionId), vote],
    ]);
    const firestore = anonymousFirestore(AUDIENCE);
    const receipt = acceptedReceipt(command, game.revision);

    await assertSucceeds(setDoc(doc(firestore, gameReceiptPath(id)), receipt));
    await assertFails(updateDoc(doc(firestore, gameCommandPath(id)), { payloadHash: OTHER_HASH }));
    await assertFails(deleteDoc(doc(firestore, gameCommandPath(id))));
    await assertFails(updateDoc(doc(firestore, gameReceiptPath(id)), { payloadHash: OTHER_HASH }));
    await assertFails(
      setDoc(doc(firestore, gameReceiptPath(commandId(17))), {
        ...receipt,
        commandId: commandId(17),
      }),
    );
  });

  test("lets a command actor observe an absent receipt without exposing it to outsiders", async () => {
    const game = inGameFixture("vote");
    const id = commandId(18);
    const command = commandFixture({
      id,
      actor: AUDIENCE,
      kind: "submit-ballot",
      game,
      payload: { votingWindowId: VOTING_WINDOW_ID, positionMilli: 250 },
      notAfter: game.phaseEndsAt,
    });
    await seed([...coreEntries(game), [gameCommandPath(id), command]]);

    await assertSucceeds(getDoc(doc(anonymousFirestore(AUDIENCE), gameReceiptPath(id))));
    await assertFails(getDoc(doc(anonymousFirestore(OUTSIDER), gameReceiptPath(id))));
  });
});

describe("pending roster and role assignment", () => {
  test("atomically creates the first pending Game, left participant, membership, command, and receipt", async () => {
    const now = Date.now();
    const lobby = playerFixture(LEFT, { state: "lobby", revision: 0, now });
    await seed([
      [worldPath(), worldFixture(now)],
      [bindingPath(LEFT.sessionId), bindingFixture(LEFT, now)],
      [playerPath(LEFT.sessionId), lobby],
    ]);
    const firestore = anonymousFirestore(LEFT);
    const id = commandId(20);
    const createdAt = timestamp(now);
    const pendingEndsAt = addMilliseconds(createdAt, 60_000);
    const gamePurgeAt = addMilliseconds(pendingEndsAt, 60 * 60 * 1000);
    const pending = {
      ...pendingGameFixture({ right: false, revision: 0, now }),
      createdAt,
      pendingEndsAt,
      updatedAt: createdAt,
      purgeAt: gamePurgeAt,
      lastAcceptedCommandId: id,
    };
    const command = commandFixture({
      id,
      actor: LEFT,
      kind: "create-game",
      game: null,
      payload: { catalogVersion: 1 },
    });
    const participant = {
      ...participantFixture(LEFT, {
        role: "performer",
        side: "left",
        revision: 0,
        purgeAt: gamePurgeAt,
        now,
      }),
      joinedAt: serverTimestamp(),
      readyAt: null,
      mediaConsent: {
        camera: "unknown",
        microphone: "unknown",
        audienceReactionOptIn: false,
      },
      mediaReadiness: "permission-needed",
    };
    const membership = {
      ...lobby,
      state: "game",
      currentGameId: GAME_ID,
      gameRole: "performer-left",
      revision: 1,
      updatedAt: serverTimestamp(),
    };
    const invalidBatch = writeBatch(firestore);
    invalidBatch.set(doc(firestore, gameCommandPath(id)), remoteCommandForWrite(command));
    invalidBatch.set(doc(firestore, gamePath()), {
      ...pending,
      pendingEndsAt: addMilliseconds(pendingEndsAt, 1),
    });
    invalidBatch.set(doc(firestore, participantPath(LEFT.sessionId)), participant);
    invalidBatch.set(doc(firestore, playerPath(LEFT.sessionId)), membership);
    invalidBatch.set(doc(firestore, gameReceiptPath(id)), acceptedReceipt(command, 0));
    await assertFails(invalidBatch.commit());

    const batch = writeBatch(firestore);
    batch.set(doc(firestore, gameCommandPath(id)), remoteCommandForWrite(command));
    batch.set(doc(firestore, gamePath()), pending);
    batch.set(doc(firestore, participantPath(LEFT.sessionId)), participant);
    batch.set(doc(firestore, playerPath(LEFT.sessionId)), membership);
    batch.set(doc(firestore, gameReceiptPath(id)), acceptedReceipt(command, 0));

    await assertSucceeds(batch.commit());
  });

  test("allows the first pending joiner to become right performer", async () => {
    const before = pendingGameFixture({ right: false, revision: 0 });
    const id = commandId(21);
    const command = commandFixture({
      id,
      actor: RIGHT,
      kind: "join-as-performer",
      game: before,
      payload: {},
    });
    const rightParticipant = {
      ...participantFixture(RIGHT, {
        role: "performer",
        side: "right",
        revision: 1,
        purgeAt: before.purgeAt,
      }),
      readyAt: null,
      joinedAt: timestamp(Date.now()),
      mediaConsent: {
        camera: "unknown",
        microphone: "unknown",
        audienceReactionOptIn: false,
      },
      mediaReadiness: "permission-needed",
    };
    await seed([
      ...coreEntries(before).filter(([path]) => path !== participantPath(RIGHT.sessionId)),
      [gameCommandPath(id), command],
      [participantPath(RIGHT.sessionId), rightParticipant],
    ]);

    await assertSucceeds(
      setDoc(doc(anonymousFirestore(LEFT), gamePath()), {
        ...before,
        revision: 1,
        rightPerformerSessionId: RIGHT.sessionId,
        participantCount: 2,
        updatedAt: serverTimestamp(),
        lastAcceptedCommandId: id,
      }),
    );
  });

  test("accepts a bounded third-player performer offer but rejects impersonated and late offers", async () => {
    const pending = pendingGameFixture({ right: true, audienceCount: 1, revision: 2 });
    const offerId = commandId(61);
    const offer = commandFixture({
      id: offerId,
      actor: OUTSIDER,
      kind: "join-as-performer",
      game: pending,
      payload: {},
    });
    await seedCore(pending);

    await assertSucceeds(
      setDoc(
        doc(anonymousFirestore(OUTSIDER), gameCommandPath(offerId)),
        remoteCommandForWrite(offer),
      ),
    );
    await assertFails(
      setDoc(
        doc(anonymousFirestore(LEFT), gameCommandPath(commandId(62))),
        remoteCommandForWrite({ ...offer, commandId: commandId(62) }),
      ),
    );

    const loading = loadingGameFixture();
    const lateId = commandId(63);
    const late = commandFixture({
      id: lateId,
      actor: OUTSIDER,
      kind: "join-as-performer",
      game: loading,
      payload: {},
    });
    await testEnvironment.clearFirestore();
    await seedCore(loading);
    await assertFails(
      setDoc(
        doc(anonymousFirestore(OUTSIDER), gameCommandPath(lateId)),
        remoteCommandForWrite(late),
      ),
    );

    const expiredPending = pendingGameFixture({
      right: true,
      audienceCount: 1,
      revision: 2,
      now: Date.now() - 61_000,
    });
    const expiredId = commandId(64);
    const expired = commandFixture({
      id: expiredId,
      actor: OUTSIDER,
      kind: "join-as-performer",
      game: expiredPending,
      payload: {},
    });
    await testEnvironment.clearFirestore();
    await seedCore(expiredPending);
    await assertFails(
      setDoc(
        doc(anonymousFirestore(OUTSIDER), gameCommandPath(expiredId)),
        remoteCommandForWrite(expired),
      ),
    );

    const full = pendingGameFixture({ right: true, audienceCount: 6, revision: 7 });
    const fullOfferId = commandId(65);
    const fullOffer = commandFixture({
      id: fullOfferId,
      actor: OUTSIDER,
      kind: "join-as-performer",
      game: full,
      payload: {},
    });
    const overCapacityId = commandId(66);
    const overCapacity = commandFixture({
      id: overCapacityId,
      actor: OUTSIDER,
      kind: "join-as-audience",
      game: full,
      payload: { audienceOfferCommandId: fullOfferId },
    });
    await testEnvironment.clearFirestore();
    await seed([...coreEntries(full), [gameCommandPath(fullOfferId), fullOffer]]);
    await assertFails(
      setDoc(
        doc(anonymousFirestore(OUTSIDER), gameCommandPath(overCapacityId)),
        remoteCommandForWrite(overCapacity),
      ),
    );
  });

  test("denies a forged third performer and all joins after roster lock", async () => {
    const pending = pendingGameFixture({ right: true, revision: 2 });
    const id = commandId(22);
    const forged = commandFixture({
      id,
      actor: AUDIENCE,
      kind: "join-as-performer",
      game: pending,
      payload: {},
    });
    await seed([...coreEntries(pending), [gameCommandPath(id), forged]]);

    await assertFails(
      setDoc(doc(anonymousFirestore(LEFT), gamePath()), {
        ...pending,
        revision: 3,
        rightPerformerSessionId: AUDIENCE.sessionId,
        participantCount: 4,
        updatedAt: serverTimestamp(),
        lastAcceptedCommandId: id,
      }),
    );

    const loading = loadingGameFixture();
    await testEnvironment.clearFirestore();
    await seedCore(loading);
    await assertFails(
      setDoc(
        doc(anonymousFirestore(LEFT), participantPath(OUTSIDER.sessionId)),
        participantFixture(OUTSIDER, { role: "audience" }),
      ),
    );
  });

  test("keeps participant role immutable while allowing bounded owner readiness", async () => {
    const pending = pendingGameFixture({ right: true, audienceCount: 1 });
    await seedCore(pending);
    const firestore = anonymousFirestore(AUDIENCE);
    const readyAt = timestamp(Date.now());

    await assertSucceeds(
      updateDoc(doc(firestore, participantPath(AUDIENCE.sessionId)), {
        readyAt,
        mediaReadiness: "muted",
        mediaConsent: { ...mediaConsent(), audienceReactionOptIn: false },
      }),
    );
    await assertFails(
      updateDoc(doc(firestore, participantPath(AUDIENCE.sessionId)), {
        role: "performer",
        performerSide: "right",
      }),
    );

    await testEnvironment.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), participantPath(AUDIENCE.sessionId)), {
        purgeAt: fromNow(-1_000),
      });
    });
    await assertFails(
      updateDoc(doc(firestore, participantPath(AUDIENCE.sessionId)), {
        readyAt: timestamp(Date.now()),
        mediaReadiness: "live",
      }),
    );
  });

  test("returns a noncreator from a pending roster without stranding membership", async () => {
    const before = pendingGameFixture({
      right: true,
      audienceCount: 1,
      revision: 2,
    });
    const id = commandId(23);
    const command = commandFixture({
      id,
      actor: AUDIENCE,
      kind: "leave-game",
      game: before,
      payload: {},
    });
    await seed([...coreEntries(before), [gameCommandPath(id), command]]);
    const firestore = anonymousFirestore(AUDIENCE);
    const expiresAt = timestamp(Date.now());
    const currentPlayer = (await getDoc(doc(firestore, playerPath(AUDIENCE.sessionId)))).data();
    const currentParticipant = (
      await getDoc(doc(firestore, participantPath(AUDIENCE.sessionId)))
    ).data();
    const batch = writeBatch(firestore);
    batch.set(doc(firestore, gamePath()), {
      ...before,
      revision: 3,
      participantCount: 2,
      audienceCount: 0,
      updatedAt: serverTimestamp(),
      lastAcceptedCommandId: id,
    });
    batch.set(doc(firestore, participantPath(AUDIENCE.sessionId)), {
      ...(currentParticipant ?? {}),
      expiresAt,
      purgeAt: addMilliseconds(expiresAt, 60 * 60 * 1000),
    });
    batch.set(doc(firestore, playerPath(AUDIENCE.sessionId)), {
      ...(currentPlayer ?? {}),
      state: "lobby",
      currentGameId: null,
      gameRole: null,
      revision: 2,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(firestore, gameReceiptPath(id)), acceptedReceipt(command, 3));

    await assertSucceeds(batch.commit());
  });

  test("ends a creator-owned pending game and cleans up the entire roster atomically", async () => {
    const before = pendingGameFixture({
      right: true,
      audienceCount: 1,
      revision: 2,
    });
    const id = commandId(24);
    const command = commandFixture({
      id,
      actor: LEFT,
      kind: "leave-game",
      game: before,
      payload: {},
    });
    await seed([...coreEntries(before), [gameCommandPath(id), command]]);
    const firestore = anonymousFirestore(LEFT);
    const roster = [LEFT, RIGHT, AUDIENCE] as const;
    const snapshots = await Promise.all(
      roster.map(async (session) => ({
        session,
        player: (await getDoc(doc(firestore, playerPath(session.sessionId)))).data() ?? {},
        participant:
          (await getDoc(doc(firestore, participantPath(session.sessionId)))).data() ?? {},
      })),
    );
    const endedAt = timestamp(Date.now());
    const purgeAt = addMilliseconds(endedAt, 60 * 60 * 1000);
    const batch = writeBatch(firestore);
    batch.set(doc(firestore, gamePath()), {
      ...before,
      revision: 3,
      updatedAt: serverTimestamp(),
      endedAt,
      returnToLobbyAt: endedAt,
      expiresAt: endedAt,
      purgeAt,
      endReason: "creator-left",
      lastAcceptedCommandId: id,
    });
    for (const snapshot of snapshots) {
      batch.set(doc(firestore, playerPath(snapshot.session.sessionId)), {
        ...snapshot.player,
        state: "lobby",
        currentGameId: null,
        gameRole: null,
        revision: (snapshot.player.revision as number) + 1,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(firestore, participantPath(snapshot.session.sessionId)), {
        ...snapshot.participant,
        expiresAt: endedAt,
        purgeAt,
      });
    }
    batch.set(doc(firestore, gameReceiptPath(id)), acceptedReceipt(command, 3));

    await assertSucceeds(batch.commit());
  });

  test("lets the creator leave and retire an elapsed pending game", async () => {
    const before = pendingGameFixture({
      right: true,
      audienceCount: 1,
      revision: 2,
      now: Date.now() - 61_000,
    });
    const id = commandId(68);
    const command = commandFixture({
      id,
      actor: LEFT,
      kind: "leave-game",
      game: before,
      payload: {},
    });
    await seedCore(before);
    const firestore = anonymousFirestore(LEFT);
    await assertSucceeds(
      setDoc(doc(firestore, gameCommandPath(id)), remoteCommandForWrite(command)),
    );

    const roster = [LEFT, RIGHT, AUDIENCE] as const;
    const snapshots = await Promise.all(
      roster.map(async (session) => ({
        session,
        player: (await getDoc(doc(firestore, playerPath(session.sessionId)))).data() ?? {},
        participant:
          (await getDoc(doc(firestore, participantPath(session.sessionId)))).data() ?? {},
      })),
    );
    const endedAt = timestamp(Date.now());
    const purgeAt = addMilliseconds(endedAt, 60 * 60 * 1000);
    const batch = writeBatch(firestore);
    batch.set(doc(firestore, gamePath()), {
      ...before,
      revision: 3,
      updatedAt: serverTimestamp(),
      endedAt,
      returnToLobbyAt: endedAt,
      expiresAt: endedAt,
      purgeAt,
      endReason: "creator-left",
      lastAcceptedCommandId: id,
    });
    for (const snapshot of snapshots) {
      batch.set(doc(firestore, playerPath(snapshot.session.sessionId)), {
        ...snapshot.player,
        state: "lobby",
        currentGameId: null,
        gameRole: null,
        revision: (snapshot.player.revision as number) + 1,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(firestore, participantPath(snapshot.session.sessionId)), {
        ...snapshot.participant,
        expiresAt: endedAt,
        purgeAt,
      });
    }
    batch.set(doc(firestore, gameReceiptPath(id)), acceptedReceipt(command, 3));

    await assertSucceeds(batch.commit());
  });

  test("lets the coordinator abort and retire an elapsed pending game", async () => {
    const active = pendingGameFixture({ right: true, audienceCount: 1, revision: 2 });
    const earlyId = commandId(69);
    const early = commandFixture({
      id: earlyId,
      actor: LEFT,
      kind: "abort-game",
      game: active,
      payload: {
        participantSessionId: LEFT.sessionId,
        reason: "pending-expired",
        votingWindowId: null,
      },
    });
    await seedCore(active);
    await assertFails(
      setDoc(doc(anonymousFirestore(LEFT), gameCommandPath(earlyId)), remoteCommandForWrite(early)),
    );

    const before = pendingGameFixture({
      right: true,
      audienceCount: 1,
      revision: 2,
      now: Date.now() - 61_000,
    });
    const id = commandId(70);
    const command = commandFixture({
      id,
      actor: LEFT,
      kind: "abort-game",
      game: before,
      payload: {
        participantSessionId: LEFT.sessionId,
        reason: "pending-expired",
        votingWindowId: null,
      },
    });
    await testEnvironment.clearFirestore();
    await seedCore(before);
    const firestore = anonymousFirestore(LEFT);
    await assertSucceeds(
      setDoc(doc(firestore, gameCommandPath(id)), remoteCommandForWrite(command)),
    );

    const roster = [LEFT, RIGHT, AUDIENCE] as const;
    const snapshots = await Promise.all(
      roster.map(async (session) => ({
        session,
        player: (await getDoc(doc(firestore, playerPath(session.sessionId)))).data() ?? {},
        participant:
          (await getDoc(doc(firestore, participantPath(session.sessionId)))).data() ?? {},
      })),
    );
    const endedAt = timestamp(Date.now());
    const purgeAt = addMilliseconds(endedAt, 60 * 60 * 1000);
    const batch = writeBatch(firestore);
    batch.set(doc(firestore, gamePath()), {
      ...before,
      revision: 3,
      updatedAt: serverTimestamp(),
      endedAt,
      returnToLobbyAt: endedAt,
      expiresAt: endedAt,
      purgeAt,
      endReason: "pending-expired",
      lastAcceptedCommandId: id,
    });
    for (const snapshot of snapshots) {
      batch.set(doc(firestore, playerPath(snapshot.session.sessionId)), {
        ...snapshot.player,
        state: "lobby",
        currentGameId: null,
        gameRole: null,
        revision: (snapshot.player.revision as number) + 1,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(firestore, participantPath(snapshot.session.sessionId)), {
        ...snapshot.participant,
        expiresAt: endedAt,
        purgeAt,
      });
    }
    batch.set(doc(firestore, gameReceiptPath(id)), acceptedReceipt(command, 3));

    await assertSucceeds(batch.commit());
  });
});

describe("loading, ordered phases, and coordinator authority", () => {
  test("allows exact pending-to-loading timing and rejects matchup or duration tampering", async () => {
    const before = pendingGameFixture({ right: true, audienceCount: 1, revision: 4 });
    const id = commandId(30);
    const command = commandFixture({
      id,
      actor: LEFT,
      kind: "start-loading",
      game: before,
      payload: { matchupSnapshot: matchupSnapshot() },
    });
    await seed([...coreEntries(before), [gameCommandPath(id), command]]);
    const start = timestamp(Date.now());
    const validAfter = {
      ...before,
      revision: 5,
      status: "loading",
      preparationStartedAt: start,
      preparationEndsAt: addMilliseconds(start, 5_000),
      rosterLockedAt: start,
      matchupSnapshot: matchupSnapshot(),
      mediaPolicy: mediaPolicy("loading"),
      updatedAt: serverTimestamp(),
      lastAcceptedCommandId: id,
    };

    await assertSucceeds(setDoc(doc(anonymousFirestore(LEFT), gamePath()), validAfter));

    await testEnvironment.clearFirestore();
    await seed([...coreEntries(before), [gameCommandPath(id), command]]);
    await assertFails(
      setDoc(doc(anonymousFirestore(LEFT), gamePath()), {
        ...validAfter,
        preparationEndsAt: addMilliseconds(start, 5_001),
      }),
    );
    await assertFails(
      setDoc(doc(anonymousFirestore(LEFT), gamePath()), {
        ...validAfter,
        matchupSnapshot: {
          ...matchupSnapshot(),
          rightPlayer: matchupSnapshot().leftPlayer,
        },
      }),
    );

    const stalePurgeAt = fromNow(-1_000);
    const stalePurgeBefore = { ...before, purgeAt: stalePurgeAt };
    const stalePurgeCommand = commandFixture({
      id,
      actor: LEFT,
      kind: "start-loading",
      game: stalePurgeBefore,
      payload: { matchupSnapshot: matchupSnapshot() },
    });
    await testEnvironment.clearFirestore();
    await seed([...coreEntries(stalePurgeBefore), [gameCommandPath(id), stalePurgeCommand]]);
    await assertFails(
      setDoc(doc(anonymousFirestore(LEFT), gamePath()), {
        ...validAfter,
        purgeAt: stalePurgeAt,
      }),
    );

    const expiredBefore = pendingGameFixture({
      right: true,
      audienceCount: 1,
      revision: 4,
      now: Date.now() - 61_000,
    });
    const expiredCommand = commandFixture({
      id,
      actor: LEFT,
      kind: "start-loading",
      game: expiredBefore,
      payload: { matchupSnapshot: matchupSnapshot() },
    });
    await testEnvironment.clearFirestore();
    await seed([...coreEntries(expiredBefore), [gameCommandPath(id), expiredCommand]]);
    await assertFails(
      setDoc(doc(anonymousFirestore(LEFT), gamePath()), {
        ...validAfter,
        createdAt: expiredBefore.createdAt,
        pendingEndsAt: expiredBefore.pendingEndsAt,
        purgeAt: expiredBefore.purgeAt,
      }),
    );
  });

  test("accepts the exact reveal-to-snap-left edge", async () => {
    const before = inGameFixture("reveal", { phaseEnded: true });
    const id = commandId(31);
    const command = commandFixture({
      id,
      actor: LEFT,
      kind: "advance-timed-phase",
      game: before,
      payload: { nextPhase: "snap-left" },
      notAfter: fromNow(10_000),
    });
    await seed([...coreEntries(before), [gameCommandPath(id), command]]);
    const start = timestamp(Date.now());

    await assertSucceeds(
      setDoc(doc(anonymousFirestore(LEFT), gamePath()), {
        ...before,
        revision: before.revision + 1,
        phase: "snap-left",
        phaseStartedAt: start,
        phaseEndsAt: addMilliseconds(start, 30_000),
        currentTurn: "left",
        mediaPolicy: mediaPolicy("snap-left"),
        updatedAt: serverTimestamp(),
        lastAcceptedCommandId: id,
      }),
    );
  });

  test("atomically opens voting, freezes audience eligibility, and receipts the command", async () => {
    const before = inGameFixture("comeback", { phaseEnded: true });
    const id = commandId(33);
    const command = commandFixture({
      id,
      actor: LEFT,
      kind: "begin-vote",
      game: before,
      payload: { votingWindowId: VOTING_WINDOW_ID },
      notAfter: fromNow(10_000),
    });
    await seed([...coreEntries(before), [gameCommandPath(id), command]]);
    const firestore = anonymousFirestore(LEFT);
    const audience = (await getDoc(doc(firestore, participantPath(AUDIENCE.sessionId)))).data();
    const start = timestamp(Date.now());
    const batch = writeBatch(firestore);
    batch.set(doc(firestore, gamePath()), {
      ...before,
      revision: before.revision + 1,
      phase: "vote",
      phaseStartedAt: start,
      phaseEndsAt: addMilliseconds(start, 20_000),
      currentTurn: "none",
      mediaPolicy: mediaPolicy("vote"),
      votingWindowId: VOTING_WINDOW_ID,
      updatedAt: serverTimestamp(),
      lastAcceptedCommandId: id,
    });
    batch.set(doc(firestore, participantPath(AUDIENCE.sessionId)), {
      ...(audience ?? {}),
      voteEligible: true,
      votingWindowId: VOTING_WINDOW_ID,
    });
    batch.set(doc(firestore, gameReceiptPath(id)), acceptedReceipt(command, before.revision + 1));
    await assertSucceeds(batch.commit());
  });

  test("rejects early, non-coordinator, wrong-window, and broadened begin-vote updates", async () => {
    const attempt = async (options: {
      actor: SessionFixture;
      before: DocumentData;
      id: string;
      override?: DocumentData;
    }) => {
      await testEnvironment.clearFirestore();
      const command = commandFixture({
        id: options.id,
        actor: options.actor,
        kind: "begin-vote",
        game: options.before,
        payload: { votingWindowId: VOTING_WINDOW_ID },
        notAfter: fromNow(10_000),
      });
      await seed([...coreEntries(options.before), [gameCommandPath(options.id), command]]);
      const start = timestamp(Date.now());
      await assertFails(
        setDoc(doc(anonymousFirestore(options.actor), gamePath()), {
          ...options.before,
          revision: options.before.revision + 1,
          phase: "vote",
          phaseStartedAt: start,
          phaseEndsAt: addMilliseconds(start, 20_000),
          currentTurn: "none",
          mediaPolicy: mediaPolicy("vote"),
          votingWindowId: VOTING_WINDOW_ID,
          updatedAt: serverTimestamp(),
          lastAcceptedCommandId: options.id,
          ...options.override,
        }),
      );
    };

    await attempt({
      actor: LEFT,
      before: inGameFixture("comeback", { phaseEnded: false }),
      id: commandId(34),
    });
    await attempt({
      actor: RIGHT,
      before: inGameFixture("comeback", { phaseEnded: true }),
      id: commandId(35),
    });
    await attempt({
      actor: LEFT,
      before: inGameFixture("comeback", { phaseEnded: true }),
      id: commandId(36),
      override: { votingWindowId: ABORT_WINDOW_ID },
    });
    const broadened = inGameFixture("comeback", { phaseEnded: true });
    await attempt({
      actor: LEFT,
      before: broadened,
      id: commandId(37),
      override: { participantCount: broadened.participantCount + 1 },
    });
  });

  test("rejects early, skipped, stale-revision, wrong-clock, and non-coordinator phase edges", async () => {
    const before = inGameFixture("reveal", { phaseEnded: false });
    const id = commandId(32);
    const command = commandFixture({
      id,
      actor: LEFT,
      kind: "advance-timed-phase",
      game: before,
      payload: { nextPhase: "snap-left" },
      notAfter: addMilliseconds(before.phaseEndsAt, 10_000),
    });
    await seed([...coreEntries(before), [gameCommandPath(id), command]]);
    const start = timestamp(Date.now());
    const after = {
      ...before,
      revision: before.revision + 1,
      phase: "snap-left",
      phaseStartedAt: start,
      phaseEndsAt: addMilliseconds(start, 30_000),
      currentTurn: "left",
      mediaPolicy: mediaPolicy("snap-left"),
      updatedAt: serverTimestamp(),
      lastAcceptedCommandId: id,
    };

    await assertFails(setDoc(doc(anonymousFirestore(LEFT), gamePath()), after));

    const ended = inGameFixture("reveal", { phaseEnded: true });
    await testEnvironment.clearFirestore();
    await seed([
      ...coreEntries(ended),
      [gameCommandPath(id), { ...command, expectedGameRevision: ended.revision }],
    ]);
    await assertFails(
      setDoc(doc(anonymousFirestore(LEFT), gamePath()), {
        ...after,
        revision: ended.revision + 1,
        phase: "snap-right",
        currentTurn: "right",
        mediaPolicy: mediaPolicy("snap-right"),
      }),
    );
    await assertFails(
      setDoc(doc(anonymousFirestore(LEFT), gamePath()), {
        ...after,
        revision: ended.revision + 2,
      }),
    );
    await assertFails(
      setDoc(doc(anonymousFirestore(LEFT), gamePath()), {
        ...after,
        revision: ended.revision + 1,
        phaseStartedAt: fromNow(3_000),
        phaseEndsAt: fromNow(33_000),
      }),
    );
    await assertFails(
      setDoc(doc(anonymousFirestore(OUTSIDER), gamePath()), {
        ...after,
        revision: ended.revision + 1,
      }),
    );
  });
});

describe("audience ballot window", () => {
  test("allows one audience ballot and an identity-preserving edit", async () => {
    const game = inGameFixture("vote");
    const firstId = commandId(40);
    const first = commandFixture({
      id: firstId,
      actor: AUDIENCE,
      kind: "submit-ballot",
      game,
      payload: { votingWindowId: VOTING_WINDOW_ID, positionMilli: 250 },
      notAfter: game.phaseEndsAt,
    });
    await seed([...coreEntries(game), [gameCommandPath(firstId), first]]);
    const firestore = anonymousFirestore(AUDIENCE);

    await assertSucceeds(
      setDoc(doc(firestore, votePath(AUDIENCE.sessionId)), {
        ...voteFixture(first, 250, game.purgeAt),
        submittedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );

    const secondId = commandId(41);
    const second = commandFixture({
      id: secondId,
      actor: AUDIENCE,
      kind: "submit-ballot",
      game,
      payload: { votingWindowId: VOTING_WINDOW_ID, positionMilli: 800 },
      notAfter: game.phaseEndsAt,
    });
    await seed([[gameCommandPath(secondId), second]]);
    await assertSucceeds(
      updateDoc(doc(firestore, votePath(AUDIENCE.sessionId)), {
        positionMilli: 800,
        commandId: secondId,
        updatedAt: serverTimestamp(),
      }),
    );

    await testEnvironment.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), votePath(AUDIENCE.sessionId)), {
        purgeAt: fromNow(-1_000),
      });
    });
    const stalePurgeId = commandId(71);
    const stalePurgeCommand = commandFixture({
      id: stalePurgeId,
      actor: AUDIENCE,
      kind: "submit-ballot",
      game,
      payload: { votingWindowId: VOTING_WINDOW_ID, positionMilli: 900 },
      notAfter: game.phaseEndsAt,
    });
    await seed([[gameCommandPath(stalePurgeId), stalePurgeCommand]]);
    await assertFails(
      updateDoc(doc(firestore, votePath(AUDIENCE.sessionId)), {
        positionMilli: 900,
        commandId: stalePurgeId,
        updatedAt: serverTimestamp(),
      }),
    );
  });

  test("rejects cross-user, performer, wrong-window, stale-revision, and late ballots", async () => {
    const game = inGameFixture("vote");
    const id = commandId(42);
    const command = commandFixture({
      id,
      actor: AUDIENCE,
      kind: "submit-ballot",
      game,
      payload: { votingWindowId: VOTING_WINDOW_ID, positionMilli: 500 },
      notAfter: game.phaseEndsAt,
    });
    await seed([...coreEntries(game), [gameCommandPath(id), command]]);
    const vote = {
      ...voteFixture(command, 500, game.purgeAt),
      submittedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    await assertFails(
      setDoc(doc(anonymousFirestore(OUTSIDER), votePath(AUDIENCE.sessionId)), vote),
    );
    await assertFails(
      setDoc(doc(anonymousFirestore(LEFT), votePath(LEFT.sessionId)), {
        ...vote,
        playerSessionId: LEFT.sessionId,
      }),
    );
    await assertFails(
      setDoc(doc(anonymousFirestore(AUDIENCE), votePath(AUDIENCE.sessionId)), {
        ...vote,
        votingWindowId: ABORT_WINDOW_ID,
      }),
    );
    await assertFails(
      setDoc(doc(anonymousFirestore(AUDIENCE), votePath(AUDIENCE.sessionId)), {
        ...vote,
        expectedGameRevision: game.revision - 1,
      }),
    );

    const closed = inGameFixture("vote", { phaseEnded: true });
    await testEnvironment.clearFirestore();
    await seed([
      ...coreEntries(closed),
      [gameCommandPath(id), { ...command, expectedGameRevision: closed.revision }],
    ]);
    await assertFails(
      setDoc(doc(anonymousFirestore(AUDIENCE), votePath(AUDIENCE.sessionId)), vote),
    );
  });

  test("denies audience vote listing while allowing the coordinator's bounded close read", async () => {
    const game = inGameFixture("vote");
    await seedCore(game);
    const audience = anonymousFirestore(AUDIENCE);
    const coordinator = anonymousFirestore(LEFT);

    await assertFails(getDocs(query(collection(audience, `${gamePath()}/votes`), limit(6))));
    await assertSucceeds(getDocs(query(collection(coordinator, `${gamePath()}/votes`), limit(6))));
  });
});

describe("report close, disconnect abort, and terminal denial", () => {
  test("publishes one exact embedded rational report after the vote deadline", async () => {
    const before = inGameFixture("vote", { phaseEnded: true });
    const id = commandId(50);
    const command = commandFixture({
      id,
      actor: LEFT,
      kind: "close-vote-and-publish-report",
      game: before,
      payload: {
        votingWindowId: VOTING_WINDOW_ID,
        eligibleAudienceCount: 1,
        connectedAudienceCount: 1,
      },
      notAfter: fromNow(10_000),
    });
    await seed([...coreEntries(before), [gameCommandPath(id), command]]);
    const start = timestamp(Date.now());
    const report = reportFixture({
      closedRevision: before.revision,
      reportRevision: before.revision + 1,
      commandId: id,
      publishedAt: start,
    });
    const { votingWindowId: _removed, ...withoutVotingWindow } = before;
    void _removed;

    await assertSucceeds(
      setDoc(doc(anonymousFirestore(LEFT), gamePath()), {
        ...withoutVotingWindow,
        revision: before.revision + 1,
        phase: "report",
        phaseStartedAt: start,
        phaseEndsAt: report.reportEndsAt,
        currentTurn: "none",
        mediaPolicy: mediaPolicy("report"),
        report,
        updatedAt: serverTimestamp(),
        lastAcceptedCommandId: id,
      }),
    );
  });

  test("rejects early close, inconsistent report math, and a non-coordinator close", async () => {
    const before = inGameFixture("vote", { phaseEnded: false });
    const id = commandId(51);
    const command = commandFixture({
      id,
      actor: LEFT,
      kind: "close-vote-and-publish-report",
      game: before,
      payload: {
        votingWindowId: VOTING_WINDOW_ID,
        eligibleAudienceCount: 1,
        connectedAudienceCount: 1,
      },
      notAfter: addMilliseconds(before.phaseEndsAt, 10_000),
    });
    await seed([...coreEntries(before), [gameCommandPath(id), command]]);
    const start = timestamp(Date.now());
    const report = reportFixture({
      closedRevision: before.revision,
      reportRevision: before.revision + 1,
      commandId: id,
      publishedAt: start,
    });
    const { votingWindowId: _removed, ...withoutVotingWindow } = before;
    void _removed;
    const after = {
      ...withoutVotingWindow,
      revision: before.revision + 1,
      phase: "report",
      phaseStartedAt: start,
      phaseEndsAt: report.reportEndsAt,
      currentTurn: "none",
      mediaPolicy: mediaPolicy("report"),
      report,
      updatedAt: serverTimestamp(),
      lastAcceptedCommandId: id,
    };

    await assertFails(setDoc(doc(anonymousFirestore(LEFT), gamePath()), after));

    const ended = inGameFixture("vote", { phaseEnded: true });
    await testEnvironment.clearFirestore();
    await seed([
      ...coreEntries(ended),
      [gameCommandPath(id), { ...command, expectedGameRevision: ended.revision }],
    ]);
    await assertFails(
      setDoc(doc(anonymousFirestore(LEFT), gamePath()), {
        ...after,
        report: {
          ...report,
          sumPositionMilli: 900,
          outcome: "left",
          winnerSessionId: LEFT.sessionId,
        },
      }),
    );
    await assertFails(setDoc(doc(anonymousFirestore(OUTSIDER), gamePath()), after));
  });

  test("returns an active participant and expires membership and votes after report", async () => {
    const before = inGameFixture("report", { phaseEnded: true });
    const id = commandId(54);
    const command = commandFixture({
      id,
      actor: AUDIENCE,
      kind: "return-to-lobby",
      game: before,
      payload: {},
    });
    const ballotCommand = commandFixture({
      id: commandId(49),
      actor: AUDIENCE,
      kind: "submit-ballot",
      game: { ...before, revision: before.revision - 1, phase: "vote" },
      payload: { votingWindowId: VOTING_WINDOW_ID, positionMilli: 250 },
    });
    const ballot = voteFixture(ballotCommand, 250, before.purgeAt);
    await seed([
      ...coreEntries(before),
      [gameCommandPath(id), command],
      [votePath(AUDIENCE.sessionId), ballot],
    ]);
    const firestore = anonymousFirestore(AUDIENCE);
    const currentPlayer = (await getDoc(doc(firestore, playerPath(AUDIENCE.sessionId)))).data();
    const currentParticipant = (
      await getDoc(doc(firestore, participantPath(AUDIENCE.sessionId)))
    ).data();
    const endedAt = timestamp(Date.now());
    const purgeAt = addMilliseconds(endedAt, 60 * 60 * 1000);
    const batch = writeBatch(firestore);
    batch.set(doc(firestore, gamePath()), {
      ...before,
      revision: before.revision + 1,
      updatedAt: serverTimestamp(),
      endedAt,
      returnToLobbyAt: endedAt,
      expiresAt: endedAt,
      purgeAt,
      endReason: "completed",
      lastAcceptedCommandId: id,
    });
    batch.set(doc(firestore, playerPath(AUDIENCE.sessionId)), {
      ...(currentPlayer ?? {}),
      state: "lobby",
      currentGameId: null,
      gameRole: null,
      revision: (currentPlayer?.revision as number) + 1,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(firestore, participantPath(AUDIENCE.sessionId)), {
      ...(currentParticipant ?? {}),
      expiresAt: endedAt,
      purgeAt,
    });
    batch.set(doc(firestore, votePath(AUDIENCE.sessionId)), {
      ...ballot,
      expiresAt: endedAt,
      purgeAt,
    });
    batch.set(doc(firestore, gameReceiptPath(id)), acceptedReceipt(command, before.revision + 1));

    await assertSucceeds(batch.commit());
    await assertFails(
      updateDoc(doc(firestore, votePath(AUDIENCE.sessionId)), {
        purgeAt: addMilliseconds(purgeAt, 1),
      }),
    );
  });

  test("ends loading after coordinator failure and cleans up the entire roster atomically", async () => {
    const before = loadingGameFixture(Date.now(), 5);
    const id = commandId(55);
    const command = commandFixture({
      id,
      actor: LEFT,
      kind: "abort-game",
      game: before,
      payload: {
        participantSessionId: LEFT.sessionId,
        reason: "loading-failed",
        votingWindowId: null,
      },
    });
    await seed([...coreEntries(before), [gameCommandPath(id), command]]);
    const firestore = anonymousFirestore(LEFT);
    const roster = [LEFT, RIGHT, AUDIENCE] as const;
    const snapshots = await Promise.all(
      roster.map(async (session) => ({
        session,
        player: (await getDoc(doc(firestore, playerPath(session.sessionId)))).data() ?? {},
        participant:
          (await getDoc(doc(firestore, participantPath(session.sessionId)))).data() ?? {},
      })),
    );
    const endedAt = timestamp(Date.now());
    const purgeAt = addMilliseconds(endedAt, 60 * 60 * 1000);
    const batch = writeBatch(firestore);
    batch.set(doc(firestore, gamePath()), {
      ...before,
      revision: 6,
      updatedAt: serverTimestamp(),
      endedAt,
      returnToLobbyAt: endedAt,
      expiresAt: endedAt,
      purgeAt,
      endReason: "loading-failed",
      lastAcceptedCommandId: id,
    });
    for (const snapshot of snapshots) {
      batch.set(doc(firestore, playerPath(snapshot.session.sessionId)), {
        ...snapshot.player,
        state: "lobby",
        currentGameId: null,
        gameRole: null,
        revision: (snapshot.player.revision as number) + 1,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(firestore, participantPath(snapshot.session.sessionId)), {
        ...snapshot.participant,
        expiresAt: endedAt,
        purgeAt,
      });
    }
    batch.set(doc(firestore, gameReceiptPath(id)), acceptedReceipt(command, 6));

    await assertSucceeds(batch.commit());
  });

  test("rejects disconnect abort before grace and accepts its command after grace", async () => {
    const game = inGameFixture("snap-left");
    const now = Date.now();
    const earlyDisconnect = timestamp(now - 5_000);
    const lateDisconnect = timestamp(now - 20_000);
    const id = commandId(52);
    const command = commandFixture({
      id,
      actor: RIGHT,
      kind: "abort-game",
      game,
      payload: {
        participantSessionId: LEFT.sessionId,
        reason: "disconnect-grace-expired",
        votingWindowId: ABORT_WINDOW_ID,
      },
    });
    await seed([
      ...coreEntries(game).filter(([path]) => path !== participantPath(LEFT.sessionId)),
      [
        participantPath(LEFT.sessionId),
        participantFixture(LEFT, {
          role: "performer",
          side: "left",
          disconnectedAt: earlyDisconnect,
          now,
        }),
      ],
    ]);

    await assertFails(
      setDoc(doc(anonymousFirestore(RIGHT), gameCommandPath(id)), remoteCommandForWrite(command)),
    );

    await testEnvironment.clearFirestore();
    await seed([
      ...coreEntries(game).filter(([path]) => path !== participantPath(LEFT.sessionId)),
      [
        participantPath(LEFT.sessionId),
        participantFixture(LEFT, {
          role: "performer",
          side: "left",
          disconnectedAt: lateDisconnect,
          now,
        }),
      ],
    ]);
    await assertSucceeds(
      setDoc(doc(anonymousFirestore(RIGHT), gameCommandPath(id)), remoteCommandForWrite(command)),
    );
  });

  test("denies all later game commands, ballots, and transitions after logical end", async () => {
    const endedAt = timestamp(Date.now() - 1_000);
    const ended: DocumentData = {
      ...inGameFixture("report", { phaseEnded: true }),
      endedAt,
      returnToLobbyAt: endedAt,
      expiresAt: endedAt,
      purgeAt: addMilliseconds(endedAt, 60 * 60 * 1000),
      endReason: "completed",
    };
    await seedCore(ended);
    const command = commandFixture({
      id: commandId(53),
      actor: AUDIENCE,
      kind: "return-to-lobby",
      game: ended,
      payload: {},
    });

    await assertFails(
      setDoc(
        doc(anonymousFirestore(AUDIENCE), gameCommandPath(command.commandId)),
        remoteCommandForWrite(command),
      ),
    );
    await assertFails(
      setDoc(doc(anonymousFirestore(AUDIENCE), votePath(AUDIENCE.sessionId)), {
        ...voteFixture(command),
        submittedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(anonymousFirestore(LEFT), gamePath()), { revision: ended.revision + 1 }),
    );
  });
});

describe("catalog and default-deny boundaries", () => {
  test("allows authenticated catalog reads but denies browser catalog writes", async () => {
    await seed([
      [worldPath(), worldFixture()],
      [`${worldPath()}/avatars/snap-king`, { id: "snap-king", version: 1 }],
    ]);
    const firestore = anonymousFirestore(LEFT);

    await assertSucceeds(getDoc(doc(firestore, `${worldPath()}/avatars/snap-king`)));
    await assertFails(
      setDoc(doc(firestore, `${worldPath()}/avatars/another`), { id: "another", version: 1 }),
    );
  });

  test("denies unknown descendants and requires bounded active-only roster queries", async () => {
    const pending = pendingGameFixture();
    const expiredAt = fromNow(-1_000);
    await seed([
      ...coreEntries(pending),
      [
        participantPath(OUTSIDER.sessionId),
        {
          ...participantFixture(OUTSIDER, { role: "audience", purgeAt: pending.purgeAt }),
          expiresAt: expiredAt,
          purgeAt: addMilliseconds(expiredAt, 60 * 60 * 1000),
        },
      ],
    ]);
    const firestore = anonymousFirestore(LEFT);

    await assertFails(getDoc(doc(firestore, `${gamePath()}/reports/final`)));
    await assertSucceeds(
      getDocs(
        query(
          // Rules require the query to prove it returns pending, unended Games.
          // Local reconciliation applies the exact pending deadline.
          // The one seeded document satisfies the bounded lobby contract.
          collection(firestore, `${worldPath()}/games`),
          where("status", "==", "pending"),
          where("endedAt", "==", null),
          orderBy("pendingEndsAt", "desc"),
          limit(8),
        ),
      ),
    );
    const activeRoster = await assertSucceeds(
      getDocs(
        query(
          collection(firestore, `${gamePath()}/participants`),
          where("expiresAt", "==", null),
          limit(8),
        ),
      ),
    );
    expect(activeRoster.size).toBe(3);
    await assertFails(
      getDocs(query(collection(firestore, `${gamePath()}/participants`), limit(8))),
    );
    await assertFails(
      getDocs(
        query(
          collection(firestore, `${gamePath()}/participants`),
          where("expiresAt", "==", null),
          limit(9),
        ),
      ),
    );
    await assertFails(getDocs(query(collection(firestore, `${worldPath()}/games`), limit(9))));
  });
});
