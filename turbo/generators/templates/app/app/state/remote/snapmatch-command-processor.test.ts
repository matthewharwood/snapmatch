import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  AcceptedCommandReceiptSchema,
  CommandSchema,
  CURRENT_SCHEMA_VERSION,
  PlayerSessionIdSchema,
  PlayerSessionSchema,
  PURGE_DELAY_MS,
  RemoteCommandSchema,
  ResolvedTimestampSchema,
} from "@snapmatch/schemas";
import type { Firestore, Transaction } from "firebase/firestore";

const actualFirestore = await import("firebase/firestore");

type FakeReference = { path: string };
type RecordedWrite = { path: string; value: Record<string, unknown> };

const documents = new Map<string, Record<string, unknown>>();
const writes: RecordedWrite[] = [];
const batchWrites: RecordedWrite[] = [];
const bootstrapEvents: string[] = [];
let batchCommitCount = 0;
let batchCommitError: unknown = null;
let transactionError: unknown = null;

function referencePath(segments: readonly string[]): string {
  return segments.join("/");
}

function fakeSnapshot(reference: FakeReference) {
  const value = documents.get(reference.path);
  return {
    id: reference.path.split("/").at(-1) ?? "",
    exists: () => value !== undefined,
    data: () => value,
  };
}

const transaction = {
  get: async (reference: FakeReference) => fakeSnapshot(reference),
  set: (reference: FakeReference, value: Record<string, unknown>) => {
    writes.push({ path: reference.path, value });
    documents.set(reference.path, value);
  },
};

mock.module("firebase/firestore", () => ({
  ...actualFirestore,
  doc: (_firestore: Firestore, ...segments: string[]) => ({ path: referencePath(segments) }),
  getDoc: async (reference: FakeReference) => {
    bootstrapEvents.push(`get:${reference.path}`);
    return fakeSnapshot(reference);
  },
  getDocFromServer: async (reference: FakeReference) => {
    bootstrapEvents.push(`get-server:${reference.path}`);
    return fakeSnapshot(reference);
  },
  runTransaction: async <Result>(
    _firestore: Firestore,
    update: (activeTransaction: Transaction) => Promise<Result>,
  ) => {
    if (transactionError !== null) throw transactionError;
    return update(transaction as unknown as Transaction);
  },
  writeBatch: () => {
    const pendingWrites: RecordedWrite[] = [];
    return {
      set(reference: FakeReference, value: Record<string, unknown>) {
        pendingWrites.push({ path: reference.path, value });
      },
      async commit() {
        batchCommitCount += 1;
        bootstrapEvents.push("commit");
        batchWrites.push(...pendingWrites);
        if (batchCommitError !== null) throw batchCommitError;
      },
    };
  },
}));

const {
  bootstrapPlayerSession,
  participantIdsForTransaction,
  playerIdsForTransaction,
  processCommandEffects,
} = await import("./snapmatch-command-processor");

const WORLD_ID = "main";
const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION_ID = "22222222-2222-4222-8222-222222222222";
const GAME_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HASH = "a".repeat(64);

function resolved(epochMilliseconds: number) {
  return ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });
}

function sessionCommand(
  kind: "heartbeat" | "abandon-session",
  now: number,
  payload: Record<string, unknown>,
) {
  return CommandSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId:
      kind === "heartbeat"
        ? "70000000-0000-4000-8000-000000000001"
        : "70000000-0000-4000-8000-000000000002",
    actorSessionId: SESSION_ID,
    worldId: WORLD_ID,
    targetType: "session",
    targetId: SESSION_ID,
    gameId: null,
    expectedGameRevision: null,
    expectedGameStatus: null,
    expectedGamePhase: null,
    payloadHash: HASH,
    clientCreatedAt: resolved(kind === "heartbeat" ? now : now - 10),
    submittedAt: resolved(now),
    notAfter: resolved(now + 15_000),
    expiresAt: resolved(now + 15_000),
    purgeAt: resolved(now + 15_000 + PURGE_DELAY_MS),
    kind,
    payload,
  });
}

function createSessionCommand(now: number) {
  return CommandSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId: "70000000-0000-4000-8000-000000000003",
    actorSessionId: SESSION_ID,
    worldId: WORLD_ID,
    targetType: "session",
    targetId: SESSION_ID,
    gameId: null,
    expectedGameRevision: null,
    expectedGameStatus: null,
    expectedGamePhase: null,
    payloadHash: HASH,
    clientCreatedAt: resolved(now - 10),
    submittedAt: {
      state: "pending",
      localEstimateEpochMilliseconds: now,
    },
    notAfter: resolved(now + 15_000),
    expiresAt: resolved(now + 15_000),
    purgeAt: resolved(now + 15_000 + PURGE_DELAY_MS),
    kind: "create-session",
    payload: {
      displayName: "Player One",
      tabClaimIdHash: HASH,
    },
  });
}

function rosterCommand(kind: "begin-vote" | "return-to-lobby", now: number) {
  return CommandSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId:
      kind === "begin-vote"
        ? "70000000-0000-4000-8000-000000000004"
        : "70000000-0000-4000-8000-000000000005",
    actorSessionId: SESSION_ID,
    worldId: WORLD_ID,
    targetType: "game",
    targetId: GAME_ID,
    gameId: GAME_ID,
    expectedGameRevision: 7,
    expectedGameStatus: "in-game",
    expectedGamePhase: kind === "begin-vote" ? "comeback" : "report",
    payloadHash: HASH,
    clientCreatedAt: resolved(now),
    submittedAt: resolved(now + 1),
    notAfter: resolved(now + 15_000),
    expiresAt: resolved(now + 15_000),
    purgeAt: resolved(now + 15_000 + PURGE_DELAY_MS),
    kind,
    payload:
      kind === "begin-vote" ? { votingWindowId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" } : {},
  });
}

function player(now: number, activeGame: boolean) {
  return PlayerSessionSchema.parse({
    id: SESSION_ID,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    displayName: "Player One",
    state: activeGame ? "game" : "lobby",
    currentGameId: activeGame ? GAME_ID : null,
    gameRole: activeGame ? "performer-left" : null,
    revision: activeGame ? 1 : 0,
    createdAt: resolved(now - 60_000),
    updatedAt: resolved(now - 1_000),
    lastSeenAt: resolved(now - 1_000),
    leaseExpiresAt: resolved(now + 89_000),
    expiresAt: null,
    purgeAt: resolved(now + 24 * 60 * 60 * 1_000 + PURGE_DELAY_MS),
    mediaReadiness: "live",
  });
}

function seed(command: ReturnType<typeof sessionCommand>, activeGame: boolean): void {
  const commandPath = `worlds/${WORLD_ID}/sessionBindings/${SESSION_ID}/commands/${command.commandId}`;
  const playerPath = `worlds/${WORLD_ID}/players/${SESSION_ID}`;
  documents.set(commandPath, RemoteCommandSchema.parse(command));
  documents.set(playerPath, player(Date.now(), activeGame));
}

beforeEach(() => {
  documents.clear();
  writes.length = 0;
  batchWrites.length = 0;
  bootstrapEvents.length = 0;
  batchCommitCount = 0;
  batchCommitError = null;
  transactionError = null;
});

describe("Snapmatch command processor runtime effects", () => {
  test("reads only the actor Player for begin-vote while retaining cleanup roster reads", () => {
    const now = Date.now();
    const actorId = PlayerSessionIdSchema.parse(SESSION_ID);
    const audienceId = PlayerSessionIdSchema.parse(OTHER_SESSION_ID);
    const roster = [
      { playerSessionId: actorId, role: "performer" as const },
      { playerSessionId: audienceId, role: "audience" as const },
    ];
    const beginVote = rosterCommand("begin-vote", now);
    const beginVoteParticipantIds = participantIdsForTransaction(beginVote, roster);

    expect(beginVoteParticipantIds.map(String)).toEqual([OTHER_SESSION_ID]);
    expect(beginVoteParticipantIds.map(String)).not.toContain(SESSION_ID);
    expect(playerIdsForTransaction(beginVote, beginVoteParticipantIds).map(String)).toEqual([
      SESSION_ID,
    ]);
    expect(
      playerIdsForTransaction(
        rosterCommand("return-to-lobby", now),
        roster.map((participant) => participant.playerSessionId),
      ).map(String),
    ).toEqual([SESSION_ID, OTHER_SESSION_ID]);
  });

  test("uses the public Player discriminator before a first session bootstrap", async () => {
    const command = createSessionCommand(Date.now());

    const receipt = await bootstrapPlayerSession(
      {} as Firestore,
      "firebase-user-00000001",
      command,
    );

    expect(receipt).toMatchObject({
      outcome: "accepted",
      commandId: command.commandId,
      commandKind: "create-session",
    });
    expect(batchCommitCount).toBe(1);
    expect(bootstrapEvents).toEqual([`get:worlds/${WORLD_ID}/players/${SESSION_ID}`, "commit"]);
    expect(batchWrites.map((write) => write.path)).toEqual([
      `worlds/${WORLD_ID}/sessionBindings/${SESSION_ID}`,
      `worlds/${WORLD_ID}/players/${SESSION_ID}`,
      `worlds/${WORLD_ID}/sessionBindings/${SESSION_ID}/commands/${command.commandId}`,
      `worlds/${WORLD_ID}/sessionBindings/${SESSION_ID}/receipts/${command.commandId}`,
    ]);
  });

  test("uses the public Player to read the exact private receipt on an idempotent retry", async () => {
    const now = Date.now();
    const command = createSessionCommand(now);
    const receiptPath = `worlds/${WORLD_ID}/sessionBindings/${SESSION_ID}/receipts/${command.commandId}`;
    const racedReceipt = AcceptedCommandReceiptSchema.parse({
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
      acceptedAt: resolved(now),
    });
    documents.set(`worlds/${WORLD_ID}/players/${SESSION_ID}`, player(now, false));
    documents.set(receiptPath, racedReceipt);

    const receipt = await bootstrapPlayerSession(
      {} as Firestore,
      "firebase-user-00000001",
      command,
    );

    expect(receipt).toEqual(racedReceipt);
    expect(batchCommitCount).toBe(0);
    expect(bootstrapEvents).toEqual([
      `get:worlds/${WORLD_ID}/players/${SESSION_ID}`,
      `get:${receiptPath}`,
    ]);
  });

  test("applies a heartbeat Player write and an exact accepted receipt", async () => {
    const now = Date.now();
    const command = sessionCommand("heartbeat", now, {
      leaseExpiresAt: resolved(now + 90_000),
    });
    seed(command, false);

    const receipt = await processCommandEffects({} as Firestore, command);

    expect(receipt).toMatchObject({
      outcome: "accepted",
      commandId: command.commandId,
      commandKind: "heartbeat",
    });
    expect(writes.map((write) => write.path)).toEqual([
      `worlds/${WORLD_ID}/players/${SESSION_ID}`,
      `worlds/${WORLD_ID}/sessionBindings/${SESSION_ID}/receipts/${command.commandId}`,
    ]);
    expect(writes[0]?.value).toMatchObject({
      id: SESSION_ID,
      state: "lobby",
      currentGameId: null,
    });
    expect(writes[1]?.value).toMatchObject({
      outcome: "accepted",
      commandId: command.commandId,
    });
  });

  test("recovers a concurrent effect failure only from the exact immutable receipt", async () => {
    const now = Date.now();
    const command = sessionCommand("heartbeat", now, {
      leaseExpiresAt: resolved(now + 90_000),
    });
    const receiptPath = `worlds/${WORLD_ID}/sessionBindings/${SESSION_ID}/receipts/${command.commandId}`;
    const exactReceipt = AcceptedCommandReceiptSchema.parse({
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
      outcome: "accepted",
      acceptedAt: resolved(now + 1),
    });
    const concurrentFailure = new Error("permission-denied");
    seed(command, false);
    documents.set(receiptPath, exactReceipt);
    transactionError = concurrentFailure;

    await expect(processCommandEffects({} as Firestore, command)).resolves.toEqual(exactReceipt);
    expect(bootstrapEvents).toContain(`get-server:${receiptPath}`);

    documents.delete(receiptPath);
    await expect(processCommandEffects({} as Firestore, command)).rejects.toBe(concurrentFailure);

    documents.set(
      receiptPath,
      AcceptedCommandReceiptSchema.parse({
        ...exactReceipt,
        payloadHash: "b".repeat(64),
      }),
    );
    await expect(processCommandEffects({} as Firestore, command)).rejects.toBe(concurrentFailure);
  });

  test("rejects active-game abandon without mutating the Player", async () => {
    const now = Date.now();
    const command = sessionCommand("abandon-session", now, { reason: "user-request" });
    seed(command, true);

    const receipt = await processCommandEffects({} as Firestore, command);

    expect(receipt).toMatchObject({
      outcome: "rejected",
      commandId: command.commandId,
      commandKind: "abandon-session",
      code: "conflict",
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]?.path).toBe(
      `worlds/${WORLD_ID}/sessionBindings/${SESSION_ID}/receipts/${command.commandId}`,
    );
  });
});
