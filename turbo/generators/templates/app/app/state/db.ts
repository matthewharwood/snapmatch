import {
  type ActiveSessionPointer,
  type CommittedReplicaRecord,
  type GameProgress,
  type OutboxEntry,
  type ProjectionCheckpoint,
  type RecoveryRecord,
  SETTINGS_DEFAULT,
  type Settings,
  type SyncCheckpoint,
  type TombstoneRecord,
} from "@snapmatch/schemas";
import { type DBSchema, type IDBPDatabase, openDB, unwrap } from "idb";
import * as z from "zod";

import { migrateProgressV1toV2 } from "./migrations/v1-to-v2";
import { migrateReplicaRecordV3ToV4, migrateTombstoneV3ToV4 } from "./migrations/v3-to-v4";
import {
  asStorageError,
  type ReplicaStoreKey,
  type RetirementIntent,
  type StorageQuarantineEntry,
  StorageQuarantineEntrySchema,
  type StoredReceipt,
  storageError,
} from "./storage-schema";

export interface AppDB extends DBSchema {
  progress: { key: string; value: GameProgress };
  settings: { key: string; value: Settings };
  activeSessionPointers: {
    key: string;
    value: ActiveSessionPointer;
    indexes: {
      "by-namespace": string;
      "by-auth": string;
      "by-session": string;
    };
  };
  replicaRecords: {
    key: ReplicaStoreKey;
    value: CommittedReplicaRecord;
    indexes: {
      "by-namespace": string;
      "by-namespace-entity": [string, string];
      "by-entity-type": string;
    };
  };
  outbox: {
    key: [string, string];
    value: OutboxEntry;
    indexes: {
      "by-namespace": string;
      "by-namespace-status": [string, string];
      "by-status": string;
      "by-command-kind": string;
      "by-order": [string, number];
    };
  };
  projectionCheckpoints: {
    key: string;
    value: ProjectionCheckpoint;
    indexes: { "by-session": string };
  };
  syncCheckpoints: {
    key: string;
    value: SyncCheckpoint;
    indexes: { "by-session": string };
  };
  receipts: {
    key: [string, string];
    value: StoredReceipt;
    indexes: {
      "by-namespace": string;
      "by-outcome": string;
    };
  };
  tombstones: {
    key: ReplicaStoreKey;
    value: TombstoneRecord;
    indexes: {
      "by-namespace": string;
      "by-entity-type": string;
    };
  };
  quarantine: {
    key: number;
    value: StorageQuarantineEntry;
    indexes: {
      "by-source-store": string;
      "by-namespace": string;
    };
  };
  recovery: {
    key: number;
    value: RecoveryRecord;
    indexes: {
      "by-namespace": string;
      "by-category": string;
    };
  };
  retirementIntents: {
    key: string;
    value: RetirementIntent;
    indexes: { "by-session": string };
  };
}

// IndexedDB is origin-scoped, so include both repository scope and app name.
export const APP_DB_NAME = "@snapmatch/{{name}}";
export const APP_DB_VERSION = 5;

function createReplicaRecordStore(db: IDBPDatabase<AppDB>) {
  const replicas = db.createObjectStore("replicaRecords", {
    keyPath: ["namespaceKey", "recordKey"],
  });
  replicas.createIndex("by-namespace", "namespaceKey");
  replicas.createIndex("by-namespace-entity", ["namespaceKey", "entityType"]);
  replicas.createIndex("by-entity-type", "entityType");
  return replicas;
}

function createTombstoneStore(db: IDBPDatabase<AppDB>) {
  const tombstones = db.createObjectStore("tombstones", {
    keyPath: ["namespaceKey", "recordKey"],
  });
  tombstones.createIndex("by-namespace", "namespaceKey");
  tombstones.createIndex("by-entity-type", "entityType");
  return tombstones;
}

let dbPromise: Promise<IDBPDatabase<AppDB>> | undefined;
let closed = false;

export function getDB(): Promise<IDBPDatabase<AppDB>> {
  if (closed) {
    return Promise.reject(
      storageError("closed", "getDB", "IndexedDB is closed until the page reloads"),
    );
  }
  if (dbPromise) return dbPromise;
  dbPromise = openDB<AppDB>(APP_DB_NAME, APP_DB_VERSION, {
    upgrade(db, oldVersion, _newVersion, transaction) {
      // Cumulative migrations: every user below a version runs every later hop.
      if (oldVersion < 1) {
        db.createObjectStore("progress", { keyPath: "id" });
      }
      if (oldVersion < 2) {
        const settings = db.createObjectStore("settings", { keyPath: "id" });
        void settings.put(SETTINGS_DEFAULT);
        const progress = transaction.objectStore("progress");
        void Promise.all([progress.getAll(), progress.getAllKeys()]).then(([rows, keys]) => {
          for (const [index, row] of rows.entries()) {
            try {
              void progress.put(migrateProgressV1toV2(row));
            } catch (error) {
              const key = keys[index] ?? `unknown-${index}`;
              unwrap(progress).delete(key);
              void transaction.objectStore("quarantine").add(
                StorageQuarantineEntrySchema.parse({
                  kind: "invalid-local-row",
                  sourceStore: "progress",
                  sourceKey: String(key),
                  namespace: null,
                  raw: row,
                  evidence:
                    error instanceof z.ZodError
                      ? z.prettifyError(error)
                      : "Legacy progress migration failed validation",
                  quarantinedAt: { state: "resolved", epochMilliseconds: Date.now() },
                }),
              );
            }
          }
        });
      }
      if (oldVersion < 3) {
        const activeSessions = db.createObjectStore("activeSessionPointers");
        activeSessions.createIndex("by-namespace", "namespaceKey");
        activeSessions.createIndex("by-auth", "authUid");
        activeSessions.createIndex("by-session", "playerSessionId");

        createReplicaRecordStore(db);

        const outbox = db.createObjectStore("outbox");
        outbox.createIndex("by-namespace", "namespaceKey");
        outbox.createIndex("by-namespace-status", ["namespaceKey", "status"]);
        outbox.createIndex("by-status", "status");
        outbox.createIndex("by-command-kind", "command.kind");
        outbox.createIndex("by-order", ["namespaceKey", "orderingEpochMilliseconds"]);

        const projections = db.createObjectStore("projectionCheckpoints", {
          keyPath: "namespaceKey",
        });
        projections.createIndex("by-session", "playerSessionId");

        const sync = db.createObjectStore("syncCheckpoints", { keyPath: "namespaceKey" });
        sync.createIndex("by-session", "playerSessionId");

        const receipts = db.createObjectStore("receipts");
        receipts.createIndex("by-namespace", "namespaceKey");
        receipts.createIndex("by-outcome", "receipt.outcome");

        createTombstoneStore(db);

        const quarantine = db.createObjectStore("quarantine", {
          autoIncrement: true,
        });
        quarantine.createIndex("by-source-store", "sourceStore");
        quarantine.createIndex("by-namespace", "namespace.namespaceKey");

        const recovery = db.createObjectStore("recovery", { autoIncrement: true });
        recovery.createIndex("by-namespace", "namespaceKey");
        recovery.createIndex("by-category", "category");
      }
      if (oldVersion >= 3 && oldVersion < 4) {
        const legacyReplicas = transaction.objectStore("replicaRecords");
        const legacyTombstones = transaction.objectStore("tombstones");
        const quarantine = transaction.objectStore("quarantine");
        void Promise.all([
          legacyReplicas.getAll(),
          legacyReplicas.getAllKeys(),
          legacyTombstones.getAll(),
          legacyTombstones.getAllKeys(),
        ]).then(
          ([replicaRows, replicaKeys, tombstoneRows, tombstoneKeys]) => {
            try {
              db.deleteObjectStore("replicaRecords");
              db.deleteObjectStore("tombstones");
              const replicas = createReplicaRecordStore(db);
              const tombstones = createTombstoneStore(db);
              const now = Date.now();
              for (const [index, row] of replicaRows.entries()) {
                const result = migrateReplicaRecordV3ToV4(
                  row,
                  replicaKeys[index] ?? `unknown-${index}`,
                  now,
                );
                if (result.state === "migrated") void replicas.put(result.value);
                else void quarantine.add(result.quarantine);
              }
              for (const [index, row] of tombstoneRows.entries()) {
                const result = migrateTombstoneV3ToV4(
                  row,
                  tombstoneKeys[index] ?? `unknown-${index}`,
                  now,
                );
                if (result.state === "migrated") void tombstones.put(result.value);
                else void quarantine.add(result.quarantine);
              }
            } catch (error) {
              console.error("idb: v3 to v4 migration failed", error);
              transaction.abort();
            }
          },
          (error) => {
            console.error("idb: failed to read v3 rows for migration", error);
            transaction.abort();
          },
        );
      }
      if (oldVersion < 5) {
        const retirementIntents = db.createObjectStore("retirementIntents", {
          keyPath: "tabClaimIdHash",
        });
        retirementIntents.createIndex("by-session", "playerSessionId");
      }
    },
    blocked() {
      console.warn("idb: upgrade blocked by an older Snapmatch tab");
    },
    blocking() {
      const open = dbPromise;
      dbPromise = undefined;
      if (open) void open.then((db) => db.close());
    },
    terminated() {
      dbPromise = undefined;
    },
  });
  return dbPromise.catch((error) => {
    dbPromise = undefined;
    throw asStorageError(error, "open database");
  });
}

/**
 * Terminal local close used only before deleting this origin's app database.
 * Remote Firestore records are not affected.
 */
export async function closeDB(): Promise<void> {
  closed = true;
  if (!dbPromise) return;
  const promise = dbPromise;
  dbPromise = undefined;
  try {
    const db = await promise;
    db.close();
  } catch {
    // A failed open has no live connection to close.
  }
}
