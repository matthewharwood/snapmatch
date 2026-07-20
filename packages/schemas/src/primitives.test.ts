import { describe, expect, test } from "bun:test";
import * as z from "zod";

import {
  CommandIdSchema,
  CURRENT_SCHEMA_VERSION,
  commandPath,
  decodeFirestoreTimestamp,
  decodeVersionedValue,
  encodeFirestoreTimestamp,
  GameIdSchema,
  gamePath,
  IdbSafeTimestampSchema,
  PlayerSessionIdSchema,
  participantPath,
  playerSessionPath,
  receiptPath,
  sessionBindingPath,
  sessionCommandPath,
  sessionReceiptPath,
  votePath,
  WorldIdSchema,
  worldPath,
} from "./primitives";
import { GAME_ID, LEFT_SESSION_ID, resolvedAt, WORLD_ID } from "./test-fixtures";

describe("identifier and path contracts", () => {
  test("fixes the MVP World and keeps UUID identities nominal", () => {
    expect(String(WorldIdSchema.parse("main"))).toBe("main");
    expect(WorldIdSchema.safeParse("public").success).toBe(false);
    expect(PlayerSessionIdSchema.safeParse(LEFT_SESSION_ID).success).toBe(true);
    expect(GameIdSchema.safeParse("friendly-code").success).toBe(false);
  });

  test("builds sibling World and bounded Game-child paths", () => {
    const worldId = WorldIdSchema.parse(WORLD_ID);
    const sessionId = PlayerSessionIdSchema.parse(LEFT_SESSION_ID);
    const gameId = GameIdSchema.parse(GAME_ID);
    const commandId = CommandIdSchema.parse("cccccccc-cccc-4ccc-8ccc-cccccccccccc");
    expect(worldPath(worldId)).toBe("worlds/main");
    expect(playerSessionPath(worldId, sessionId)).toBe(`worlds/main/players/${LEFT_SESSION_ID}`);
    expect(sessionBindingPath(worldId, sessionId)).toBe(
      `worlds/main/sessionBindings/${LEFT_SESSION_ID}`,
    );
    expect(gamePath(worldId, gameId)).toBe(`worlds/main/games/${GAME_ID}`);
    expect(participantPath(worldId, gameId, sessionId)).toEndWith(
      `/participants/${LEFT_SESSION_ID}`,
    );
    expect(votePath(worldId, gameId, sessionId)).toEndWith(`/votes/${LEFT_SESSION_ID}`);
    expect(commandPath(worldId, gameId, commandId)).toEndWith(`/commands/${commandId}`);
    expect(receiptPath(worldId, gameId, commandId)).toEndWith(`/receipts/${commandId}`);
    expect(sessionCommandPath(worldId, sessionId, commandId)).toContain("/sessionBindings/");
    expect(sessionReceiptPath(worldId, sessionId, commandId)).toEndWith(`/receipts/${commandId}`);
  });
});

describe("timestamp boundary", () => {
  test("round-trips structural Firebase Timestamp parts without importing Firebase", () => {
    const decoded = decodeFirestoreTimestamp({
      seconds: 1_234,
      nanoseconds: 567_000_000,
    });
    expect(decoded).toEqual(resolvedAt(1_234_567));
    expect(encodeFirestoreTimestamp(decoded)).toEqual({
      seconds: 1_234,
      nanoseconds: 567_000_000,
    });
  });

  test("makes unresolved server time explicit and rejects native objects", () => {
    expect(
      IdbSafeTimestampSchema.parse({
        state: "pending",
        localEstimateEpochMilliseconds: 50,
      }).state,
    ).toBe("pending");
    expect(IdbSafeTimestampSchema.safeParse(new Date()).success).toBe(false);
    expect(() => decodeFirestoreTimestamp(null)).toThrow();
  });
});

describe("version compatibility", () => {
  const VersionedSchema = z
    .object({ schemaVersion: z.literal(CURRENT_SCHEMA_VERSION), value: z.string() })
    .strict();

  test("accepts the supported version and quarantines invalid or future data", () => {
    expect(
      decodeVersionedValue(VersionedSchema, {
        schemaVersion: 1,
        value: "safe",
      }).state,
    ).toBe("compatible");
    expect(
      decodeVersionedValue(VersionedSchema, {
        schemaVersion: 2,
        value: "future",
      }),
    ).toMatchObject({
      state: "quarantined",
      reason: "unsupported-future-version",
      observedSchemaVersion: 2,
    });
    expect(decodeVersionedValue(VersionedSchema, { schemaVersion: 1 })).toMatchObject({
      state: "quarantined",
      reason: "invalid-payload",
    });
    expect(decodeVersionedValue(VersionedSchema, null)).toMatchObject({
      state: "quarantined",
      reason: "invalid-envelope",
    });
  });
});
