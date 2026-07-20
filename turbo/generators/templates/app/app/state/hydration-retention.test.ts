import { describe, expect, test } from "bun:test";
import {
  CommandReceiptSchema,
  CommandSchema,
  CURRENT_SCHEMA_VERSION,
  OutboxEntrySchema,
  RecoveryRecordSchema,
  type ReplicaNamespace,
  ReplicaNamespaceSchema,
  ResolvedTimestampSchema,
  TombstoneRecordSchema,
} from "@snapmatch/schemas";

import { partitionHydrationEvidence } from "./hydration-retention";
import { replicaStoreKey, StoredReceiptSchema } from "./storage-schema";

const AUTH_UID = "anonymous-auth-uid-retention-0001";
const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const COMMAND_ID = "22222222-2222-4222-8222-222222222222";
const HASH = "0".repeat(64);
const PURGE_AT = 3_602_000;

function at(epochMilliseconds: number) {
  return ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });
}

function namespace(): ReplicaNamespace {
  return ReplicaNamespaceSchema.parse({
    namespaceKey: `${AUTH_UID}:main:${SESSION_ID}:lobby`,
    authUid: AUTH_UID,
    worldId: "main",
    playerSessionId: SESSION_ID,
    gameId: null,
  });
}

function command() {
  return CommandSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId: COMMAND_ID,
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
    notAfter: at(2_000),
    expiresAt: at(2_000),
    purgeAt: at(PURGE_AT),
    kind: "create-session",
    payload: { displayName: "Retention Player", tabClaimIdHash: "a".repeat(64) },
  });
}

function receipt() {
  return CommandReceiptSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId: COMMAND_ID,
    actorSessionId: SESSION_ID,
    targetType: "session",
    targetId: SESSION_ID,
    commandKind: "create-session",
    payloadHash: HASH,
    acceptedRevision: null,
    expiresAt: at(2_000),
    purgeAt: at(PURGE_AT),
    outcome: "accepted",
    acceptedAt: at(2_000),
  });
}

function deadLetter() {
  return OutboxEntrySchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ...namespace(),
    command: command(),
    orderingEpochMilliseconds: 1_000,
    attemptCount: 1,
    nextAttemptAt: null,
    lastError: "expired",
    status: "dead-letter",
    receipt: null,
    deadLetteredAt: at(1_100),
    retainUntil: at(2_000),
  });
}

function evidenceRows() {
  const owningNamespace = namespace();
  const playerPath = `worlds/main/players/${SESSION_ID}`;
  return {
    outbox: [{ key: [owningNamespace.namespaceKey, COMMAND_ID], value: deadLetter() }],
    receipts: [
      {
        key: [owningNamespace.namespaceKey, COMMAND_ID],
        value: StoredReceiptSchema.parse({ ...owningNamespace, receipt: receipt() }),
      },
    ],
    tombstones: [
      {
        key: replicaStoreKey(owningNamespace.namespaceKey, playerPath),
        value: TombstoneRecordSchema.parse({
          schemaVersion: CURRENT_SCHEMA_VERSION,
          ...owningNamespace,
          recordKey: playerPath,
          entityType: "player-session",
          entityId: SESSION_ID,
          revision: 2,
          deletedAt: at(1_000),
          retainUntil: at(2_000),
        }),
      },
    ],
    recovery: [
      {
        key: 1,
        value: RecoveryRecordSchema.parse({
          schemaVersion: CURRENT_SCHEMA_VERSION,
          ...owningNamespace,
          category: "expired",
          evidence: "retired",
          userAction: "rotate-session",
          createdAt: at(1_000),
          retainUntil: at(2_000),
        }),
      },
    ],
  };
}

describe("hydration evidence retention", () => {
  test("sweeps expired dead letters, receipts, tombstones, and recovery records", () => {
    const result = partitionHydrationEvidence(evidenceRows(), PURGE_AT);
    expect(result.expired.map((row) => row.store).sort()).toEqual([
      "outbox",
      "receipts",
      "recovery",
      "tombstones",
    ]);
    expect(result.retained).toEqual({ outbox: [], receipts: [], tombstones: [], recovery: [] });
  });

  test("retains every evidence row before its expiry boundary", () => {
    const result = partitionHydrationEvidence(evidenceRows(), 1_999);
    expect(result.expired).toEqual([]);
    expect(result.retained.outbox).toHaveLength(1);
    expect(result.retained.receipts).toHaveLength(1);
    expect(result.retained.tombstones).toHaveLength(1);
    expect(result.retained.recovery).toHaveLength(1);
  });

  test("expires local evidence exactly at retainUntil while keeping a future receipt", () => {
    const result = partitionHydrationEvidence(evidenceRows(), 2_000);
    expect(result.expired.map((row) => row.store).sort()).toEqual([
      "outbox",
      "recovery",
      "tombstones",
    ]);
    expect(result.retained.receipts).toHaveLength(1);
  });

  test("does not discard an unsent queued command merely because its deadline passed", () => {
    const terminal = deadLetter();
    const queued = OutboxEntrySchema.parse({
      schemaVersion: terminal.schemaVersion,
      ...namespace(),
      command: terminal.command,
      orderingEpochMilliseconds: terminal.orderingEpochMilliseconds,
      attemptCount: terminal.attemptCount,
      status: "queued",
      receipt: null,
      nextAttemptAt: null,
      lastError: null,
    });
    const rows = {
      ...evidenceRows(),
      outbox: [{ key: [namespace().namespaceKey, COMMAND_ID], value: queued }],
    };
    const result = partitionHydrationEvidence(rows, PURGE_AT);
    expect(result.expired.some((row) => row.store === "outbox")).toBe(false);
    expect(result.retained.outbox).toHaveLength(1);
  });
});
