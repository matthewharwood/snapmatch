import {
  type ActiveSessionPointer,
  ActiveSessionPointerSchema,
  type CommandReceipt,
  CommandReceiptSchema,
  CommittedReplicaRecordSchema,
  type GameProgress,
  GameProgressSchema,
  IdbSafeTimestampSchema,
  type OutboxEntry,
  OutboxEntrySchema,
  ProjectionCheckpointSchema,
  RecoveryRecordSchema,
  RemoteSnapshotEventSchema,
  type ReplicaNamespace,
  ReplicaNamespaceSchema,
  ResolvedTimestampSchema,
  type Settings,
  SettingsSchema,
  SyncCheckpointSchema,
  TombstoneRecordSchema,
} from "@snapmatch/schemas";
import { type IDBPTransaction, unwrap } from "idb";
import * as z from "zod";

import { type AppDB, getDB } from "./db";
import {
  asStorageError,
  classifyOutboxSendability,
  collectOwnedReplicaNamespaces,
  commandsExactlyMatch,
  conflictsWithPendingGameEstablishment,
  type DurableNamespaceState,
  DurableNamespaceStateSchema,
  type InvalidatedState,
  InvalidatedStateSchema,
  isSameNamespace,
  namespaceOf,
  observedDurableRowMatches,
  type ReplicaInvalidation,
  ReplicaInvalidationSchema,
  type ReplicaNamespaceOwner,
  ReplicaNamespaceOwnerSchema,
  type RetirementIntent,
  RetirementIntentSchema,
  receiptExactlyMatchesOutbox,
  reconcileOutboxReceipt,
  replicaNamespaceFromKey,
  replicaStoreKey,
  type SendableOutboxContext,
  SendableOutboxContextSchema,
  type StorageQuarantineEntry,
  StorageQuarantineEntrySchema,
  StoredReceiptSchema,
  selectSendableOutbox,
  shouldApplyReplicaRecord,
  storageError,
} from "./storage-schema";

const DEBOUNCE_MS = 150;
export const REPLICA_INVALIDATION_CHANNEL_NAME = "@snapmatch/{{name}}:idb";
const FALLBACK_SOURCE_ID = "00000000-0000-4000-8000-000000000000";
const sourceId =
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : FALLBACK_SOURCE_ID;
const channel =
  typeof window !== "undefined" && "BroadcastChannel" in window
    ? new BroadcastChannel(REPLICA_INVALIDATION_CHANNEL_NAME)
    : null;
const pending = new Map<string, ReturnType<typeof setTimeout>>();

const NAMESPACE_STORES = [
  "activeSessionPointers",
  "replicaRecords",
  "outbox",
  "projectionCheckpoints",
  "syncCheckpoints",
  "receipts",
  "tombstones",
  "quarantine",
  "recovery",
] as const;

async function deleteNamespaceRows(
  transaction: IDBPTransaction<AppDB, typeof NAMESPACE_STORES, "readwrite">,
  namespaceKey: string,
): Promise<void> {
  const activeKeys = await transaction
    .objectStore("activeSessionPointers")
    .index("by-namespace")
    .getAllKeys(namespaceKey);
  const replicaKeys = await transaction
    .objectStore("replicaRecords")
    .index("by-namespace")
    .getAllKeys(namespaceKey);
  const outboxKeys = await transaction
    .objectStore("outbox")
    .index("by-namespace")
    .getAllKeys(namespaceKey);
  const receiptKeys = await transaction
    .objectStore("receipts")
    .index("by-namespace")
    .getAllKeys(namespaceKey);
  const tombstoneKeys = await transaction
    .objectStore("tombstones")
    .index("by-namespace")
    .getAllKeys(namespaceKey);
  const quarantineKeys = await transaction
    .objectStore("quarantine")
    .index("by-namespace")
    .getAllKeys(namespaceKey);
  const recoveryKeys = await transaction
    .objectStore("recovery")
    .index("by-namespace")
    .getAllKeys(namespaceKey);
  for (const key of activeKeys) await transaction.objectStore("activeSessionPointers").delete(key);
  for (const key of replicaKeys) await transaction.objectStore("replicaRecords").delete(key);
  for (const key of outboxKeys) await transaction.objectStore("outbox").delete(key);
  for (const key of receiptKeys) await transaction.objectStore("receipts").delete(key);
  for (const key of tombstoneKeys) await transaction.objectStore("tombstones").delete(key);
  for (const key of quarantineKeys) await transaction.objectStore("quarantine").delete(key);
  for (const key of recoveryKeys) await transaction.objectStore("recovery").delete(key);
  await Promise.all([
    transaction.objectStore("projectionCheckpoints").delete(namespaceKey),
    transaction.objectStore("syncCheckpoints").delete(namespaceKey),
  ]);
}

function nowUuid(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : FALLBACK_SOURCE_ID;
}

function publishInvalidation(
  input: Omit<
    ReplicaInvalidation,
    "type" | "commitId" | "sourceId" | "committedAtEpochMilliseconds"
  >,
): void {
  const message = ReplicaInvalidationSchema.parse({
    ...input,
    type: "replica-committed",
    commitId: nowUuid(),
    sourceId,
    committedAtEpochMilliseconds: Date.now(),
  });
  channel?.postMessage(message);
}

function schedule(key: string, operation: string, run: () => Promise<void>): void {
  const existing = pending.get(key);
  if (existing) clearTimeout(existing);
  pending.set(
    key,
    setTimeout(() => {
      pending.delete(key);
      void run().catch((error) => {
        console.error(asStorageError(error, operation));
      });
    }, DEBOUNCE_MS),
  );
}

export function persistProgress(rawValue: GameProgress): void {
  const value = GameProgressSchema.parse(rawValue);
  schedule(`progress:${value.id}`, "persist progress", async () => {
    const db = await getDB();
    await db.put("progress", value);
    publishInvalidation({
      reason: "local-seed-write",
      namespaceKey: null,
      stores: ["progress"],
      keys: [value.id],
    });
  });
}

export function persistSettings(rawValue: Settings): void {
  const value = SettingsSchema.parse(rawValue);
  schedule(`settings:${value.id}`, "persist settings", async () => {
    const db = await getDB();
    await db.put("settings", value);
    publishInvalidation({
      reason: "local-seed-write",
      namespaceKey: null,
      stores: ["settings"],
      keys: [value.id],
    });
  });
}

export const PersistOptimisticCommandInputSchema = z
  .object({
    entry: OutboxEntrySchema,
    checkpoint: ProjectionCheckpointSchema,
  })
  .strict()
  .superRefine((input, context) => {
    if (
      input.entry.status !== "queued" ||
      !isSameNamespace(namespaceOf(input.entry), namespaceOf(input.checkpoint)) ||
      !input.checkpoint.pendingCommandIds.includes(input.entry.command.commandId)
    ) {
      context.addIssue({
        code: "custom",
        message: "Optimistic checkpoint must include the queued command in the same namespace",
        path: ["checkpoint"],
      });
    }
  });
export type PersistOptimisticCommandInput = z.infer<typeof PersistOptimisticCommandInputSchema>;

/**
 * Durably records the command and optimistic projection checkpoint together.
 * Transport is intentionally absent: callers send only after this transaction closes.
 */
export async function persistOptimisticCommand(rawInput: unknown): Promise<void> {
  const input = PersistOptimisticCommandInputSchema.parse(rawInput);
  const db = await getDB();
  const transaction = db.transaction(["outbox", "projectionCheckpoints"], "readwrite");
  try {
    const key: [string, string] = [input.entry.namespaceKey, input.entry.command.commandId];
    const rawExisting = await transaction.objectStore("outbox").get(key);
    if (rawExisting !== undefined) {
      const existing = OutboxEntrySchema.parse(rawExisting);
      if (
        existing.status !== "queued" ||
        !isSameNamespace(namespaceOf(existing), namespaceOf(input.entry)) ||
        !commandsExactlyMatch(existing.command, input.entry.command)
      ) {
        await transaction.done;
        throw storageError(
          "validation",
          "persist optimistic command",
          "A command ID cannot overwrite a different or already-delivering outbox entry",
        );
      }
    }
    const existingEntries = await transaction.objectStore("outbox").getAll();
    if (conflictsWithPendingGameEstablishment(input.entry, existingEntries)) {
      await transaction.done;
      throw storageError(
        "validation",
        "persist optimistic command",
        "Another Game join or creation is already being settled for this player session",
      );
    }
    await Promise.all([
      transaction.objectStore("outbox").put(input.entry, key),
      transaction.objectStore("projectionCheckpoints").put(input.checkpoint),
      transaction.done,
    ]);
  } catch (error) {
    throw asStorageError(error, "persist optimistic command");
  }
  publishInvalidation({
    reason: "optimistic-command",
    namespaceKey: input.entry.namespaceKey,
    stores: ["outbox", "projectionCheckpoints"],
    keys: [input.entry.command.commandId, input.checkpoint.namespaceKey],
  });
}

export async function setActiveSessionPointer(rawPointer: unknown): Promise<void> {
  const pointer = ActiveSessionPointerSchema.parse(rawPointer);
  const db = await getDB();
  const transaction = db.transaction(NAMESPACE_STORES, "readwrite");
  let switchedFrom: string | null = null;
  let purgedPriorIdentity = false;
  try {
    const rawExisting = await transaction
      .objectStore("activeSessionPointers")
      .get(pointer.tabClaimIdHash);
    if (rawExisting !== undefined) {
      const existing = ActiveSessionPointerSchema.safeParse(rawExisting);
      if (!existing.success) {
        await transaction.objectStore("quarantine").add(
          StorageQuarantineEntrySchema.parse({
            kind: "invalid-local-row",
            sourceStore: "activeSessionPointers",
            sourceKey: pointer.tabClaimIdHash,
            namespace: null,
            raw: rawExisting,
            evidence: z.prettifyError(existing.error),
            quarantinedAt: pointer.updatedAt,
          }),
        );
      } else if (!isSameNamespace(namespaceOf(existing.data), namespaceOf(pointer))) {
        switchedFrom = existing.data.namespaceKey;
        if (
          existing.data.authUid !== pointer.authUid ||
          existing.data.worldId !== pointer.worldId ||
          existing.data.playerSessionId !== pointer.playerSessionId
        ) {
          purgedPriorIdentity = true;
          await deleteNamespaceRows(transaction, existing.data.namespaceKey);
        }
      }
    }
    await transaction.objectStore("activeSessionPointers").put(pointer, pointer.tabClaimIdHash);
    await transaction.done;
  } catch (error) {
    throw asStorageError(error, "set active session pointer");
  }
  if (switchedFrom !== null) {
    publishInvalidation({
      reason: purgedPriorIdentity ? "recovery" : "session-pointer",
      namespaceKey: switchedFrom,
      stores: purgedPriorIdentity ? [...NAMESPACE_STORES] : ["activeSessionPointers"],
      keys: [],
    });
  }
  publishInvalidation({
    reason: "session-pointer",
    namespaceKey: pointer.namespaceKey,
    stores: ["activeSessionPointers"],
    keys: [pointer.tabClaimIdHash],
  });
}

export const ApplyAuthoritativeStateInputSchema = z
  .object({
    namespace: ReplicaNamespaceSchema,
    events: z.array(z.unknown()).max(256),
    receipt: z.unknown().nullable(),
    projectionCheckpoint: ProjectionCheckpointSchema.nullable(),
    syncCheckpoint: SyncCheckpointSchema,
    observedAt: z.object({ state: z.literal("resolved"), epochMilliseconds: z.int().min(0) }),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      !isSameNamespace(input.namespace, namespaceOf(input.syncCheckpoint)) ||
      (input.projectionCheckpoint !== null &&
        !isSameNamespace(input.namespace, namespaceOf(input.projectionCheckpoint)))
    ) {
      context.addIssue({
        code: "custom",
        message: "Authoritative checkpoints must stay inside the requested namespace",
        path: ["syncCheckpoint"],
      });
    }
    const receipt = CommandReceiptSchema.safeParse(input.receipt);
    if (
      receipt.success &&
      input.projectionCheckpoint?.pendingCommandIds.includes(receipt.data.commandId)
    ) {
      context.addIssue({
        code: "custom",
        message: "A reconciled receipt must be removed from the pending projection",
        path: ["projectionCheckpoint", "pendingCommandIds"],
      });
    }
  });
export type ApplyAuthoritativeStateInput = z.infer<typeof ApplyAuthoritativeStateInputSchema>;

export const AuthoritativeApplyResultSchema = z
  .object({
    appliedRecordKeys: z.array(z.string()),
    tombstonedRecordKeys: z.array(z.string()),
    receiptState: z.enum(["none", "reconciled", "quarantined"]),
    quarantinedCount: z.int().min(0),
  })
  .strict();
export type AuthoritativeApplyResult = z.infer<typeof AuthoritativeApplyResultSchema>;

function remoteQuarantine(
  namespace: ReplicaNamespace,
  raw: unknown,
  sourceStore: string,
  sourceKey: string,
  evidence: string,
  observedAt: { state: "resolved"; epochMilliseconds: number },
): StorageQuarantineEntry {
  return StorageQuarantineEntrySchema.parse({
    kind: "invalid-remote-payload",
    sourceStore,
    sourceKey,
    namespace,
    raw,
    evidence,
    quarantinedAt: observedAt,
  });
}

const AUTHORITATIVE_STORES = [
  "replicaRecords",
  "tombstones",
  "outbox",
  "projectionCheckpoints",
  "syncCheckpoints",
  "receipts",
  "quarantine",
] as const;

type AuthoritativeTransaction = IDBPTransaction<AppDB, typeof AUTHORITATIVE_STORES, "readwrite">;

async function applyAuthoritativeEvent(
  transaction: AuthoritativeTransaction,
  input: ApplyAuthoritativeStateInput,
  event: z.infer<typeof RemoteSnapshotEventSchema>,
  quarantines: StorageQuarantineEntry[],
): Promise<{ appliedRecordKey: string | null; tombstonedRecordKey: string | null }> {
  const replicas = transaction.objectStore("replicaRecords");
  const tombstones = transaction.objectStore("tombstones");
  if (event.kind === "upsert") {
    const storeKey = replicaStoreKey(input.namespace.namespaceKey, event.record.recordKey);
    const rawExisting = await replicas.get(storeKey);
    const parsedExisting =
      rawExisting === undefined ? null : CommittedReplicaRecordSchema.safeParse(rawExisting);
    if (parsedExisting !== null && !parsedExisting.success) {
      quarantines.push(
        remoteQuarantine(
          input.namespace,
          rawExisting,
          "replicaRecords",
          event.record.recordKey,
          z.prettifyError(parsedExisting.error),
          input.observedAt,
        ),
      );
      await replicas.delete(storeKey);
    }
    const existing = parsedExisting?.success ? parsedExisting.data : null;
    const rawTombstone = await tombstones.get(storeKey);
    const parsedTombstone =
      rawTombstone === undefined ? null : TombstoneRecordSchema.safeParse(rawTombstone);
    if (parsedTombstone !== null && !parsedTombstone.success) {
      quarantines.push(
        remoteQuarantine(
          input.namespace,
          rawTombstone,
          "tombstones",
          event.record.recordKey,
          z.prettifyError(parsedTombstone.error),
          input.observedAt,
        ),
      );
      await tombstones.delete(storeKey);
    }
    const blockedByNewerTombstone =
      parsedTombstone?.success &&
      event.record.committedRevision !== null &&
      parsedTombstone.data.revision > event.record.committedRevision;
    if (blockedByNewerTombstone || !shouldApplyReplicaRecord(existing, event.record)) {
      return { appliedRecordKey: null, tombstonedRecordKey: null };
    }
    await replicas.put(event.record);
    if (parsedTombstone?.success) await tombstones.delete(storeKey);
    return { appliedRecordKey: event.record.recordKey, tombstonedRecordKey: null };
  }

  const storeKey = replicaStoreKey(input.namespace.namespaceKey, event.tombstone.recordKey);
  const rawExisting = await replicas.get(storeKey);
  const parsedExisting =
    rawExisting === undefined ? null : CommittedReplicaRecordSchema.safeParse(rawExisting);
  if (parsedExisting !== null && !parsedExisting.success) {
    quarantines.push(
      remoteQuarantine(
        input.namespace,
        rawExisting,
        "replicaRecords",
        event.tombstone.recordKey,
        z.prettifyError(parsedExisting.error),
        input.observedAt,
      ),
    );
    await replicas.delete(storeKey);
  }
  const existingRevision = parsedExisting?.success ? parsedExisting.data.committedRevision : null;
  if (existingRevision !== null && existingRevision > event.tombstone.revision) {
    return { appliedRecordKey: null, tombstonedRecordKey: null };
  }
  await replicas.delete(storeKey);
  await tombstones.put(event.tombstone);
  return { appliedRecordKey: null, tombstonedRecordKey: event.tombstone.recordKey };
}

async function reconcileAuthoritativeReceipt(
  transaction: AuthoritativeTransaction,
  input: ApplyAuthoritativeStateInput,
  receipt: CommandReceipt | null,
  invalidReceiptWasProvided: boolean,
  quarantines: StorageQuarantineEntry[],
): Promise<AuthoritativeApplyResult["receiptState"]> {
  if (receipt === null) return invalidReceiptWasProvided ? "quarantined" : "none";
  const outboxKey: [string, string] = [input.namespace.namespaceKey, receipt.commandId];
  const rawEntry = await transaction.objectStore("outbox").get(outboxKey);
  const parsedEntry = OutboxEntrySchema.safeParse(rawEntry);
  if (
    !parsedEntry.success ||
    !isSameNamespace(input.namespace, namespaceOf(parsedEntry.data)) ||
    !receiptExactlyMatchesOutbox(parsedEntry.data, receipt)
  ) {
    quarantines.push(
      remoteQuarantine(
        input.namespace,
        input.receipt,
        "remote-receipt",
        receipt.commandId,
        parsedEntry.success
          ? "Receipt did not exactly match its immutable command"
          : "Receipt has no valid matching outbox entry",
        input.observedAt,
      ),
    );
    return "quarantined";
  }
  const reconciled = reconcileOutboxReceipt(parsedEntry.data, receipt);
  const storedReceipt = StoredReceiptSchema.parse({ ...input.namespace, receipt });
  await Promise.all([
    transaction.objectStore("outbox").put(reconciled, outboxKey),
    transaction.objectStore("receipts").put(storedReceipt, outboxKey),
  ]);
  return "reconciled";
}

/**
 * Applies a validated authoritative batch, its exact receipt, and both
 * checkpoints in one IDB transaction. Invalid remote payloads are quarantined
 * and never enter replica/Jotai state.
 */
export async function applyAuthoritativeState(
  rawInput: unknown,
): Promise<AuthoritativeApplyResult> {
  const input = ApplyAuthoritativeStateInputSchema.parse(rawInput);
  const validEvents: z.infer<typeof RemoteSnapshotEventSchema>[] = [];
  const quarantines: StorageQuarantineEntry[] = [];
  for (const [index, rawEvent] of input.events.entries()) {
    const parsed = RemoteSnapshotEventSchema.safeParse(rawEvent);
    if (!parsed.success) {
      quarantines.push(
        remoteQuarantine(
          input.namespace,
          rawEvent,
          "remote-snapshot",
          `event-${index}`,
          z.prettifyError(parsed.error),
          input.observedAt,
        ),
      );
      continue;
    }
    const eventNamespace = namespaceOf(
      parsed.data.kind === "upsert" ? parsed.data.record : parsed.data.tombstone,
    );
    if (!isSameNamespace(input.namespace, eventNamespace)) {
      quarantines.push(
        remoteQuarantine(
          input.namespace,
          rawEvent,
          "remote-snapshot",
          `event-${index}`,
          "Remote event crossed the active Auth/session/game namespace",
          input.observedAt,
        ),
      );
      continue;
    }
    validEvents.push(parsed.data);
  }

  const receiptResult =
    input.receipt === null ? null : CommandReceiptSchema.safeParse(input.receipt);
  const receipt = receiptResult?.success ? receiptResult.data : null;
  const invalidReceiptWasProvided = receiptResult !== null && !receiptResult.success;
  if (receiptResult !== null && !receiptResult.success) {
    quarantines.push(
      remoteQuarantine(
        input.namespace,
        input.receipt,
        "remote-receipt",
        "invalid-receipt",
        z.prettifyError(receiptResult.error),
        input.observedAt,
      ),
    );
  }

  const db = await getDB();
  const transaction = db.transaction(AUTHORITATIVE_STORES, "readwrite");
  const appliedRecordKeys: string[] = [];
  const tombstonedRecordKeys: string[] = [];
  let receiptState: AuthoritativeApplyResult["receiptState"];
  try {
    for (const event of validEvents) {
      const applied = await applyAuthoritativeEvent(transaction, input, event, quarantines);
      if (applied.appliedRecordKey !== null) appliedRecordKeys.push(applied.appliedRecordKey);
      if (applied.tombstonedRecordKey !== null)
        tombstonedRecordKeys.push(applied.tombstonedRecordKey);
    }
    receiptState = await reconcileAuthoritativeReceipt(
      transaction,
      input,
      receipt,
      invalidReceiptWasProvided,
      quarantines,
    );

    if (input.projectionCheckpoint !== null && receiptState !== "quarantined") {
      await transaction.objectStore("projectionCheckpoints").put(input.projectionCheckpoint);
    }
    await transaction.objectStore("syncCheckpoints").put(input.syncCheckpoint);
    for (const quarantine of quarantines) {
      await transaction.objectStore("quarantine").add(quarantine);
    }
    await transaction.done;
  } catch (error) {
    throw asStorageError(error, "apply authoritative state");
  }

  const result = AuthoritativeApplyResultSchema.parse({
    appliedRecordKeys,
    tombstonedRecordKeys,
    receiptState,
    quarantinedCount: quarantines.length,
  });
  publishInvalidation({
    reason: "remote-snapshot",
    namespaceKey: input.namespace.namespaceKey,
    stores: [
      "replicaRecords",
      "tombstones",
      "outbox",
      "projectionCheckpoints",
      "syncCheckpoints",
      "receipts",
      "quarantine",
    ],
    keys: [
      ...appliedRecordKeys,
      ...tombstonedRecordKeys,
      ...(receiptResult?.success ? [receiptResult.data.commandId] : []),
    ],
  });
  return result;
}

export const QuarantineRemotePayloadInputSchema = z
  .object({
    namespace: ReplicaNamespaceSchema,
    sourceStore: z.string().min(1).max(80),
    sourceKey: z.string().min(1).max(1_024),
    raw: z.unknown(),
    evidence: z.string().min(1).max(2_000),
    observedAt: ResolvedTimestampSchema,
  })
  .strict();
export type QuarantineRemotePayloadInput = z.infer<typeof QuarantineRemotePayloadInputSchema>;

export async function quarantineRemotePayload(rawInput: unknown): Promise<void> {
  const input = QuarantineRemotePayloadInputSchema.parse(rawInput);
  const namespace = input.namespace;
  const quarantine = remoteQuarantine(
    namespace,
    input.raw,
    input.sourceStore,
    input.sourceKey,
    input.evidence,
    input.observedAt,
  );
  const db = await getDB();
  try {
    await db.add("quarantine", quarantine);
  } catch (error) {
    throw asStorageError(error, "quarantine remote payload");
  }
  publishInvalidation({
    reason: "recovery",
    namespaceKey: namespace.namespaceKey,
    stores: ["quarantine"],
    keys: [quarantine.sourceKey],
  });
}

export async function recordRecovery(rawRecord: unknown): Promise<void> {
  const record = RecoveryRecordSchema.parse(rawRecord);
  const db = await getDB();
  let key: number;
  try {
    key = await db.add("recovery", record);
  } catch (error) {
    throw asStorageError(error, "record recovery");
  }
  publishInvalidation({
    reason: "recovery",
    namespaceKey: record.namespaceKey,
    stores: ["recovery"],
    keys: [String(key)],
  });
}

export async function listSendableOutbox(
  rawContext: SendableOutboxContext,
): Promise<OutboxEntry[]> {
  const context = SendableOutboxContextSchema.parse(rawContext);
  const db = await getDB();
  const transaction = db.transaction("outbox", "readonly");
  const index = transaction.store.index("by-namespace-status");
  const rows = await index.getAll(IDBKeyRange.only([context.namespace.namespaceKey, "queued"]));
  await transaction.done;
  try {
    return selectSendableOutbox(rows, context);
  } catch (error) {
    throw storageError(
      "validation",
      "list sendable outbox",
      "An outbox row failed validation; hydration must quarantine it before delivery",
      error,
    );
  }
}

export async function claimOutboxEntry(
  rawContext: SendableOutboxContext,
  rawCommandId: unknown,
): Promise<OutboxEntry | null> {
  const context = SendableOutboxContextSchema.parse(rawContext);
  const commandId = z.uuid().parse(rawCommandId);
  const db = await getDB();
  const transaction = db.transaction("outbox", "readwrite");
  try {
    const key: [string, string] = [context.namespace.namespaceKey, commandId];
    const rawEntry = await transaction.store.get(key);
    const parsed = OutboxEntrySchema.safeParse(rawEntry);
    if (!parsed.success) {
      await transaction.done;
      return null;
    }
    if (!classifyOutboxSendability(parsed.data, context).sendable) {
      await transaction.done;
      return null;
    }
    const sending = OutboxEntrySchema.parse({
      ...parsed.data,
      status: "sending",
      attemptCount: parsed.data.attemptCount + 1,
      nextAttemptAt: null,
      lastError: null,
      receipt: null,
    });
    await transaction.store.put(sending, key);
    await transaction.done;
    publishInvalidation({
      reason: "optimistic-command",
      namespaceKey: context.namespace.namespaceKey,
      stores: ["outbox"],
      keys: [commandId],
    });
    return sending;
  } catch (error) {
    throw asStorageError(error, "claim outbox entry");
  }
}

const ReleaseOutboxInputSchema = z
  .object({
    nextAttemptAt: IdbSafeTimestampSchema,
    lastError: z.string().min(1).max(500),
  })
  .strict();

export async function releaseOutboxEntry(
  rawContext: SendableOutboxContext,
  rawCommandId: unknown,
  rawRelease: unknown,
): Promise<OutboxEntry> {
  const context = SendableOutboxContextSchema.parse(rawContext);
  const commandId = z.uuid().parse(rawCommandId);
  const release = ReleaseOutboxInputSchema.parse(rawRelease);
  const db = await getDB();
  const transaction = db.transaction("outbox", "readwrite");
  try {
    const key: [string, string] = [context.namespace.namespaceKey, commandId];
    const entry = OutboxEntrySchema.parse(await transaction.store.get(key));
    if (entry.status !== "sending" || !isSameNamespace(context.namespace, namespaceOf(entry))) {
      throw storageError(
        "namespace-mismatch",
        "release outbox entry",
        "Only the active namespace may release its sending command",
      );
    }
    if (entry.command.notAfter.epochMilliseconds <= context.nowEpochMilliseconds) {
      throw storageError(
        "validation",
        "release outbox entry",
        "Expired commands must transition to dead-letter instead of retrying",
      );
    }
    const queued = OutboxEntrySchema.parse({
      ...entry,
      status: "queued",
      nextAttemptAt: release.nextAttemptAt,
      lastError: release.lastError,
      receipt: null,
    });
    await transaction.store.put(queued, key);
    await transaction.done;
    publishInvalidation({
      reason: "optimistic-command",
      namespaceKey: context.namespace.namespaceKey,
      stores: ["outbox"],
      keys: [commandId],
    });
    return queued;
  } catch (error) {
    throw asStorageError(error, "release outbox entry");
  }
}

const DeadLetterInputSchema = z
  .object({
    deadLetteredAt: ResolvedTimestampSchema,
    retainUntil: ResolvedTimestampSchema,
    lastError: z.string().min(1).max(500),
  })
  .strict()
  .refine((input) => input.retainUntil.epochMilliseconds > input.deadLetteredAt.epochMilliseconds, {
    error: "Dead-letter retention must end after transition time",
    path: ["retainUntil"],
  });

export async function deadLetterOutboxEntry(
  rawNamespace: unknown,
  rawCommandId: unknown,
  rawDeadLetter: unknown,
): Promise<OutboxEntry> {
  const namespace = ReplicaNamespaceSchema.parse(rawNamespace);
  const commandId = z.uuid().parse(rawCommandId);
  const deadLetter = DeadLetterInputSchema.parse(rawDeadLetter);
  const db = await getDB();
  const transaction = db.transaction("outbox", "readwrite");
  try {
    const key: [string, string] = [namespace.namespaceKey, commandId];
    const entry = OutboxEntrySchema.parse(await transaction.store.get(key));
    if (
      (entry.status !== "queued" && entry.status !== "sending") ||
      !isSameNamespace(namespace, namespaceOf(entry))
    ) {
      throw storageError(
        "namespace-mismatch",
        "dead-letter outbox entry",
        "Only a queued or sending command in the active namespace may dead-letter",
      );
    }
    const terminal = OutboxEntrySchema.parse({
      ...entry,
      status: "dead-letter",
      nextAttemptAt: null,
      lastError: deadLetter.lastError,
      receipt: null,
      deadLetteredAt: deadLetter.deadLetteredAt,
      retainUntil: deadLetter.retainUntil,
    });
    await transaction.store.put(terminal, key);
    await transaction.done;
    publishInvalidation({
      reason: "recovery",
      namespaceKey: namespace.namespaceKey,
      stores: ["outbox"],
      keys: [commandId],
    });
    return terminal;
  } catch (error) {
    throw asStorageError(error, "dead-letter outbox entry");
  }
}

type RuntimeInvalidRow = {
  store:
    | "replicaRecords"
    | "outbox"
    | "projectionCheckpoints"
    | "syncCheckpoints"
    | "receipts"
    | "tombstones"
    | "quarantine"
    | "recovery";
  key: IDBValidKey;
  raw: unknown;
  evidence: string;
};

async function quarantineRuntimeRows(
  namespace: ReplicaNamespace,
  invalid: readonly RuntimeInvalidRow[],
): Promise<StorageQuarantineEntry[]> {
  if (invalid.length === 0) return [];
  const db = await getDB();
  const stores = [
    "replicaRecords",
    "outbox",
    "projectionCheckpoints",
    "syncCheckpoints",
    "receipts",
    "tombstones",
    "quarantine",
    "recovery",
  ] as const;
  const transaction = db.transaction(stores, "readwrite");
  const quarantinedKeys: string[] = [];
  const quarantinedRows: StorageQuarantineEntry[] = [];
  for (const row of invalid) {
    const current = await transaction.objectStore(row.store).get(row.key as never);
    if (!observedDurableRowMatches(current, row.raw)) continue;
    unwrap(transaction.objectStore(row.store)).delete(row.key);
    const quarantine = StorageQuarantineEntrySchema.parse({
      kind: "invalid-local-row",
      sourceStore: row.store,
      sourceKey: Array.isArray(row.key) ? row.key.join("::") : String(row.key),
      namespace,
      raw: row.raw,
      evidence: row.evidence,
      quarantinedAt: { state: "resolved", epochMilliseconds: Date.now() },
    });
    await transaction.objectStore("quarantine").add(quarantine);
    quarantinedRows.push(quarantine);
    quarantinedKeys.push(Array.isArray(row.key) ? row.key.join("::") : String(row.key));
  }
  await transaction.done;
  if (quarantinedKeys.length === 0) return [];
  publishInvalidation({
    reason: "recovery",
    namespaceKey: namespace.namespaceKey,
    stores: ["quarantine"],
    keys: quarantinedKeys,
  });
  return quarantinedRows;
}

function parseRuntimeRows<T>(
  schema: z.ZodType<T>,
  store: RuntimeInvalidRow["store"],
  rows: readonly unknown[],
  keys: readonly IDBValidKey[],
): { values: T[]; invalid: RuntimeInvalidRow[] } {
  const values: T[] = [];
  const invalid: RuntimeInvalidRow[] = [];
  for (const [index, raw] of rows.entries()) {
    const parsed = schema.safeParse(raw);
    if (parsed.success) values.push(parsed.data);
    else {
      invalid.push({
        store,
        key: keys[index] ?? `unknown-${index}`,
        raw,
        evidence: z.prettifyError(parsed.error).slice(0, 2_000),
      });
    }
  }
  return { values, invalid };
}

export async function readNamespaceState(rawNamespaceKey: unknown): Promise<DurableNamespaceState> {
  const namespace = replicaNamespaceFromKey(rawNamespaceKey);
  const namespaceKey = namespace.namespaceKey;
  const db = await getDB();
  const transaction = db.transaction(
    [
      "replicaRecords",
      "outbox",
      "projectionCheckpoints",
      "syncCheckpoints",
      "receipts",
      "tombstones",
      "quarantine",
      "recovery",
    ],
    "readonly",
  );
  const replicasIndex = transaction.objectStore("replicaRecords").index("by-namespace");
  const outboxIndex = transaction.objectStore("outbox").index("by-namespace");
  const receiptsIndex = transaction.objectStore("receipts").index("by-namespace");
  const tombstonesIndex = transaction.objectStore("tombstones").index("by-namespace");
  const quarantineIndex = transaction.objectStore("quarantine").index("by-namespace");
  const recoveryIndex = transaction.objectStore("recovery").index("by-namespace");
  const range = IDBKeyRange.only(namespaceKey);
  const [
    replicaRows,
    replicaKeys,
    outboxRows,
    outboxKeys,
    projectionRow,
    syncRow,
    receiptRows,
    receiptKeys,
    tombstoneRows,
    tombstoneKeys,
    quarantineRows,
    quarantineKeys,
    recoveryRows,
    recoveryKeys,
  ] = await Promise.all([
    replicasIndex.getAll(range),
    replicasIndex.getAllKeys(range),
    outboxIndex.getAll(range),
    outboxIndex.getAllKeys(range),
    transaction.objectStore("projectionCheckpoints").get(namespaceKey),
    transaction.objectStore("syncCheckpoints").get(namespaceKey),
    receiptsIndex.getAll(range),
    receiptsIndex.getAllKeys(range),
    tombstonesIndex.getAll(range),
    tombstonesIndex.getAllKeys(range),
    quarantineIndex.getAll(range),
    quarantineIndex.getAllKeys(range),
    recoveryIndex.getAll(range),
    recoveryIndex.getAllKeys(range),
  ]);
  await transaction.done;

  const replicas = parseRuntimeRows(
    CommittedReplicaRecordSchema,
    "replicaRecords",
    replicaRows,
    replicaKeys,
  );
  const outbox = parseRuntimeRows(OutboxEntrySchema, "outbox", outboxRows, outboxKeys);
  const projections = parseRuntimeRows(
    ProjectionCheckpointSchema,
    "projectionCheckpoints",
    projectionRow === undefined ? [] : [projectionRow],
    [namespaceKey],
  );
  const sync = parseRuntimeRows(
    SyncCheckpointSchema,
    "syncCheckpoints",
    syncRow === undefined ? [] : [syncRow],
    [namespaceKey],
  );
  const receipts = parseRuntimeRows(StoredReceiptSchema, "receipts", receiptRows, receiptKeys);
  const tombstones = parseRuntimeRows(
    TombstoneRecordSchema,
    "tombstones",
    tombstoneRows,
    tombstoneKeys,
  );
  const quarantine = parseRuntimeRows(
    StorageQuarantineEntrySchema,
    "quarantine",
    quarantineRows,
    quarantineKeys,
  );
  const recovery = parseRuntimeRows(RecoveryRecordSchema, "recovery", recoveryRows, recoveryKeys);
  const invalid = [
    ...replicas.invalid,
    ...outbox.invalid,
    ...projections.invalid,
    ...sync.invalid,
    ...receipts.invalid,
    ...tombstones.invalid,
    ...quarantine.invalid,
    ...recovery.invalid,
  ];
  const repairedQuarantine = await quarantineRuntimeRows(namespace, invalid);

  return DurableNamespaceStateSchema.parse({
    namespaceKey,
    replicaRecords: replicas.values,
    outbox: outbox.values,
    projectionCheckpoint: projections.values[0] ?? null,
    syncCheckpoint: sync.values[0] ?? null,
    receipts: receipts.values,
    tombstones: tombstones.values,
    quarantine: [...quarantine.values, ...repairedQuarantine],
    recovery: recovery.values,
  });
}

export function subscribeReplicaWrites(
  onChange: (message: ReplicaInvalidation) => void,
): () => void {
  if (!channel) return () => undefined;
  const handler = (event: MessageEvent<unknown>) => {
    const parsed = ReplicaInvalidationSchema.safeParse(event.data);
    if (parsed.success && parsed.data.sourceId !== sourceId) onChange(parsed.data);
  };
  channel.addEventListener("message", handler);
  return () => channel.removeEventListener("message", handler);
}

export async function readInvalidatedState(rawMessage: unknown): Promise<InvalidatedState> {
  const message = ReplicaInvalidationSchema.parse(rawMessage);
  const db = await getDB();
  let activeSessionPointers: ActiveSessionPointer[] = [];
  if (message.stores.includes("activeSessionPointers")) {
    if (message.keys.length > 0) {
      activeSessionPointers = (
        await Promise.all(
          message.keys.map(async (key) => {
            const raw = await db.get("activeSessionPointers", key);
            return raw === undefined ? null : ActiveSessionPointerSchema.parse(raw);
          }),
        )
      ).filter((value) => value !== null);
    } else if (message.namespaceKey !== null) {
      activeSessionPointers = await db.getAllFromIndex(
        "activeSessionPointers",
        "by-namespace",
        message.namespaceKey,
      );
    }
  }
  const progress = message.stores.includes("progress")
    ? (
        await Promise.all(
          message.keys.map(async (key) => {
            const raw = await db.get("progress", key);
            return raw === undefined ? null : GameProgressSchema.parse(raw);
          }),
        )
      ).filter((value) => value !== null)
    : [];
  const settings = message.stores.includes("settings")
    ? (
        await Promise.all(
          message.keys.map(async (key) => {
            const raw = await db.get("settings", key);
            return raw === undefined ? null : SettingsSchema.parse(raw);
          }),
        )
      ).filter((value) => value !== null)
    : [];
  const namespaceState =
    message.namespaceKey === null ? null : await readNamespaceState(message.namespaceKey);
  return InvalidatedStateSchema.parse({
    message,
    namespaceState,
    activeSessionPointers,
    progress,
    settings,
  });
}

export async function clearReplicaNamespace(rawNamespace: unknown): Promise<void> {
  const namespace = ReplicaNamespaceSchema.parse(rawNamespace);
  const db = await getDB();
  const transaction = db.transaction(NAMESPACE_STORES, "readwrite");
  try {
    await deleteNamespaceRows(transaction, namespace.namespaceKey);
    await transaction.done;
  } catch (error) {
    throw asStorageError(error, "clear local replica namespace");
  }
  publishInvalidation({
    reason: "recovery",
    namespaceKey: namespace.namespaceKey,
    stores: [
      "activeSessionPointers",
      "replicaRecords",
      "outbox",
      "projectionCheckpoints",
      "syncCheckpoints",
      "receipts",
      "tombstones",
      "quarantine",
      "recovery",
    ],
    keys: [],
  });
}

/** Finds every lobby/Game namespace still owned by one browser-session identity. */
export async function listOwnedReplicaNamespaces(rawOwner: unknown): Promise<ReplicaNamespace[]> {
  const owner: ReplicaNamespaceOwner = ReplicaNamespaceOwnerSchema.parse(rawOwner);
  const db = await getDB();
  const transaction = db.transaction(NAMESPACE_STORES, "readonly");
  const [
    activeSessionPointers,
    replicaRecords,
    outbox,
    projectionCheckpoints,
    syncCheckpoints,
    receipts,
    tombstones,
    quarantine,
    recovery,
  ] = await Promise.all([
    transaction.objectStore("activeSessionPointers").getAll(),
    transaction.objectStore("replicaRecords").getAll(),
    transaction.objectStore("outbox").getAll(),
    transaction.objectStore("projectionCheckpoints").getAll(),
    transaction.objectStore("syncCheckpoints").getAll(),
    transaction.objectStore("receipts").getAll(),
    transaction.objectStore("tombstones").getAll(),
    transaction.objectStore("quarantine").getAll(),
    transaction.objectStore("recovery").getAll(),
  ]);
  await transaction.done;
  return collectOwnedReplicaNamespaces(owner, [
    ...activeSessionPointers,
    ...replicaRecords,
    ...outbox,
    ...projectionCheckpoints,
    ...syncCheckpoints,
    ...receipts,
    ...tombstones,
    ...quarantine,
    ...recovery,
  ]);
}

/** Persists a fail-closed teardown marker before the active identity is discarded. */
export async function stageRetirementIntent(rawIntent: unknown): Promise<void> {
  const intent = RetirementIntentSchema.parse(rawIntent);
  const db = await getDB();
  try {
    await db.put("retirementIntents", intent);
  } catch (error) {
    throw asStorageError(error, "stage namespace retirement intent");
  }
}

/** Returns every explicitly staged retirement so a reload can finish it before bootstrap. */
export async function listRetirementIntents(): Promise<RetirementIntent[]> {
  const db = await getDB();
  try {
    return z.array(RetirementIntentSchema).parse(await db.getAll("retirementIntents"));
  } catch (error) {
    throw asStorageError(error, "list namespace retirement intents");
  }
}

/** Removes the durable marker only after every owned namespace retirement succeeds. */
export async function completeRetirementIntent(rawTabClaimIdHash: unknown): Promise<void> {
  const tabClaimIdHash = RetirementIntentSchema.shape.tabClaimIdHash.parse(rawTabClaimIdHash);
  const db = await getDB();
  try {
    await db.delete("retirementIntents", tabClaimIdHash);
  } catch (error) {
    throw asStorageError(error, "complete namespace retirement intent");
  }
}

/**
 * Removes every renderable or replayable byte for a retired identity while
 * atomically retaining only bounded, typed recovery evidence.
 */
export async function retireReplicaNamespace(rawRecovery: unknown): Promise<void> {
  const recovery = RecoveryRecordSchema.parse(rawRecovery);
  if (recovery.retainUntil.epochMilliseconds <= recovery.createdAt.epochMilliseconds) {
    throw storageError(
      "validation",
      "retire local replica namespace",
      "Recovery retention must end after namespace retirement",
    );
  }
  const db = await getDB();
  const transaction = db.transaction(NAMESPACE_STORES, "readwrite");
  let recoveryKey: number;
  try {
    await deleteNamespaceRows(transaction, recovery.namespaceKey);
    recoveryKey = await transaction.objectStore("recovery").add(recovery);
    await transaction.done;
  } catch (error) {
    throw asStorageError(error, "retire local replica namespace");
  }
  publishInvalidation({
    reason: "recovery",
    namespaceKey: recovery.namespaceKey,
    stores: [...NAMESPACE_STORES],
    keys: [String(recoveryKey)],
  });
}

export function cancelPendingWrites(): void {
  for (const timer of pending.values()) clearTimeout(timer);
  pending.clear();
}

export function closeReplicaChannel(): void {
  channel?.close();
}
