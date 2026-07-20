import {
  type ActiveSessionPointer,
  ActiveSessionPointerSchema,
  type CommittedReplicaRecord,
  CommittedReplicaRecordSchema,
  type GameProgress,
  GameProgressSchema,
  type OutboxEntry,
  OutboxEntrySchema,
  type ProjectionCheckpoint,
  ProjectionCheckpointSchema,
  type RecoveryRecord,
  RecoveryRecordSchema,
  type ReplicaNamespace,
  ReplicaNamespaceSchema,
  SETTINGS_DEFAULT,
  type Settings,
  SettingsSchema,
  type SyncCheckpoint,
  SyncCheckpointSchema,
  type TombstoneRecord,
  TombstoneRecordSchema,
} from "@snapmatch/schemas";
import { type IDBPTransaction, unwrap } from "idb";
import * as z from "zod";

import { type AppDB, getDB } from "./db";
import {
  type ExpiredHydrationEvidenceRow,
  partitionHydrationEvidence,
} from "./hydration-retention";
import {
  type DurableStoreNameSchema,
  isOwnedByRetirementIntent,
  observedDurableRowMatches,
  type RetirementIntent,
  RetirementIntentSchema,
  replicaNamespaceFromKey,
  replicaStoreMapKey,
  SESSION_CLAIM_STORAGE_KEY,
  type StorageQuarantineEntry,
  StorageQuarantineEntrySchema,
  type StoredReceipt,
  StoredReceiptSchema,
  StoredRetirementMarkerSchema,
} from "./storage-schema";

export type HydratedState = {
  progress: ReadonlyMap<string, GameProgress>;
  settings: Settings;
  activeSessionPointers: ReadonlyMap<string, ActiveSessionPointer>;
  replicaRecords: ReadonlyMap<string, CommittedReplicaRecord>;
  outbox: ReadonlyMap<string, OutboxEntry>;
  projectionCheckpoints: ReadonlyMap<string, ProjectionCheckpoint>;
  syncCheckpoints: ReadonlyMap<string, SyncCheckpoint>;
  receipts: ReadonlyMap<string, StoredReceipt>;
  tombstones: ReadonlyMap<string, TombstoneRecord>;
  quarantine: readonly StorageQuarantineEntry[];
  recovery: readonly RecoveryRecord[];
  hydrationIssues: readonly StorageQuarantineEntry[];
};

let resolvedSnapshot: HydratedState | null = null;

export function getHydratedSnapshot(): HydratedState | null {
  return resolvedSnapshot;
}

function emptyHydratedState(): HydratedState {
  return {
    progress: new Map(),
    settings: SETTINGS_DEFAULT,
    activeSessionPointers: new Map(),
    replicaRecords: new Map(),
    outbox: new Map(),
    projectionCheckpoints: new Map(),
    syncCheckpoints: new Map(),
    receipts: new Map(),
    tombstones: new Map(),
    quarantine: [],
    recovery: [],
    hydrationIssues: [],
  };
}

type InvalidRow = {
  store: z.infer<typeof DurableStoreNameSchema>;
  key: IDBValidKey;
  quarantine: StorageQuarantineEntry;
};

const HYDRATION_STORES = [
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
] as const;

const NamespaceProbeSchema = z
  .object(ReplicaNamespaceSchema.shape)
  .superRefine((value, context) => {
    const result = ReplicaNamespaceSchema.safeParse(value);
    if (!result.success) {
      context.addIssue({
        code: "custom",
        message: "Malformed rows cannot claim a replica namespace",
        path: ["namespaceKey"],
      });
    }
  });

function readSessionRetirementIntent(): RetirementIntent | null {
  if (typeof window === "undefined") return null;
  try {
    const encoded = window.sessionStorage.getItem(SESSION_CLAIM_STORAGE_KEY);
    if (encoded === null) return null;
    const marker = StoredRetirementMarkerSchema.safeParse(JSON.parse(encoded));
    return marker.success ? marker.data.retirement : null;
  } catch {
    return null;
  }
}

function keyLabel(key: IDBValidKey): string {
  if (Array.isArray(key)) return key.map(String).join("::");
  if (key instanceof Date) return key.toISOString();
  return String(key);
}

function namespaceFromPhysicalKey(
  store: InvalidRow["store"],
  key: IDBValidKey,
): ReplicaNamespace | null {
  let namespaceKey: unknown = null;
  if (
    store === "replicaRecords" ||
    store === "outbox" ||
    store === "receipts" ||
    store === "tombstones"
  ) {
    namespaceKey = Array.isArray(key) ? key[0] : null;
  } else if (store === "projectionCheckpoints" || store === "syncCheckpoints") {
    namespaceKey = key;
  }
  const parsed = z.string().safeParse(namespaceKey);
  if (!parsed.success) return null;
  try {
    return replicaNamespaceFromKey(parsed.data);
  } catch {
    return null;
  }
}

function parseRows<T>(
  schema: z.ZodType<T>,
  store: InvalidRow["store"],
  rows: readonly unknown[],
  keys: readonly IDBValidKey[],
  now: number,
): { values: T[]; validKeys: IDBValidKey[]; invalid: InvalidRow[] } {
  const values: T[] = [];
  const validKeys: IDBValidKey[] = [];
  const invalid: InvalidRow[] = [];
  for (const [index, raw] of rows.entries()) {
    const key = keys[index] ?? `unknown-${index}`;
    const result = schema.safeParse(raw);
    if (result.success) {
      values.push(result.data);
      validKeys.push(key);
      continue;
    }
    const namespaceResult = NamespaceProbeSchema.safeParse(raw);
    const keyNamespace = namespaceFromPhysicalKey(store, key);
    invalid.push({
      store,
      key,
      quarantine: StorageQuarantineEntrySchema.parse({
        kind: "invalid-local-row",
        sourceStore: store,
        sourceKey: keyLabel(key),
        namespace: keyNamespace ?? (namespaceResult.success ? namespaceResult.data : null),
        raw,
        evidence: z.prettifyError(result.error).slice(0, 2_000),
        quarantinedAt: { state: "resolved", epochMilliseconds: now },
      }),
    });
  }
  return { values, validKeys, invalid };
}

async function repairInvalidRow(
  transaction: IDBPTransaction<AppDB, typeof HYDRATION_STORES, "readwrite">,
  row: InvalidRow,
): Promise<StorageQuarantineEntry | null> {
  const current = await transaction.objectStore(row.store).get(row.key as never);
  if (!observedDurableRowMatches(current, row.quarantine.raw)) return null;
  unwrap(transaction.objectStore(row.store)).delete(row.key);
  await transaction.objectStore("quarantine").add(row.quarantine);
  return row.quarantine;
}

async function deleteExpiredEvidenceRow(
  transaction: IDBPTransaction<AppDB, typeof HYDRATION_STORES, "readwrite">,
  row: ExpiredHydrationEvidenceRow,
): Promise<void> {
  switch (row.store) {
    case "outbox": {
      const current = await transaction.objectStore("outbox").get(row.key);
      if (observedDurableRowMatches(current, row.value)) {
        await transaction.objectStore("outbox").delete(row.key);
      }
      break;
    }
    case "receipts": {
      const current = await transaction.objectStore("receipts").get(row.key);
      if (observedDurableRowMatches(current, row.value)) {
        await transaction.objectStore("receipts").delete(row.key);
      }
      break;
    }
    case "tombstones": {
      const current = await transaction.objectStore("tombstones").get(row.key);
      if (observedDurableRowMatches(current, row.value)) {
        await transaction.objectStore("tombstones").delete(row.key);
      }
      break;
    }
    case "recovery": {
      const current = await transaction.objectStore("recovery").get(row.key);
      if (observedDurableRowMatches(current, row.value)) {
        await transaction.objectStore("recovery").delete(row.key);
      }
      break;
    }
    default:
      throw new Error("Unsupported hydration evidence store");
  }
}

async function persistHydrationRepairs(
  invalidRows: readonly InvalidRow[],
  expiredRows: readonly ExpiredHydrationEvidenceRow[],
): Promise<StorageQuarantineEntry[]> {
  if (invalidRows.length === 0 && expiredRows.length === 0) return [];
  const db = await getDB();
  const transaction = db.transaction(HYDRATION_STORES, "readwrite");
  const repairedInvalidRows: StorageQuarantineEntry[] = [];
  for (const row of invalidRows) {
    const repaired = await repairInvalidRow(transaction, row);
    if (repaired !== null) repairedInvalidRows.push(repaired);
  }
  for (const row of expiredRows) await deleteExpiredEvidenceRow(transaction, row);
  await transaction.done;
  return repairedInvalidRows;
}

function toMap<T>(values: readonly T[], key: (value: T) => string): ReadonlyMap<string, T> {
  return new Map(values.map((value) => [key(value), value]));
}

// Started once at module evaluation. It validates every row before exposing it
// and quarantines malformed local records instead of silently dropping them or
// crashing the root Suspense boundary.
export const idbHydrationPromise: Promise<HydratedState> = (async () => {
  if (typeof indexedDB === "undefined") {
    const empty = emptyHydratedState();
    resolvedSnapshot = empty;
    return empty;
  }

  const db = await getDB();
  const transaction = db.transaction(HYDRATION_STORES, "readonly");
  const [
    progressRows,
    progressKeys,
    settingsRows,
    settingsKeys,
    sessionRows,
    sessionKeys,
    replicaRows,
    replicaKeys,
    outboxRows,
    outboxKeys,
    projectionRows,
    projectionKeys,
    syncRows,
    syncKeys,
    receiptRows,
    receiptKeys,
    tombstoneRows,
    tombstoneKeys,
    quarantineRows,
    quarantineKeys,
    recoveryRows,
    recoveryKeys,
    retirementRows,
  ] = await Promise.all([
    transaction.objectStore("progress").getAll(),
    transaction.objectStore("progress").getAllKeys(),
    transaction.objectStore("settings").getAll(),
    transaction.objectStore("settings").getAllKeys(),
    transaction.objectStore("activeSessionPointers").getAll(),
    transaction.objectStore("activeSessionPointers").getAllKeys(),
    transaction.objectStore("replicaRecords").getAll(),
    transaction.objectStore("replicaRecords").getAllKeys(),
    transaction.objectStore("outbox").getAll(),
    transaction.objectStore("outbox").getAllKeys(),
    transaction.objectStore("projectionCheckpoints").getAll(),
    transaction.objectStore("projectionCheckpoints").getAllKeys(),
    transaction.objectStore("syncCheckpoints").getAll(),
    transaction.objectStore("syncCheckpoints").getAllKeys(),
    transaction.objectStore("receipts").getAll(),
    transaction.objectStore("receipts").getAllKeys(),
    transaction.objectStore("tombstones").getAll(),
    transaction.objectStore("tombstones").getAllKeys(),
    transaction.objectStore("quarantine").getAll(),
    transaction.objectStore("quarantine").getAllKeys(),
    transaction.objectStore("recovery").getAll(),
    transaction.objectStore("recovery").getAllKeys(),
    transaction.objectStore("retirementIntents").getAll(),
  ]);
  await transaction.done;
  const now = Date.now();
  const progress = parseRows(GameProgressSchema, "progress", progressRows, progressKeys, now);
  const settings = parseRows(SettingsSchema, "settings", settingsRows, settingsKeys, now);
  const sessions = parseRows(
    ActiveSessionPointerSchema,
    "activeSessionPointers",
    sessionRows,
    sessionKeys,
    now,
  );
  const replicas = parseRows(
    CommittedReplicaRecordSchema,
    "replicaRecords",
    replicaRows,
    replicaKeys,
    now,
  );
  const outbox = parseRows(OutboxEntrySchema, "outbox", outboxRows, outboxKeys, now);
  const projections = parseRows(
    ProjectionCheckpointSchema,
    "projectionCheckpoints",
    projectionRows,
    projectionKeys,
    now,
  );
  const sync = parseRows(SyncCheckpointSchema, "syncCheckpoints", syncRows, syncKeys, now);
  const receipts = parseRows(StoredReceiptSchema, "receipts", receiptRows, receiptKeys, now);
  const tombstones = parseRows(
    TombstoneRecordSchema,
    "tombstones",
    tombstoneRows,
    tombstoneKeys,
    now,
  );
  const quarantine = parseRows(
    StorageQuarantineEntrySchema,
    "quarantine",
    quarantineRows,
    quarantineKeys,
    now,
  );
  const recovery = parseRows(RecoveryRecordSchema, "recovery", recoveryRows, recoveryKeys, now);
  // A malformed teardown marker must block hydration rather than be discarded;
  // it is the last durable owner reference for fail-closed namespace retirement.
  const retirementIntentsByClaim = new Map(
    z
      .array(RetirementIntentSchema)
      .parse(retirementRows)
      .map((intent) => [intent.tabClaimIdHash, intent]),
  );
  const sessionRetirementIntent = readSessionRetirementIntent();
  if (sessionRetirementIntent !== null) {
    retirementIntentsByClaim.set(sessionRetirementIntent.tabClaimIdHash, sessionRetirementIntent);
  }
  const retirementIntents = [...retirementIntentsByClaim.values()];
  const retainedEvidence = partitionHydrationEvidence(
    {
      outbox: outbox.values.map((value, index) => ({ key: outbox.validKeys[index], value })),
      receipts: receipts.values.map((value, index) => ({ key: receipts.validKeys[index], value })),
      tombstones: tombstones.values.map((value, index) => ({
        key: tombstones.validKeys[index],
        value,
      })),
      recovery: recovery.values.map((value, index) => ({
        key: recovery.validKeys[index],
        value,
      })),
    },
    now,
  );
  const invalidRows = [
    ...progress.invalid,
    ...settings.invalid,
    ...sessions.invalid,
    ...replicas.invalid,
    ...outbox.invalid,
    ...projections.invalid,
    ...sync.invalid,
    ...receipts.invalid,
    ...tombstones.invalid,
    ...quarantine.invalid,
    ...recovery.invalid,
  ];
  const repairedInvalidRows = await persistHydrationRepairs(invalidRows, retainedEvidence.expired);
  const isRetiring = (row: unknown) => isOwnedByRetirementIntent(row, retirementIntents);

  const snapshot: HydratedState = {
    progress: toMap(progress.values, (value) => value.id),
    settings: settings.values.find((value) => value.id === "settings") ?? SETTINGS_DEFAULT,
    activeSessionPointers: toMap(
      sessions.values.filter((value) => !isRetiring(value)),
      (value) => value.tabClaimIdHash,
    ),
    replicaRecords: toMap(
      replicas.values.filter((value) => !isRetiring(value)),
      (value) => replicaStoreMapKey(value.namespaceKey, value.recordKey),
    ),
    outbox: toMap(
      retainedEvidence.retained.outbox
        .map((row) => row.value)
        .filter((value) => !isRetiring(value)),
      (value) => `${value.namespaceKey}::${value.command.commandId}`,
    ),
    projectionCheckpoints: toMap(
      projections.values.filter((value) => !isRetiring(value)),
      (value) => value.namespaceKey,
    ),
    syncCheckpoints: toMap(
      sync.values.filter((value) => !isRetiring(value)),
      (value) => value.namespaceKey,
    ),
    receipts: toMap(
      retainedEvidence.retained.receipts
        .map((row) => row.value)
        .filter((value) => !isRetiring(value)),
      (value) => `${value.namespaceKey}::${value.receipt.commandId}`,
    ),
    tombstones: toMap(
      retainedEvidence.retained.tombstones
        .map((row) => row.value)
        .filter((value) => !isRetiring(value)),
      (value) => replicaStoreMapKey(value.namespaceKey, value.recordKey),
    ),
    quarantine: [...quarantine.values, ...repairedInvalidRows].filter(
      (value) => !isRetiring(value),
    ),
    // Retained recovery is cleanup-only evidence. A new session never hydrates or renders it.
    recovery: [],
    hydrationIssues: repairedInvalidRows.filter((value) => !isRetiring(value)),
  };
  resolvedSnapshot = snapshot;
  return snapshot;
})();
