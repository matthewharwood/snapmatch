import {
  CommittedReplicaRecordSchema,
  ReplicaNamespaceSchema,
  TombstoneRecordSchema,
} from "@snapmatch/schemas";
import * as z from "zod";

import {
  ReplicaStoreKeySchema,
  replicaStoreKey,
  StorageQuarantineEntrySchema,
} from "../storage-schema";

const NamespaceProbeSchema = z
  .object(ReplicaNamespaceSchema.shape)
  .superRefine((value, context) => {
    if (!ReplicaNamespaceSchema.safeParse(value).success) {
      context.addIssue({
        code: "custom",
        message: "Malformed rows cannot claim a replica namespace",
        path: ["namespaceKey"],
      });
    }
  });

export const ReplicaRecordV4MigrationResultSchema = z.discriminatedUnion("state", [
  z
    .object({
      state: z.literal("migrated"),
      key: ReplicaStoreKeySchema,
      value: CommittedReplicaRecordSchema,
    })
    .strict(),
  z
    .object({
      state: z.literal("quarantined"),
      quarantine: StorageQuarantineEntrySchema,
    })
    .strict(),
]);
export type ReplicaRecordV4MigrationResult = z.infer<typeof ReplicaRecordV4MigrationResultSchema>;

export const TombstoneV4MigrationResultSchema = z.discriminatedUnion("state", [
  z
    .object({
      state: z.literal("migrated"),
      key: ReplicaStoreKeySchema,
      value: TombstoneRecordSchema,
    })
    .strict(),
  z
    .object({
      state: z.literal("quarantined"),
      quarantine: StorageQuarantineEntrySchema,
    })
    .strict(),
]);
export type TombstoneV4MigrationResult = z.infer<typeof TombstoneV4MigrationResultSchema>;

function keyLabel(key: unknown): string {
  if (Array.isArray(key)) return key.map(String).join("::").slice(0, 1_024);
  if (key instanceof Date) return key.toISOString();
  return String(key ?? "unknown").slice(0, 1_024);
}

function quarantine(
  sourceStore: "replicaRecords" | "tombstones",
  sourceKey: unknown,
  raw: unknown,
  error: z.ZodError,
  nowEpochMilliseconds: number,
) {
  const namespace = NamespaceProbeSchema.safeParse(raw);
  return StorageQuarantineEntrySchema.parse({
    kind: "invalid-local-row",
    sourceStore,
    sourceKey: keyLabel(sourceKey),
    namespace: namespace.success ? namespace.data : null,
    raw,
    evidence: z.prettifyError(error).slice(0, 2_000),
    quarantinedAt: { state: "resolved", epochMilliseconds: nowEpochMilliseconds },
  });
}

/** Pure v3 row transform; the versionchange transaction is owned by state/db.ts. */
export function migrateReplicaRecordV3ToV4(
  raw: unknown,
  sourceKey: unknown,
  nowEpochMilliseconds: number,
): ReplicaRecordV4MigrationResult {
  const result = CommittedReplicaRecordSchema.safeParse(raw);
  if (!result.success) {
    return ReplicaRecordV4MigrationResultSchema.parse({
      state: "quarantined",
      quarantine: quarantine("replicaRecords", sourceKey, raw, result.error, nowEpochMilliseconds),
    });
  }
  return ReplicaRecordV4MigrationResultSchema.parse({
    state: "migrated",
    key: replicaStoreKey(result.data.namespaceKey, result.data.recordKey),
    value: result.data,
  });
}

/** Pure v3 row transform; malformed legacy rows are retained as typed evidence. */
export function migrateTombstoneV3ToV4(
  raw: unknown,
  sourceKey: unknown,
  nowEpochMilliseconds: number,
): TombstoneV4MigrationResult {
  const result = TombstoneRecordSchema.safeParse(raw);
  if (!result.success) {
    return TombstoneV4MigrationResultSchema.parse({
      state: "quarantined",
      quarantine: quarantine("tombstones", sourceKey, raw, result.error, nowEpochMilliseconds),
    });
  }
  return TombstoneV4MigrationResultSchema.parse({
    state: "migrated",
    key: replicaStoreKey(result.data.namespaceKey, result.data.recordKey),
    value: result.data,
  });
}
