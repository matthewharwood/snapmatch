import * as z from "zod";

const SlugIdSchema = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const WorldIdSchema = z.literal("main").brand<"WorldId">();
export type WorldId = z.infer<typeof WorldIdSchema>;

export const PlayerSessionIdSchema = z.uuid().brand<"PlayerSessionId">();
export type PlayerSessionId = z.infer<typeof PlayerSessionIdSchema>;

export const GameIdSchema = z.uuid().brand<"GameId">();
export type GameId = z.infer<typeof GameIdSchema>;

export const AvatarIdSchema = SlugIdSchema.brand<"AvatarId">();
export type AvatarId = z.infer<typeof AvatarIdSchema>;

export const StageIdSchema = SlugIdSchema.brand<"StageId">();
export type StageId = z.infer<typeof StageIdSchema>;

export const PromptIdSchema = SlugIdSchema.brand<"PromptId">();
export type PromptId = z.infer<typeof PromptIdSchema>;

export const VotingWindowIdSchema = z.uuid().brand<"VotingWindowId">();
export type VotingWindowId = z.infer<typeof VotingWindowIdSchema>;

export const CommandIdSchema = z.uuid().brand<"CommandId">();
export type CommandId = z.infer<typeof CommandIdSchema>;

export const MutationIdSchema = z.uuid().brand<"MutationId">();
export type MutationId = z.infer<typeof MutationIdSchema>;

export const FirebaseAuthUidSchema = z.string().min(20).max(128).brand<"FirebaseAuthUid">();
export type FirebaseAuthUid = z.infer<typeof FirebaseAuthUidSchema>;

export const MediaGrantIdSchema = z.uuid().brand<"MediaGrantId">();
export type MediaGrantId = z.infer<typeof MediaGrantIdSchema>;

export const TabClaimIdHashSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .brand<"TabClaimIdHash">();
export type TabClaimIdHash = z.infer<typeof TabClaimIdHashSchema>;

export const SchemaVersionSchema = z.int().min(1).brand<"SchemaVersion">();
export type SchemaVersion = z.infer<typeof SchemaVersionSchema>;

export const RevisionSchema = z.int().min(0).brand<"Revision">();
export type Revision = z.infer<typeof RevisionSchema>;

export const CatalogVersionSchema = z.int().min(1).brand<"CatalogVersion">();
export type CatalogVersion = z.infer<typeof CatalogVersionSchema>;

export const CURRENT_SCHEMA_VERSION = SchemaVersionSchema.parse(1);
export const MIN_SUPPORTED_SCHEMA_VERSION = SchemaVersionSchema.parse(1);
export const PURGE_DELAY_MS = 60 * 60 * 1_000;

export const EpochMillisSchema = z.int().min(0).brand<"EpochMillis">();
export type EpochMillis = z.infer<typeof EpochMillisSchema>;

export const ResolvedTimestampSchema = z
  .object({
    state: z.literal("resolved"),
    epochMilliseconds: EpochMillisSchema,
  })
  .strict();
export type ResolvedTimestamp = z.infer<typeof ResolvedTimestampSchema>;

export const PendingServerTimestampSchema = z
  .object({
    state: z.literal("pending"),
    localEstimateEpochMilliseconds: EpochMillisSchema,
  })
  .strict();
export type PendingServerTimestamp = z.infer<typeof PendingServerTimestampSchema>;

/**
 * The only timestamp representation allowed in IDB-facing contracts. Firebase
 * Timestamp, Date, and serverTimestamp sentinels are decoded outside this
 * package into one of these JSON/structured-clone-safe variants.
 */
export const IdbSafeTimestampSchema = z.discriminatedUnion("state", [
  PendingServerTimestampSchema,
  ResolvedTimestampSchema,
]);
export type IdbSafeTimestamp = z.infer<typeof IdbSafeTimestampSchema>;

/** Structural input extracted from a Firebase Timestamp at the adapter edge. */
export const FirestoreTimestampPartsSchema = z
  .object({
    seconds: z.int(),
    nanoseconds: z.int().min(0).max(999_999_999),
  })
  .strict();
export type FirestoreTimestampParts = z.infer<typeof FirestoreTimestampPartsSchema>;

/**
 * SDK-free adapter codec. Firestore stores native Timestamp values; the
 * Firebase boundary extracts these parts and commits only the resolved epoch
 * representation to IDB/Jotai. An unresolved server sentinel never decodes.
 */
export const FirestoreTimestampCodec = z.codec(
  FirestoreTimestampPartsSchema,
  ResolvedTimestampSchema,
  {
    decode: ({ seconds, nanoseconds }) => ({
      state: "resolved" as const,
      epochMilliseconds: EpochMillisSchema.parse(
        seconds * 1_000 + Math.floor(nanoseconds / 1_000_000),
      ),
    }),
    encode: ({ epochMilliseconds }) => ({
      seconds: Math.floor(epochMilliseconds / 1_000),
      nanoseconds: (epochMilliseconds % 1_000) * 1_000_000,
    }),
  },
);

export function decodeFirestoreTimestamp(rawTimestampParts: unknown): ResolvedTimestamp {
  return z.decode(FirestoreTimestampCodec, FirestoreTimestampPartsSchema.parse(rawTimestampParts));
}

export function encodeFirestoreTimestamp(
  resolvedTimestamp: ResolvedTimestamp,
): FirestoreTimestampParts {
  return z.encode(FirestoreTimestampCodec, resolvedTimestamp);
}

export const VersionQuarantineReasonSchema = z.enum([
  "invalid-envelope",
  "unsupported-old-version",
  "unsupported-future-version",
  "invalid-payload",
]);
export type VersionQuarantineReason = z.infer<typeof VersionQuarantineReasonSchema>;

export const VersionQuarantineSchema = z
  .object({
    state: z.literal("quarantined"),
    reason: VersionQuarantineReasonSchema,
    observedSchemaVersion: z.int().nullable(),
    minimumSupportedSchemaVersion: SchemaVersionSchema,
    currentSchemaVersion: SchemaVersionSchema,
    raw: z.unknown(),
  })
  .strict();
export type VersionQuarantine = z.infer<typeof VersionQuarantineSchema>;

export const CompatibleVersionedValueSchema = z
  .object({
    state: z.literal("compatible"),
    schemaVersion: SchemaVersionSchema,
    value: z.unknown(),
  })
  .strict();
export type CompatibleVersionedValue = z.infer<typeof CompatibleVersionedValueSchema>;

export const VersionedDecodeResultSchema = z.discriminatedUnion("state", [
  CompatibleVersionedValueSchema,
  VersionQuarantineSchema,
]);
export type VersionedDecodeResult = z.infer<typeof VersionedDecodeResultSchema>;

const VersionProbeSchema = z.object({ schemaVersion: z.int() }).passthrough();

function quarantine(
  raw: unknown,
  reason: VersionQuarantineReason,
  observedSchemaVersion: number | null,
): VersionQuarantine {
  return VersionQuarantineSchema.parse({
    state: "quarantined",
    reason,
    observedSchemaVersion,
    minimumSupportedSchemaVersion: MIN_SUPPORTED_SCHEMA_VERSION,
    currentSchemaVersion: CURRENT_SCHEMA_VERSION,
    raw,
  });
}

export function decodeVersionedValue(schema: z.ZodType, raw: unknown): VersionedDecodeResult {
  const versionProbe = VersionProbeSchema.safeParse(raw);
  if (!versionProbe.success) {
    return quarantine(raw, "invalid-envelope", null);
  }

  const observedSchemaVersion = versionProbe.data.schemaVersion;
  if (observedSchemaVersion < MIN_SUPPORTED_SCHEMA_VERSION) {
    return quarantine(raw, "unsupported-old-version", observedSchemaVersion);
  }
  if (observedSchemaVersion > CURRENT_SCHEMA_VERSION) {
    return quarantine(raw, "unsupported-future-version", observedSchemaVersion);
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return quarantine(raw, "invalid-payload", observedSchemaVersion);
  }

  return CompatibleVersionedValueSchema.parse({
    state: "compatible",
    schemaVersion: observedSchemaVersion,
    value: parsed.data,
  });
}

export function worldPath(worldId: WorldId): string {
  return `worlds/${worldId}`;
}

export function playerSessionPath(worldId: WorldId, playerSessionId: PlayerSessionId): string {
  return `${worldPath(worldId)}/players/${playerSessionId}`;
}

export function sessionBindingPath(worldId: WorldId, playerSessionId: PlayerSessionId): string {
  return `${worldPath(worldId)}/sessionBindings/${playerSessionId}`;
}

export function gamePath(worldId: WorldId, gameId: GameId): string {
  return `${worldPath(worldId)}/games/${gameId}`;
}

export function participantPath(
  worldId: WorldId,
  gameId: GameId,
  playerSessionId: PlayerSessionId,
): string {
  return `${gamePath(worldId, gameId)}/participants/${playerSessionId}`;
}

export function votePath(
  worldId: WorldId,
  gameId: GameId,
  playerSessionId: PlayerSessionId,
): string {
  return `${gamePath(worldId, gameId)}/votes/${playerSessionId}`;
}

export function commandPath(worldId: WorldId, gameId: GameId, commandId: CommandId): string {
  return `${gamePath(worldId, gameId)}/commands/${commandId}`;
}

export function receiptPath(worldId: WorldId, gameId: GameId, commandId: CommandId): string {
  return `${gamePath(worldId, gameId)}/receipts/${commandId}`;
}

export function sessionCommandPath(
  worldId: WorldId,
  playerSessionId: PlayerSessionId,
  commandId: CommandId,
): string {
  return `${sessionBindingPath(worldId, playerSessionId)}/commands/${commandId}`;
}

export function sessionReceiptPath(
  worldId: WorldId,
  playerSessionId: PlayerSessionId,
  commandId: CommandId,
): string {
  return `${sessionBindingPath(worldId, playerSessionId)}/receipts/${commandId}`;
}

export function avatarPath(worldId: WorldId, avatarId: AvatarId): string {
  return `${worldPath(worldId)}/avatars/${avatarId}`;
}

export function stagePath(worldId: WorldId, stageId: StageId): string {
  return `${worldPath(worldId)}/stages/${stageId}`;
}

export function promptPath(worldId: WorldId, promptId: PromptId): string {
  return `${worldPath(worldId)}/prompts/${promptId}`;
}
