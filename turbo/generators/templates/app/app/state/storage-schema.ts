import {
  ActiveSessionPointerSchema,
  buildReplicaNamespaceKey,
  type Command,
  type CommandReceipt,
  CommandReceiptSchema,
  CommandSchema,
  type CommittedReplicaRecord,
  CommittedReplicaRecordSchema,
  EpochMillisSchema,
  GameProgressSchema,
  GameSchema,
  type OutboxEntry,
  OutboxEntrySchema,
  ProjectionCheckpointSchema,
  RecoveryRecordSchema,
  type ReplicaNamespace,
  ReplicaNamespaceKeySchema,
  ReplicaNamespaceSchema,
  ResolvedTimestampSchema,
  SettingsSchema,
  SyncCheckpointSchema,
  TabClaimIdHashSchema,
  TombstoneRecordSchema,
} from "@snapmatch/schemas";
import * as z from "zod";

export const SESSION_CLAIM_STORAGE_KEY = "@snapmatch/{{name}}:session-claim";

export const ReplicaStoreKeySchema = z.tuple([
  ReplicaNamespaceKeySchema,
  z.string().min(1).max(768),
]);
export type ReplicaStoreKey = z.infer<typeof ReplicaStoreKeySchema>;

/** Physical IDB identity for replica and tombstone rows across concurrent lanes. */
export function replicaStoreKey(
  namespaceKey: ReplicaNamespace["namespaceKey"],
  recordKey: string,
): ReplicaStoreKey {
  return ReplicaStoreKeySchema.parse([namespaceKey, recordKey]);
}

/** Unambiguous string form used only as the key in hydrated in-memory maps. */
export function replicaStoreMapKey(
  namespaceKey: ReplicaNamespace["namespaceKey"],
  recordKey: string,
): string {
  return JSON.stringify(replicaStoreKey(namespaceKey, recordKey));
}

/** Recovers the canonical namespace fields from the right-delimited durable key. */
export function replicaNamespaceFromKey(rawNamespaceKey: unknown): ReplicaNamespace {
  const namespaceKey = ReplicaNamespaceKeySchema.parse(rawNamespaceKey);
  const segments = namespaceKey.split(":");
  const gameSegment = segments.pop();
  const playerSessionId = segments.pop();
  const worldId = segments.pop();
  const authUid = segments.join(":");
  return ReplicaNamespaceSchema.parse({
    namespaceKey,
    authUid,
    worldId,
    playerSessionId,
    gameId: gameSegment === "lobby" ? null : gameSegment,
  });
}

/**
 * Conservative compare-and-delete guard for a row observed by an earlier IDB transaction.
 * A different serialization is treated as a replacement and must never be repaired away.
 */
export function observedDurableRowMatches(current: unknown, observed: unknown): boolean {
  const visited = new WeakMap<object, WeakSet<object>>();
  const matches = (left: unknown, right: unknown): boolean => {
    if (Object.is(left, right)) return true;
    if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
      return false;
    }
    if (left instanceof Date || right instanceof Date) {
      return left instanceof Date && right instanceof Date && left.getTime() === right.getTime();
    }
    if (Array.isArray(left) || Array.isArray(right)) {
      return (
        Array.isArray(left) &&
        Array.isArray(right) &&
        left.length === right.length &&
        left.every((value, index) => matches(value, right[index]))
      );
    }
    const leftPrototype = Object.getPrototypeOf(left);
    const rightPrototype = Object.getPrototypeOf(right);
    if (
      (leftPrototype !== Object.prototype && leftPrototype !== null) ||
      (rightPrototype !== Object.prototype && rightPrototype !== null)
    ) {
      return false;
    }
    const prior = visited.get(left);
    if (prior?.has(right)) return true;
    const rightSet = prior ?? new WeakSet<object>();
    rightSet.add(right);
    visited.set(left, rightSet);
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord).sort();
    const rightKeys = Object.keys(rightRecord).sort();
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key, index) => key === rightKeys[index] && matches(leftRecord[key], rightRecord[key]),
      )
    );
  };
  return matches(current, observed);
}

export const ReplicaNamespaceOwnerSchema = z
  .object({
    authUid: ReplicaNamespaceSchema.shape.authUid,
    worldId: ReplicaNamespaceSchema.shape.worldId,
    playerSessionId: ReplicaNamespaceSchema.shape.playerSessionId,
  })
  .strict();
export type ReplicaNamespaceOwner = z.infer<typeof ReplicaNamespaceOwnerSchema>;

export const RetirementIntentReasonSchema = z.enum([
  "abandoned",
  "binding-expired",
  "principal-lost",
  "invalid-session",
]);
export const RetirementIntentSchema = z
  .object({
    schemaVersion: z.literal(1),
    ...ReplicaNamespaceSchema.shape,
    tabClaimIdHash: TabClaimIdHashSchema,
    reason: RetirementIntentReasonSchema,
    stagedAt: ResolvedTimestampSchema,
  })
  .strict()
  .superRefine((intent, context) => {
    if (intent.gameId !== null) {
      context.addIssue({
        code: "custom",
        message: "A retirement intent is anchored to the canonical lobby namespace",
        path: ["gameId"],
      });
    }
  });
export type RetirementIntent = z.infer<typeof RetirementIntentSchema>;

export const StoredRetirementMarkerSchema = z
  .object({
    schemaVersion: z.literal(1),
    state: z.literal("retirement-pending"),
    retirement: RetirementIntentSchema,
  })
  .strict();
export type StoredRetirementMarker = z.infer<typeof StoredRetirementMarkerSchema>;

const ReplicaNamespaceProjectionSchema = z
  .object(ReplicaNamespaceSchema.shape)
  .superRefine((value, context) => {
    if (!ReplicaNamespaceSchema.safeParse(value).success) {
      context.addIssue({
        code: "custom",
        message: "A durable row may expose only its canonical replica namespace",
        path: ["namespaceKey"],
      });
    }
  });
const NestedReplicaNamespaceSchema = z.object({ namespace: z.unknown() });

/** True when a direct or nested namespace belongs to an explicitly retiring identity. */
export function isOwnedByRetirementIntent(
  rawRow: unknown,
  rawIntents: readonly unknown[],
): boolean {
  const intents = z.array(RetirementIntentSchema).parse(rawIntents);
  const source = z.object({ sourceStore: z.string(), sourceKey: z.string() }).safeParse(rawRow);
  if (
    source.success &&
    source.data.sourceStore === "activeSessionPointers" &&
    intents.some((intent) => intent.tabClaimIdHash === source.data.sourceKey)
  ) {
    return true;
  }
  const nested = NestedReplicaNamespaceSchema.safeParse(rawRow);
  const rawNamespace = nested.success ? nested.data.namespace : rawRow;
  const namespace = ReplicaNamespaceProjectionSchema.safeParse(rawNamespace);
  if (!namespace.success) return false;
  return intents.some(
    (intent) =>
      intent.authUid === namespace.data.authUid &&
      intent.worldId === namespace.data.worldId &&
      intent.playerSessionId === namespace.data.playerSessionId,
  );
}

/** Collects canonical namespaces owned by one Auth/World/PlayerSession from mixed durable rows. */
export function collectOwnedReplicaNamespaces(
  rawOwner: unknown,
  rawRows: readonly unknown[],
): ReplicaNamespace[] {
  const owner = ReplicaNamespaceOwnerSchema.parse(rawOwner);
  const namespaces = new Map<string, ReplicaNamespace>();
  for (const rawRow of rawRows) {
    const nested = NestedReplicaNamespaceSchema.safeParse(rawRow);
    const rawNamespace = nested.success ? nested.data.namespace : rawRow;
    const parsed = ReplicaNamespaceProjectionSchema.safeParse(rawNamespace);
    if (
      !parsed.success ||
      parsed.data.authUid !== owner.authUid ||
      parsed.data.worldId !== owner.worldId ||
      parsed.data.playerSessionId !== owner.playerSessionId
    ) {
      continue;
    }
    namespaces.set(parsed.data.namespaceKey, parsed.data);
  }
  return z
    .array(ReplicaNamespaceSchema)
    .parse(
      [...namespaces.values()].sort((left, right) =>
        left.namespaceKey.localeCompare(right.namespaceKey),
      ),
    );
}

export const DurableStoreNameSchema = z.enum([
  "progress",
  "settings",
  "activeSessionPointers",
  "replicaRecords",
  "outbox",
  "projectionCheckpoints",
  "syncCheckpoints",
  "receipts",
  "tombstones",
  "quarantine",
  "recovery",
  "retirementIntents",
]);
export type DurableStoreName = z.infer<typeof DurableStoreNameSchema>;

export const StoredReceiptSchema = z
  .object({
    ...ReplicaNamespaceSchema.shape,
    receipt: CommandReceiptSchema,
  })
  .strict()
  .superRefine((record, context) => {
    if (record.namespaceKey !== buildReplicaNamespaceKey(record)) {
      context.addIssue({
        code: "custom",
        message: "Stored receipt namespace key must match its identity fields",
        path: ["namespaceKey"],
      });
    }
    if (
      record.playerSessionId !== record.receipt.actorSessionId ||
      record.gameId !== (record.receipt.targetType === "game" ? record.receipt.targetId : null)
    ) {
      context.addIssue({
        code: "custom",
        message: "Stored receipt identity must match its replica namespace",
        path: ["receipt"],
      });
    }
  });
export type StoredReceipt = z.infer<typeof StoredReceiptSchema>;

export const StorageQuarantineEntrySchema = z
  .object({
    kind: z.enum(["invalid-local-row", "invalid-remote-payload"]),
    sourceStore: z.string().min(1).max(80),
    sourceKey: z.string().min(1).max(1_024),
    namespace: ReplicaNamespaceSchema.nullable(),
    raw: z.unknown(),
    evidence: z.string().min(1).max(2_000),
    quarantinedAt: ResolvedTimestampSchema,
  })
  .strict();
export type StorageQuarantineEntry = z.infer<typeof StorageQuarantineEntrySchema>;

export const StorageFailureCodeSchema = z.enum([
  "closed",
  "validation",
  "namespace-mismatch",
  "missing-outbox-entry",
  "receipt-mismatch",
  "transaction",
  "unavailable",
]);
export type StorageFailureCode = z.infer<typeof StorageFailureCodeSchema>;

export const StorageFailureSchema = z
  .object({
    code: StorageFailureCodeSchema,
    operation: z.string().min(1).max(120),
    message: z.string().min(1).max(1_000),
  })
  .strict();
export type StorageFailure = z.infer<typeof StorageFailureSchema>;

export class ReplicaStorageError extends Error {
  readonly failure: StorageFailure;
  override readonly cause: unknown;

  constructor(failure: StorageFailure, cause?: unknown) {
    super(failure.message);
    this.name = "ReplicaStorageError";
    this.failure = StorageFailureSchema.parse(failure);
    this.cause = cause;
  }
}

export function storageError(
  code: StorageFailureCode,
  operation: string,
  message: string,
  cause?: unknown,
): ReplicaStorageError {
  return new ReplicaStorageError({ code, operation, message }, cause);
}

export function asStorageError(error: unknown, operation: string): ReplicaStorageError {
  if (error instanceof ReplicaStorageError) return error;
  return storageError("transaction", operation, `IndexedDB operation failed: ${operation}`, error);
}

export const ReplicaInvalidationSchema = z
  .object({
    type: z.literal("replica-committed"),
    commitId: z.uuid(),
    sourceId: z.uuid(),
    reason: z.enum([
      "local-seed-write",
      "optimistic-command",
      "remote-snapshot",
      "receipt-reconciliation",
      "session-pointer",
      "recovery",
    ]),
    namespaceKey: z.string().min(1).max(512).nullable(),
    stores: z.array(DurableStoreNameSchema).min(1),
    keys: z.array(z.string().min(1).max(1_024)).max(256),
    committedAtEpochMilliseconds: EpochMillisSchema,
  })
  .strict();
export type ReplicaInvalidation = z.infer<typeof ReplicaInvalidationSchema>;

export const DurableNamespaceStateSchema = z
  .object({
    namespaceKey: z.string().min(1).max(512),
    replicaRecords: z.array(CommittedReplicaRecordSchema),
    outbox: z.array(OutboxEntrySchema),
    projectionCheckpoint: ProjectionCheckpointSchema.nullable(),
    syncCheckpoint: SyncCheckpointSchema.nullable(),
    receipts: z.array(StoredReceiptSchema),
    tombstones: z.array(TombstoneRecordSchema),
    quarantine: z.array(StorageQuarantineEntrySchema),
    recovery: z.array(RecoveryRecordSchema),
  })
  .strict()
  .superRefine((state, context) => {
    const namespaced = [
      ...state.replicaRecords,
      ...state.outbox,
      ...(state.projectionCheckpoint === null ? [] : [state.projectionCheckpoint]),
      ...(state.syncCheckpoint === null ? [] : [state.syncCheckpoint]),
      ...state.receipts,
      ...state.tombstones,
      ...state.recovery,
    ];
    if (namespaced.some((record) => record.namespaceKey !== state.namespaceKey)) {
      context.addIssue({
        code: "custom",
        message: "Durable state cannot contain a row from another namespace",
        path: ["namespaceKey"],
      });
    }
    const baseline = namespaced[0];
    if (
      baseline !== undefined &&
      namespaced.some((record) => !isSameNamespace(namespaceOf(baseline), namespaceOf(record)))
    ) {
      context.addIssue({
        code: "custom",
        message: "Durable state cannot mix Auth, session, world, or game identities",
        path: ["namespaceKey"],
      });
    }
    if (
      state.quarantine.some(
        (record) =>
          record.namespace !== null && record.namespace.namespaceKey !== state.namespaceKey,
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "Quarantine evidence cannot cross a namespace",
        path: ["quarantine"],
      });
    }
  });
export type DurableNamespaceState = z.infer<typeof DurableNamespaceStateSchema>;

export const InvalidatedStateSchema = z
  .object({
    message: ReplicaInvalidationSchema,
    namespaceState: DurableNamespaceStateSchema.nullable(),
    activeSessionPointers: z.array(ActiveSessionPointerSchema),
    progress: z.array(GameProgressSchema),
    settings: z.array(SettingsSchema),
  })
  .strict();
export type InvalidatedState = z.infer<typeof InvalidatedStateSchema>;

export const SendableOutboxContextSchema = z
  .object({
    namespace: ReplicaNamespaceSchema,
    currentGame: GameSchema.nullable(),
    nowEpochMilliseconds: EpochMillisSchema,
  })
  .strict();
export type SendableOutboxContext = z.infer<typeof SendableOutboxContextSchema>;

export const OutboxSendabilitySchema = z.discriminatedUnion("sendable", [
  z.object({ sendable: z.literal(true) }).strict(),
  z
    .object({
      sendable: z.literal(false),
      reason: z.enum([
        "not-queued",
        "namespace-mismatch",
        "retry-not-due",
        "command-expired",
        "missing-game",
        "wrong-game",
        "stale-revision",
        "wrong-status",
        "wrong-phase",
        "game-expired",
      ]),
    })
    .strict(),
]);
export type OutboxSendability = z.infer<typeof OutboxSendabilitySchema>;

function timestampValue(
  timestamp:
    | { state: "resolved"; epochMilliseconds: number }
    | { state: "pending"; localEstimateEpochMilliseconds: number },
): number {
  return timestamp.state === "resolved"
    ? timestamp.epochMilliseconds
    : timestamp.localEstimateEpochMilliseconds;
}

export function isSameNamespace(leftRaw: ReplicaNamespace, rightRaw: ReplicaNamespace): boolean {
  const left = ReplicaNamespaceSchema.parse(leftRaw);
  const right = ReplicaNamespaceSchema.parse(rightRaw);
  return (
    left.namespaceKey === right.namespaceKey &&
    left.authUid === right.authUid &&
    left.worldId === right.worldId &&
    left.playerSessionId === right.playerSessionId &&
    left.gameId === right.gameId
  );
}

export function namespaceOf(value: {
  namespaceKey: string;
  authUid: string;
  worldId: string;
  playerSessionId: string;
  gameId: string | null;
}): ReplicaNamespace {
  return ReplicaNamespaceSchema.parse({
    namespaceKey: value.namespaceKey,
    authUid: value.authUid,
    worldId: value.worldId,
    playerSessionId: value.playerSessionId,
    gameId: value.gameId,
  });
}

const GAME_ESTABLISHMENT_COMMAND_KINDS = new Set<OutboxEntry["command"]["kind"]>([
  "create-game",
  "join-as-performer",
  "join-as-audience",
]);

function isPendingGameEstablishment(entry: OutboxEntry): boolean {
  return (
    (entry.status === "queued" || entry.status === "sending") &&
    GAME_ESTABLISHMENT_COMMAND_KINDS.has(entry.command.kind)
  );
}

function ownsSamePlayerSession(left: OutboxEntry, right: OutboxEntry): boolean {
  return (
    left.authUid === right.authUid &&
    left.worldId === right.worldId &&
    left.playerSessionId === right.playerSessionId
  );
}

function isAudienceOfferPair(candidate: OutboxEntry, existing: OutboxEntry): boolean {
  return (
    candidate.command.kind === "join-as-audience" &&
    existing.command.kind === "join-as-performer" &&
    candidate.gameId === existing.gameId &&
    candidate.command.payload.audienceOfferCommandId === existing.command.commandId
  );
}

/**
 * A PlayerSession may establish only one prospective Game at a time. The one
 * exception is the same-Game performer offer referenced by its audience
 * consent follow-up.
 */
export function conflictsWithPendingGameEstablishment(
  rawCandidate: OutboxEntry,
  rawExistingEntries: readonly unknown[],
): boolean {
  const candidate = OutboxEntrySchema.parse(rawCandidate);
  if (!isPendingGameEstablishment(candidate)) return false;
  for (const rawExisting of rawExistingEntries) {
    const existing = OutboxEntrySchema.parse(rawExisting);
    if (
      existing.command.commandId === candidate.command.commandId ||
      !isPendingGameEstablishment(existing) ||
      !ownsSamePlayerSession(candidate, existing) ||
      isAudienceOfferPair(candidate, existing)
    ) {
      continue;
    }
    return true;
  }
  return false;
}

export function classifyOutboxSendability(
  rawEntry: OutboxEntry,
  rawContext: SendableOutboxContext,
): OutboxSendability {
  const entry = OutboxEntrySchema.parse(rawEntry);
  const context = SendableOutboxContextSchema.parse(rawContext);
  if (entry.status !== "queued") return { sendable: false, reason: "not-queued" };
  if (!isSameNamespace(namespaceOf(entry), context.namespace)) {
    return { sendable: false, reason: "namespace-mismatch" };
  }
  if (
    entry.nextAttemptAt !== null &&
    timestampValue(entry.nextAttemptAt) > context.nowEpochMilliseconds
  ) {
    return { sendable: false, reason: "retry-not-due" };
  }
  if (entry.command.notAfter.epochMilliseconds <= context.nowEpochMilliseconds) {
    return { sendable: false, reason: "command-expired" };
  }

  const { command } = entry;
  if (command.expectedGameRevision === null) return { sendable: true };
  const game = context.currentGame;
  if (game === null) return { sendable: false, reason: "missing-game" };
  if (command.gameId !== game.id || context.namespace.gameId !== game.id) {
    return { sendable: false, reason: "wrong-game" };
  }
  if (game.expiresAt !== null && game.expiresAt.epochMilliseconds <= context.nowEpochMilliseconds) {
    return { sendable: false, reason: "game-expired" };
  }
  if (command.expectedGameRevision !== game.revision) {
    return { sendable: false, reason: "stale-revision" };
  }
  if (command.expectedGameStatus !== game.status) {
    return { sendable: false, reason: "wrong-status" };
  }
  if (command.expectedGamePhase !== game.phase) {
    return { sendable: false, reason: "wrong-phase" };
  }
  return { sendable: true };
}

export function selectSendableOutbox(
  rawEntries: readonly unknown[],
  rawContext: SendableOutboxContext,
): OutboxEntry[] {
  const context = SendableOutboxContextSchema.parse(rawContext);
  return rawEntries
    .map((entry) => OutboxEntrySchema.parse(entry))
    .filter((entry) => classifyOutboxSendability(entry, context).sendable)
    .sort(
      (left, right) =>
        left.orderingEpochMilliseconds - right.orderingEpochMilliseconds ||
        left.command.commandId.localeCompare(right.command.commandId),
    );
}

export function receiptExactlyMatchesOutbox(
  rawEntry: OutboxEntry,
  rawReceipt: CommandReceipt,
): boolean {
  const entry = OutboxEntrySchema.parse(rawEntry);
  const receipt = CommandReceiptSchema.parse(rawReceipt);
  return (
    receipt.commandId === entry.command.commandId &&
    receipt.actorSessionId === entry.command.actorSessionId &&
    receipt.targetType === entry.command.targetType &&
    receipt.targetId === entry.command.targetId &&
    receipt.commandKind === entry.command.kind &&
    receipt.payloadHash === entry.command.payloadHash
  );
}

export function commandsExactlyMatch(leftRaw: Command, rightRaw: Command): boolean {
  const left = CommandSchema.parse(leftRaw);
  const right = CommandSchema.parse(rightRaw);
  return JSON.stringify(left) === JSON.stringify(right);
}

export function reconcileOutboxReceipt(
  rawEntry: OutboxEntry,
  rawReceipt: CommandReceipt,
): OutboxEntry {
  const entry = OutboxEntrySchema.parse(rawEntry);
  const receipt = CommandReceiptSchema.parse(rawReceipt);
  if (!receiptExactlyMatchesOutbox(entry, receipt)) {
    throw storageError(
      "receipt-mismatch",
      "reconcileOutboxReceipt",
      "Receipt does not match the exact immutable outbox command",
    );
  }
  return OutboxEntrySchema.parse({
    ...entry,
    status: receipt.outcome === "accepted" ? "acknowledged" : "rejected",
    receipt,
  });
}

export function shouldApplyReplicaRecord(
  existingRaw: CommittedReplicaRecord | null,
  incomingRaw: CommittedReplicaRecord,
): boolean {
  const incoming = CommittedReplicaRecordSchema.parse(incomingRaw);
  if (existingRaw === null) return true;
  const existing = CommittedReplicaRecordSchema.parse(existingRaw);
  if (
    existing.recordKey !== incoming.recordKey ||
    !isSameNamespace(namespaceOf(existing), namespaceOf(incoming))
  ) {
    throw storageError(
      "namespace-mismatch",
      "shouldApplyReplicaRecord",
      "Replica comparison crossed a record or namespace boundary",
    );
  }
  if (existing.committedRevision !== null && incoming.committedRevision !== null) {
    return incoming.committedRevision >= existing.committedRevision;
  }
  return incoming.committedAt.epochMilliseconds >= existing.committedAt.epochMilliseconds;
}
