import { describe, expect, test } from "bun:test";
import {
  type Command,
  CommandReceiptSchema,
  CommandSchema,
  CommittedReplicaRecordSchema,
  CURRENT_SCHEMA_VERSION,
  DEFAULT_WORLD,
  GameSchema,
  type OutboxEntry,
  OutboxEntrySchema,
  type ReplicaNamespace,
  ReplicaNamespaceSchema,
  ResolvedTimestampSchema,
} from "@snapmatch/schemas";

import { APP_DB_VERSION } from "./db";
import { ApplyAuthoritativeStateInputSchema, PersistOptimisticCommandInputSchema } from "./persist";
import {
  classifyOutboxSendability,
  collectOwnedReplicaNamespaces,
  conflictsWithPendingGameEstablishment,
  isOwnedByRetirementIntent,
  isSameNamespace,
  observedDurableRowMatches,
  ReplicaStorageError,
  RetirementIntentSchema,
  receiptExactlyMatchesOutbox,
  reconcileOutboxReceipt,
  replicaNamespaceFromKey,
  replicaStoreKey,
  replicaStoreMapKey,
  SendableOutboxContextSchema,
  selectSendableOutbox,
  shouldApplyReplicaRecord,
} from "./storage-schema";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION_ID = "22222222-2222-4222-8222-222222222222";
const GAME_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_GAME_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const COMMAND_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER_COMMAND_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const AUTH_UID = "anonymous-auth-uid-000001";
const HASH = "0".repeat(64);

function at(epochMilliseconds: number) {
  return ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });
}

function namespace(gameId: string | null = null): ReplicaNamespace {
  return ReplicaNamespaceSchema.parse({
    namespaceKey: `${AUTH_UID}:main:${SESSION_ID}:${gameId ?? "lobby"}`,
    authUid: AUTH_UID,
    worldId: "main",
    playerSessionId: SESSION_ID,
    gameId,
  });
}

function createSessionCommand(commandId = COMMAND_ID): Command {
  return CommandSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId,
    actorSessionId: SESSION_ID,
    worldId: "main",
    targetType: "session",
    targetId: SESSION_ID,
    gameId: null,
    expectedGameRevision: null,
    expectedGameStatus: null,
    expectedGamePhase: null,
    payloadHash: HASH,
    clientCreatedAt: at(1_000),
    submittedAt: { state: "pending", localEstimateEpochMilliseconds: 1_000 },
    notAfter: at(61_000),
    expiresAt: at(61_000),
    purgeAt: at(3_661_000),
    kind: "create-session",
    payload: { displayName: "Player One", tabClaimIdHash: HASH },
  });
}

function pendingGame(revision = 2) {
  return GameSchema.parse({
    id: GAME_ID,
    worldId: "main",
    schemaVersion: CURRENT_SCHEMA_VERSION,
    revision,
    createdBySessionId: SESSION_ID,
    coordinatorSessionId: SESSION_ID,
    leftPerformerSessionId: SESSION_ID,
    rightPerformerSessionId: null,
    participantCount: 1,
    audienceCount: 0,
    catalogVersion: 1,
    createdAt: at(1_000),
    pendingEndsAt: at(61_000),
    updatedAt: at(2_000),
    endedAt: null,
    returnToLobbyAt: null,
    expiresAt: null,
    purgeAt: at(3_661_000),
    endReason: null,
    lastAcceptedCommandId: null,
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
  });
}

function joinCommand(commandId = COMMAND_ID): Command {
  return CommandSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId,
    actorSessionId: SESSION_ID,
    worldId: "main",
    targetType: "game",
    targetId: GAME_ID,
    gameId: GAME_ID,
    expectedGameRevision: 2,
    expectedGameStatus: "pending",
    expectedGamePhase: null,
    payloadHash: HASH,
    clientCreatedAt: at(1_000),
    submittedAt: { state: "pending", localEstimateEpochMilliseconds: 1_000 },
    notAfter: at(61_000),
    expiresAt: at(61_000),
    purgeAt: at(3_661_000),
    kind: "join-as-performer",
    payload: {},
  });
}

function joinCommandForGame(
  gameId: string,
  commandId: string,
  kind: "join-as-performer" | "join-as-audience" = "join-as-performer",
  audienceOfferCommandId = COMMAND_ID,
): Command {
  return CommandSchema.parse({
    ...joinCommand(commandId),
    targetId: gameId,
    gameId,
    kind,
    payload: kind === "join-as-audience" ? { audienceOfferCommandId } : {},
  });
}

function outboxEntry(
  command: Command = createSessionCommand(),
  overrides: Record<string, unknown> = {},
): OutboxEntry {
  const owningNamespace = namespace(command.gameId);
  return OutboxEntrySchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ...owningNamespace,
    command,
    orderingEpochMilliseconds: command.clientCreatedAt.epochMilliseconds,
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    status: "queued",
    receipt: null,
    ...overrides,
  });
}

function acceptedReceipt(command: Command = createSessionCommand()) {
  return CommandReceiptSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId: command.commandId,
    actorSessionId: command.actorSessionId,
    targetType: command.targetType,
    targetId: command.targetId,
    commandKind: command.kind,
    payloadHash: command.payloadHash,
    acceptedRevision: command.expectedGameRevision,
    expiresAt: command.expiresAt,
    purgeAt: command.purgeAt,
    outcome: "accepted",
    acceptedAt: at(3_000),
  });
}

describe("replica namespace isolation", () => {
  test("compares Auth, session, world, and game together", () => {
    const lobby = namespace();
    expect(isSameNamespace(lobby, namespace())).toBe(true);
    expect(isSameNamespace(lobby, namespace(GAME_ID))).toBe(false);
    const otherSession = ReplicaNamespaceSchema.parse({
      ...lobby,
      namespaceKey: `${AUTH_UID}:main:${OTHER_SESSION_ID}:lobby`,
      playerSessionId: OTHER_SESSION_ID,
    });
    expect(isSameNamespace(lobby, otherSession)).toBe(false);
  });

  test("rejects a durable row whose namespace key disagrees with its identity fields", () => {
    const lobby = namespace();
    expect(
      ReplicaNamespaceSchema.safeParse({
        ...lobby,
        namespaceKey: `${AUTH_UID}:main:${OTHER_SESSION_ID}:lobby`,
      }).success,
    ).toBe(false);
    expect(
      OutboxEntrySchema.safeParse({
        ...outboxEntry(),
        namespaceKey: `${AUTH_UID}:main:${OTHER_SESSION_ID}:lobby`,
      }).success,
    ).toBe(false);
  });

  test("enumerates lobby and historical Game namespaces across mixed durable rows", () => {
    const lobby = namespace();
    const game = namespace(GAME_ID);
    const foreign = ReplicaNamespaceSchema.parse({
      ...lobby,
      namespaceKey: `${AUTH_UID}:main:${OTHER_SESSION_ID}:lobby`,
      playerSessionId: OTHER_SESSION_ID,
    });
    const result = collectOwnedReplicaNamespaces(
      {
        authUid: lobby.authUid,
        worldId: lobby.worldId,
        playerSessionId: lobby.playerSessionId,
      },
      [
        { ...lobby, store: "activeSessionPointers" },
        { ...game, store: "replicaRecords" },
        { namespace: game, store: "quarantine" },
        { ...foreign, store: "outbox" },
        { ...lobby, namespaceKey: game.namespaceKey, store: "malformed" },
      ],
    );
    expect(result.map((item) => item.namespaceKey)).toEqual(
      [lobby.namespaceKey, game.namespaceKey].sort(),
    );
  });

  test("recovers colon-bearing Auth identities from canonical namespace keys", () => {
    const authUid = "anonymous:auth:uid:namespace-test-0001";
    const parsed = replicaNamespaceFromKey(`${authUid}:main:${SESSION_ID}:${GAME_ID}`);
    expect(parsed).toMatchObject({
      authUid,
      worldId: "main",
      playerSessionId: SESSION_ID,
      gameId: GAME_ID,
    });
  });

  test("guards repair deletes against a replacement written by another tab", () => {
    const observed = { namespaceKey: namespace().namespaceKey, retainUntil: 2_000 };
    expect(observedDurableRowMatches(structuredClone(observed), observed)).toBe(true);
    expect(
      observedDurableRowMatches(
        { retainUntil: 2_000, namespaceKey: namespace().namespaceKey },
        observed,
      ),
    ).toBe(true);
    expect(observedDurableRowMatches({ ...observed, retainUntil: 3_000 }, observed)).toBe(false);
  });

  test("suppresses lobby and Game rows owned by a durable retirement intent", () => {
    const intent = RetirementIntentSchema.parse({
      schemaVersion: 1,
      ...namespace(),
      tabClaimIdHash: HASH,
      reason: "principal-lost",
      stagedAt: at(2_000),
    });
    expect(isOwnedByRetirementIntent(namespace(GAME_ID), [intent])).toBe(true);
    expect(isOwnedByRetirementIntent({ namespace: namespace(GAME_ID) }, [intent])).toBe(true);
    expect(
      isOwnedByRetirementIntent(
        { sourceStore: "activeSessionPointers", sourceKey: HASH, namespace: null },
        [intent],
      ),
    ).toBe(true);
    expect(
      isOwnedByRetirementIntent({ ...namespace(), playerSessionId: OTHER_SESSION_ID }, [intent]),
    ).toBe(false);
  });
});

describe("sendable outbox policy", () => {
  test("allows a due, unexpired session command", () => {
    const entry = outboxEntry();
    const context = SendableOutboxContextSchema.parse({
      namespace: namespace(),
      currentGame: null,
      nowEpochMilliseconds: 2_000,
    });
    expect(classifyOutboxSendability(entry, context)).toEqual({ sendable: true });
  });

  test("blocks retry delay and command deadline", () => {
    const context = SendableOutboxContextSchema.parse({
      namespace: namespace(),
      currentGame: null,
      nowEpochMilliseconds: 2_000,
    });
    expect(
      classifyOutboxSendability(
        outboxEntry(createSessionCommand(), {
          nextAttemptAt: { state: "resolved", epochMilliseconds: 3_000 },
        }),
        context,
      ),
    ).toEqual({ sendable: false, reason: "retry-not-due" });
    expect(
      classifyOutboxSendability(
        outboxEntry(),
        SendableOutboxContextSchema.parse({ ...context, nowEpochMilliseconds: 61_000 }),
      ),
    ).toEqual({ sendable: false, reason: "command-expired" });
  });

  test("requires exact game revision, status, and phase expectations", () => {
    const entry = outboxEntry(joinCommand());
    const base = {
      namespace: namespace(GAME_ID),
      currentGame: pendingGame(),
      nowEpochMilliseconds: 2_000,
    };
    expect(classifyOutboxSendability(entry, SendableOutboxContextSchema.parse(base))).toEqual({
      sendable: true,
    });
    expect(
      classifyOutboxSendability(
        entry,
        SendableOutboxContextSchema.parse({ ...base, currentGame: pendingGame(3) }),
      ),
    ).toEqual({ sendable: false, reason: "stale-revision" });
  });

  test("returns only sendable commands in deterministic creation order", () => {
    const later = outboxEntry(createSessionCommand(OTHER_COMMAND_ID), {
      orderingEpochMilliseconds: 2_000,
    });
    const earlier = outboxEntry();
    const sending = outboxEntry(createSessionCommand("dddddddd-dddd-4ddd-8ddd-dddddddddddd"), {
      status: "sending",
    });
    const context = SendableOutboxContextSchema.parse({
      namespace: namespace(),
      currentGame: null,
      nowEpochMilliseconds: 2_000,
    });
    expect(
      selectSendableOutbox([later, sending, earlier], context).map(
        (entry) => entry.command.commandId,
      ),
    ).toEqual([earlier.command.commandId, later.command.commandId]);
  });
});

describe("prospective Game establishment isolation", () => {
  test("blocks a second pending room while keeping exact retries idempotent", () => {
    const first = outboxEntry(joinCommand());
    const second = outboxEntry(joinCommandForGame(OTHER_GAME_ID, OTHER_COMMAND_ID));
    expect(conflictsWithPendingGameEstablishment(second, [first])).toBe(true);
    expect(conflictsWithPendingGameEstablishment(first, [first])).toBe(false);
  });

  test("allows the referenced audience follow-up and ignores terminal offers", () => {
    const performerOffer = outboxEntry(joinCommand());
    const audience = outboxEntry(
      joinCommandForGame(GAME_ID, OTHER_COMMAND_ID, "join-as-audience", COMMAND_ID),
    );
    expect(conflictsWithPendingGameEstablishment(audience, [performerOffer])).toBe(false);

    const acknowledgedOffer = outboxEntry(joinCommand(), {
      status: "acknowledged",
      receipt: acceptedReceipt(joinCommand()),
    });
    const nextRoom = outboxEntry(
      joinCommandForGame(OTHER_GAME_ID, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"),
    );
    expect(conflictsWithPendingGameEstablishment(nextRoom, [acknowledgedOffer])).toBe(false);
  });
});

describe("receipt reconciliation", () => {
  test("accepts only an exact immutable receipt and makes the row terminal", () => {
    const entry = outboxEntry();
    const receipt = acceptedReceipt();
    expect(receiptExactlyMatchesOutbox(entry, receipt)).toBe(true);
    expect(reconcileOutboxReceipt(entry, receipt).status).toBe("acknowledged");
  });

  test("surfaces mismatched receipts as typed storage failures", () => {
    const entry = outboxEntry();
    const receipt = acceptedReceipt(createSessionCommand(OTHER_COMMAND_ID));
    expect(receiptExactlyMatchesOutbox(entry, receipt)).toBe(false);
    expect(() => reconcileOutboxReceipt(entry, receipt)).toThrow(ReplicaStorageError);
  });
});

describe("replica revision policy", () => {
  test("rejects a stale authoritative revision and accepts an equal idempotent revision", () => {
    const ns = namespace();
    const base = CommittedReplicaRecordSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      ...ns,
      recordKey: "worlds/main",
      entityId: "main",
      entityType: "world",
      committedRevision: null,
      committedAt: at(5_000),
      expiresAt: null,
      value: { ...DEFAULT_WORLD, updatedAt: at(5_000) },
    });
    const stale = CommittedReplicaRecordSchema.parse({
      ...base,
      committedAt: at(4_000),
      value: { ...DEFAULT_WORLD, updatedAt: at(4_000) },
    });
    expect(shouldApplyReplicaRecord(base, stale)).toBe(false);
    expect(shouldApplyReplicaRecord(base, base)).toBe(true);
  });
});

describe("concurrent replica lane identity", () => {
  test("keeps the same Firestore path in lobby and Game namespaces", () => {
    const lobby = namespace();
    const game = namespace(GAME_ID);
    const recordKey = "worlds/main";
    expect(replicaStoreKey(lobby.namespaceKey, recordKey)).not.toEqual(
      replicaStoreKey(game.namespaceKey, recordKey),
    );

    const rows = new Map([
      [replicaStoreMapKey(lobby.namespaceKey, recordKey), { lane: "lobby" }],
      [replicaStoreMapKey(game.namespaceKey, recordKey), { lane: "game" }],
    ]);
    expect(rows.size).toBe(2);
  });

  test("removing the Game lane preserves the lobby row needed after pointer return", () => {
    const lobby = namespace();
    const game = namespace(GAME_ID);
    const recordKey = "worlds/main/players/11111111-1111-4111-8111-111111111111";
    const rows = new Map([
      [replicaStoreMapKey(lobby.namespaceKey, recordKey), "lobby"],
      [replicaStoreMapKey(game.namespaceKey, recordKey), "game"],
    ]);

    rows.delete(replicaStoreMapKey(game.namespaceKey, recordKey));
    expect(rows.get(replicaStoreMapKey(lobby.namespaceKey, recordKey))).toBe("lobby");
    expect(rows.size).toBe(1);
  });
});

test("optimistic persistence requires its command in the same projection checkpoint", () => {
  const entry = outboxEntry();
  const valid = PersistOptimisticCommandInputSchema.safeParse({
    entry,
    checkpoint: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      ...namespace(),
      committedRevision: 0,
      pendingCommandIds: [entry.command.commandId],
      projectionHash: HASH,
      updatedAt: at(2_000),
    },
  });
  expect(valid.success).toBe(true);
  expect(
    PersistOptimisticCommandInputSchema.safeParse({
      entry,
      checkpoint: valid.success ? { ...valid.data.checkpoint, pendingCommandIds: [] } : null,
    }).success,
  ).toBe(false);
});

test("authoritative receipt input removes the command from the pending projection", () => {
  const entry = outboxEntry();
  const owningNamespace = namespace();
  const checkpoint = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ...owningNamespace,
    committedRevision: 0,
    pendingCommandIds: [entry.command.commandId],
    projectionHash: HASH,
    updatedAt: at(2_000),
  };
  const input = {
    namespace: owningNamespace,
    events: [],
    receipt: acceptedReceipt(),
    projectionCheckpoint: checkpoint,
    syncCheckpoint: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      ...owningNamespace,
      listenerGeneration: 1,
      lastServerRevision: 0,
      lastReceiptId: entry.command.commandId,
      lastSuccessfulSyncAt: at(3_000),
      retryCount: 0,
      nextRetryAt: null,
    },
    observedAt: at(3_000),
  };
  expect(ApplyAuthoritativeStateInputSchema.safeParse(input).success).toBe(false);
  expect(
    ApplyAuthoritativeStateInputSchema.safeParse({
      ...input,
      projectionCheckpoint: { ...checkpoint, pendingCommandIds: [] },
    }).success,
  ).toBe(true);
});

test("database schema advances cumulatively through durable retirement intents", () => {
  expect(APP_DB_VERSION).toBe(5);
});
