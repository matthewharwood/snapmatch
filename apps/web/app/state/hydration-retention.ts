import {
  EpochMillisSchema,
  OutboxEntrySchema,
  RecoveryRecordSchema,
  ReplicaNamespaceKeySchema,
  TombstoneRecordSchema,
} from "@snapmatch/schemas";
import * as z from "zod";

import { ReplicaStoreKeySchema, StoredReceiptSchema } from "./storage-schema";

const CommandStoreKeySchema = z.tuple([ReplicaNamespaceKeySchema, z.uuid()]);

const HydrationEvidenceRowsSchema = z
  .object({
    outbox: z.array(z.object({ key: CommandStoreKeySchema, value: OutboxEntrySchema }).strict()),
    receipts: z.array(
      z.object({ key: CommandStoreKeySchema, value: StoredReceiptSchema }).strict(),
    ),
    tombstones: z.array(
      z.object({ key: ReplicaStoreKeySchema, value: TombstoneRecordSchema }).strict(),
    ),
    recovery: z.array(
      z.object({ key: z.int().nonnegative(), value: RecoveryRecordSchema }).strict(),
    ),
  })
  .strict();
export type HydrationEvidenceRows = z.infer<typeof HydrationEvidenceRowsSchema>;

export const ExpiredHydrationEvidenceRowSchema = z.discriminatedUnion("store", [
  z
    .object({ store: z.literal("outbox"), key: CommandStoreKeySchema, value: OutboxEntrySchema })
    .strict(),
  z
    .object({
      store: z.literal("receipts"),
      key: CommandStoreKeySchema,
      value: StoredReceiptSchema,
    })
    .strict(),
  z
    .object({
      store: z.literal("tombstones"),
      key: ReplicaStoreKeySchema,
      value: TombstoneRecordSchema,
    })
    .strict(),
  z
    .object({
      store: z.literal("recovery"),
      key: z.int().nonnegative(),
      value: RecoveryRecordSchema,
    })
    .strict(),
]);
export type ExpiredHydrationEvidenceRow = z.infer<typeof ExpiredHydrationEvidenceRowSchema>;

export const HydrationEvidencePartitionSchema = z
  .object({
    retained: HydrationEvidenceRowsSchema,
    expired: z.array(ExpiredHydrationEvidenceRowSchema),
  })
  .strict();
export type HydrationEvidencePartition = z.infer<typeof HydrationEvidencePartitionSchema>;

function outboxExpired(
  value: z.infer<typeof OutboxEntrySchema>,
  nowEpochMilliseconds: number,
): boolean {
  if (value.status === "dead-letter") {
    return value.retainUntil.epochMilliseconds <= nowEpochMilliseconds;
  }
  if (value.status === "acknowledged" || value.status === "rejected") {
    return value.receipt.purgeAt.epochMilliseconds <= nowEpochMilliseconds;
  }
  if (value.status === "quarantined") {
    return value.command.purgeAt.epochMilliseconds <= nowEpochMilliseconds;
  }
  return false;
}

/** Pure retention partition run after Zod hydration parsing and before Jotai publication. */
export function partitionHydrationEvidence(
  rawRows: unknown,
  rawNowEpochMilliseconds: unknown,
): HydrationEvidencePartition {
  const rows = HydrationEvidenceRowsSchema.parse(rawRows);
  const nowEpochMilliseconds = EpochMillisSchema.parse(rawNowEpochMilliseconds);
  const expired: ExpiredHydrationEvidenceRow[] = [];
  const retained: HydrationEvidenceRows = {
    outbox: [],
    receipts: [],
    tombstones: [],
    recovery: [],
  };

  for (const row of rows.outbox) {
    if (outboxExpired(row.value, nowEpochMilliseconds)) {
      expired.push({ store: "outbox", key: row.key, value: row.value });
    } else retained.outbox.push(row);
  }
  for (const row of rows.receipts) {
    if (row.value.receipt.purgeAt.epochMilliseconds <= nowEpochMilliseconds) {
      expired.push({ store: "receipts", key: row.key, value: row.value });
    } else retained.receipts.push(row);
  }
  for (const row of rows.tombstones) {
    if (row.value.retainUntil.epochMilliseconds <= nowEpochMilliseconds) {
      expired.push({ store: "tombstones", key: row.key, value: row.value });
    } else retained.tombstones.push(row);
  }
  for (const row of rows.recovery) {
    if (row.value.retainUntil.epochMilliseconds <= nowEpochMilliseconds) {
      expired.push({ store: "recovery", key: row.key, value: row.value });
    } else retained.recovery.push(row);
  }

  return HydrationEvidencePartitionSchema.parse({ retained, expired });
}
