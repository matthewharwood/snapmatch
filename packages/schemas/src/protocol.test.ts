import { describe, expect, test } from "bun:test";
import { CURRENT_SCHEMA_VERSION, decodeVersionedValue, PURGE_DELAY_MS } from "./primitives";
import {
  ActiveSessionPointerSchema,
  CommandKindSchema,
  CommandReceiptSchema,
  CommandSchema,
  CommittedReplicaRecordSchema,
  OutboxEntrySchema,
  QuarantineRecordSchema,
  RemoteCommandSchema,
  ReplicaNamespaceSchema,
  TombstoneRecordSchema,
  VoteSchema,
} from "./protocol";
import {
  AUDIENCE_SESSION_ID,
  GAME_ID,
  LEFT_SESSION_ID,
  makePendingGame,
  makeRevealSnapshot,
  RIGHT_SESSION_ID,
  resolvedAt,
  VOTING_WINDOW_ID,
  WORLD_ID,
} from "./test-fixtures";

const PAYLOAD_HASH = "f".repeat(64);
const AUTH_UID = "anonymous-auth-uid-1234567890";
const TAB_CLAIM_HASH = "a".repeat(64);

function commandId(index: number): string {
  return `00000000-0000-4000-8000-${index.toString().padStart(12, "0")}`;
}

function gameCommandBase(index: number) {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId: commandId(index),
    actorSessionId: LEFT_SESSION_ID,
    worldId: WORLD_ID,
    targetType: "game",
    targetId: GAME_ID,
    gameId: GAME_ID,
    expectedGameRevision: 2,
    expectedGameStatus: "pending",
    expectedGamePhase: null,
    payloadHash: PAYLOAD_HASH,
    clientCreatedAt: resolvedAt(0),
    submittedAt: resolvedAt(1),
    notAfter: resolvedAt(100_000),
    expiresAt: resolvedAt(100_000),
    purgeAt: resolvedAt(100_000 + PURGE_DELAY_MS),
  };
}

describe("immutable command inventory", () => {
  test("parses every canonical wire kind and no planning-era aliases", () => {
    const sessionBase = {
      ...gameCommandBase(1),
      targetType: "session",
      targetId: LEFT_SESSION_ID,
      gameId: null,
      expectedGameRevision: null,
      expectedGameStatus: null,
      expectedGamePhase: null,
    };
    const commands = [
      {
        ...sessionBase,
        kind: "create-session",
        payload: { displayName: "Player One", tabClaimIdHash: TAB_CLAIM_HASH },
      },
      {
        ...sessionBase,
        commandId: commandId(2),
        kind: "heartbeat",
        payload: { leaseExpiresAt: resolvedAt(90_000) },
      },
      {
        ...sessionBase,
        commandId: commandId(3),
        kind: "abandon-session",
        payload: { reason: "user-request" },
      },
      {
        ...gameCommandBase(4),
        kind: "create-game",
        expectedGameRevision: null,
        expectedGameStatus: null,
        payload: { catalogVersion: 1 },
      },
      { ...gameCommandBase(5), kind: "join-as-performer", payload: {} },
      {
        ...gameCommandBase(6),
        kind: "join-as-audience",
        payload: { audienceOfferCommandId: commandId(5) },
      },
      { ...gameCommandBase(7), kind: "leave-game", payload: {} },
      {
        ...gameCommandBase(8),
        kind: "set-ready",
        payload: {
          ready: true,
          mediaConsent: {
            camera: "granted",
            microphone: "granted",
            audienceReactionOptIn: false,
          },
        },
      },
      {
        ...gameCommandBase(9),
        kind: "start-loading",
        payload: { matchupSnapshot: makeRevealSnapshot() },
      },
      {
        ...gameCommandBase(10),
        kind: "begin-reveal",
        expectedGameStatus: "loading",
        payload: {},
      },
      {
        ...gameCommandBase(11),
        kind: "advance-timed-phase",
        expectedGameStatus: "in-game",
        expectedGamePhase: "reveal",
        payload: { nextPhase: "snap-left" },
      },
      {
        ...gameCommandBase(12),
        kind: "mark-disconnected",
        payload: { participantSessionId: RIGHT_SESSION_ID },
      },
      {
        ...gameCommandBase(13),
        kind: "resume-participant",
        payload: { participantSessionId: RIGHT_SESSION_ID },
      },
      {
        ...gameCommandBase(14),
        kind: "begin-vote",
        expectedGameStatus: "in-game",
        expectedGamePhase: "comeback",
        payload: { votingWindowId: VOTING_WINDOW_ID },
      },
      {
        ...gameCommandBase(15),
        kind: "submit-ballot",
        actorSessionId: AUDIENCE_SESSION_ID,
        expectedGameStatus: "in-game",
        expectedGamePhase: "vote",
        payload: { votingWindowId: VOTING_WINDOW_ID, positionMilli: 500 },
      },
      {
        ...gameCommandBase(16),
        kind: "close-vote-and-publish-report",
        expectedGameStatus: "in-game",
        expectedGamePhase: "vote",
        payload: {
          votingWindowId: VOTING_WINDOW_ID,
          eligibleAudienceCount: 1,
          connectedAudienceCount: 1,
        },
      },
      {
        ...gameCommandBase(17),
        kind: "abort-game",
        expectedGameStatus: "in-game",
        expectedGamePhase: "vote",
        payload: {
          participantSessionId: RIGHT_SESSION_ID,
          reason: "disconnect-grace-expired",
          votingWindowId: VOTING_WINDOW_ID,
        },
      },
      {
        ...gameCommandBase(18),
        kind: "return-to-lobby",
        expectedGameStatus: "in-game",
        expectedGamePhase: "report",
        payload: {},
      },
    ];
    expect(commands.map((command) => CommandSchema.parse(command).kind)).toEqual(
      CommandKindSchema.options,
    );
    expect(
      CommandSchema.safeParse({
        ...gameCommandBase(19),
        kind: "abort-game",
        expectedGameStatus: "pending",
        expectedGamePhase: null,
        payload: {
          participantSessionId: LEFT_SESSION_ID,
          reason: "pending-expired",
          votingWindowId: null,
        },
      }).success,
    ).toBe(true);
    expect(CommandSchema.safeParse({ ...commands[0], kind: "join-game" }).success).toBe(false);
  });

  test("separates pending local submission from resolved remote ordering", () => {
    const pending = {
      ...gameCommandBase(19),
      kind: "join-as-performer",
      submittedAt: {
        state: "pending",
        localEstimateEpochMilliseconds: 1,
      },
      payload: {},
    };
    expect(CommandSchema.safeParse(pending).success).toBe(true);
    expect(RemoteCommandSchema.safeParse(pending).success).toBe(false);
    expect(CommandSchema.safeParse({ ...pending, notAfter: resolvedAt(0) }).success).toBe(false);
  });

  test("anchors a heartbeat lease to client creation across delayed remote submission", () => {
    const local = CommandSchema.parse({
      ...gameCommandBase(20),
      targetType: "session",
      targetId: LEFT_SESSION_ID,
      gameId: null,
      expectedGameRevision: null,
      expectedGameStatus: null,
      expectedGamePhase: null,
      kind: "heartbeat",
      submittedAt: {
        state: "pending",
        localEstimateEpochMilliseconds: 0,
      },
      payload: { leaseExpiresAt: resolvedAt(90_000) },
    });
    const delayedRemote = { ...local, submittedAt: resolvedAt(10_000) };

    expect(RemoteCommandSchema.safeParse(delayedRemote).success).toBe(true);
    expect(
      RemoteCommandSchema.safeParse({
        ...delayedRemote,
        payload: { leaseExpiresAt: resolvedAt(90_001) },
      }).success,
    ).toBe(false);
  });
});

describe("Vote and receipt documents", () => {
  test("accepts exact slider endpoints and rejects fractions/out-of-range values", () => {
    const vote = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      playerSessionId: AUDIENCE_SESSION_ID,
      gameId: GAME_ID,
      votingWindowId: VOTING_WINDOW_ID,
      expectedGameRevision: 7,
      expectedPhase: "vote",
      positionMilli: 0,
      commandId: commandId(20),
      submittedAt: resolvedAt(110_000),
      updatedAt: resolvedAt(110_000),
      expiresAt: null,
      purgeAt: resolvedAt(60_000 + PURGE_DELAY_MS),
    };
    for (const positionMilli of [0, 500, 1_000]) {
      expect(VoteSchema.safeParse({ ...vote, positionMilli }).success).toBe(true);
    }
    for (const positionMilli of [-1, 500.5, 1_001, Number.NaN]) {
      expect(VoteSchema.safeParse({ ...vote, positionMilli }).success).toBe(false);
    }
    expect(VoteSchema.safeParse({ ...vote, purgeAt: resolvedAt(110_000) }).success).toBe(false);
  });

  test("requires immutable receipt identity and one-hour purge", () => {
    const receipt = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      commandId: commandId(21),
      actorSessionId: LEFT_SESSION_ID,
      targetType: "game",
      targetId: GAME_ID,
      commandKind: "create-game",
      payloadHash: PAYLOAD_HASH,
      acceptedRevision: 0,
      outcome: "accepted",
      acceptedAt: resolvedAt(1),
      expiresAt: resolvedAt(100_000),
      purgeAt: resolvedAt(100_000 + PURGE_DELAY_MS),
    };
    expect(CommandReceiptSchema.safeParse(receipt).success).toBe(true);
    expect(
      CommandReceiptSchema.safeParse({ ...receipt, purgeAt: resolvedAt(100_001) }).success,
    ).toBe(false);
  });
});

describe("IDB isolation and recovery wrappers", () => {
  const namespace = {
    namespaceKey: `${AUTH_UID}:${WORLD_ID}:${LEFT_SESSION_ID}:lobby`,
    authUid: AUTH_UID,
    worldId: WORLD_ID,
    playerSessionId: LEFT_SESSION_ID,
    gameId: null,
  };

  test("requires an Auth/session/tab active pointer and top-level indexable namespace", () => {
    expect(
      ActiveSessionPointerSchema.parse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        ...namespace,
        tabClaimIdHash: TAB_CLAIM_HASH,
        claimedAt: resolvedAt(0),
        updatedAt: resolvedAt(0),
      }).authUid.toString(),
    ).toBe(AUTH_UID);
    const command = CommandSchema.parse({
      ...gameCommandBase(22),
      kind: "join-as-performer",
      payload: {},
    });
    expect(
      OutboxEntrySchema.safeParse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        ...namespace,
        gameId: GAME_ID,
        namespaceKey: `${AUTH_UID}:${WORLD_ID}:${LEFT_SESSION_ID}:${GAME_ID}`,
        command,
        orderingEpochMilliseconds: 1,
        attemptCount: 0,
        nextAttemptAt: null,
        lastError: null,
        status: "queued",
        receipt: null,
      }).success,
    ).toBe(true);
  });

  test("rejects a namespace key that does not exactly encode every identity field", () => {
    expect(ReplicaNamespaceSchema.safeParse(namespace).success).toBe(true);
    expect(
      ReplicaNamespaceSchema.safeParse({
        ...namespace,
        namespaceKey: `${AUTH_UID}:${LEFT_SESSION_ID}:lobby`,
      }).success,
    ).toBe(false);
    expect(
      ActiveSessionPointerSchema.safeParse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        ...namespace,
        namespaceKey: `${AUTH_UID}:${WORLD_ID}:${AUDIENCE_SESSION_ID}:lobby`,
        tabClaimIdHash: TAB_CLAIM_HASH,
        claimedAt: resolvedAt(0),
        updatedAt: resolvedAt(0),
      }).success,
    ).toBe(false);
    expect(
      ActiveSessionPointerSchema.safeParse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        ...namespace,
        tabClaimIdHash: TAB_CLAIM_HASH,
        claimedAt: resolvedAt(2),
        updatedAt: resolvedAt(1),
      }).success,
    ).toBe(false);
  });

  test("validates committed replicas, tombstones, and quarantines independently", () => {
    expect(
      CommittedReplicaRecordSchema.safeParse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        ...namespace,
        recordKey: `worlds/${WORLD_ID}/games/${GAME_ID}`,
        entityId: GAME_ID,
        committedAt: resolvedAt(0),
        expiresAt: null,
        entityType: "game",
        committedRevision: 0,
        value: makePendingGame(),
      }).success,
    ).toBe(true);
    const tombstone = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      ...namespace,
      recordKey: `worlds/${WORLD_ID}/games/${GAME_ID}`,
      entityType: "game",
      entityId: GAME_ID,
      revision: 1,
      deletedAt: resolvedAt(1),
      retainUntil: resolvedAt(2),
    };
    expect(TombstoneRecordSchema.safeParse(tombstone).success).toBe(true);
    expect(
      CommittedReplicaRecordSchema.safeParse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        ...namespace,
        recordKey: `worlds/${WORLD_ID}/games/${GAME_ID}`,
        entityId: AUDIENCE_SESSION_ID,
        committedAt: resolvedAt(0),
        expiresAt: null,
        entityType: "game",
        committedRevision: 0,
        value: makePendingGame(),
      }).success,
    ).toBe(false);
    expect(
      TombstoneRecordSchema.safeParse({
        ...tombstone,
        recordKey: `worlds/${WORLD_ID}/games/${AUDIENCE_SESSION_ID}`,
      }).success,
    ).toBe(false);
    const quarantine = decodeVersionedValue(VoteSchema, {
      schemaVersion: 2,
    });
    if (quarantine.state !== "quarantined") {
      throw new Error("Expected quarantine fixture");
    }
    expect(
      QuarantineRecordSchema.safeParse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        ...namespace,
        recordKey: `${namespace.namespaceKey}:vote:bad`,
        entityType: "vote",
        entityId: "bad",
        quarantine,
        quarantinedAt: resolvedAt(1),
        retainUntil: resolvedAt(2),
      }).success,
    ).toBe(true);
  });
});
