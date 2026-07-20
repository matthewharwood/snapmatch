import { describe, expect, test } from "bun:test";
import {
  CommittedReplicaRecordSchema,
  CURRENT_SCHEMA_VERSION,
  DEFAULT_WORLD,
  type ReplicaNamespace,
  ReplicaNamespaceSchema,
  ResolvedTimestampSchema,
  TombstoneRecordSchema,
} from "@snapmatch/schemas";

import { migrateReplicaRecordV3ToV4, migrateTombstoneV3ToV4 } from "./v3-to-v4";

const AUTH_UID = "anonymous-auth-uid-000001";
const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const GAME_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PLAYER_PATH = `worlds/main/players/${SESSION_ID}`;

function at(epochMilliseconds: number) {
  return ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });
}

function namespace(gameId: string | null = null): ReplicaNamespace {
  return ReplicaNamespaceSchema.parse({
    namespaceKey: `${AUTH_UID}:main:${SESSION_ID}:${gameId ?? "lobby"}`,
    authUid: AUTH_UID,
    worldId: "main",
    playerSessionId: SESSION_ID,
    gameId,
  });
}

function worldRecord(gameId: string | null = null) {
  return CommittedReplicaRecordSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ...namespace(gameId),
    recordKey: "worlds/main",
    entityId: "main",
    entityType: "world",
    committedRevision: null,
    committedAt: at(2_000),
    expiresAt: null,
    value: { ...DEFAULT_WORLD, updatedAt: at(2_000) },
  });
}

function playerTombstone(gameId: string | null = null) {
  return TombstoneRecordSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ...namespace(gameId),
    recordKey: PLAYER_PATH,
    entityType: "player-session",
    entityId: SESSION_ID,
    revision: 3,
    deletedAt: at(3_000),
    retainUntil: at(63_000),
  });
}

describe("v3 to v4 compound-key migration", () => {
  test("rekeys matching Firestore paths independently for lobby and Game lanes", () => {
    const lobby = migrateReplicaRecordV3ToV4(worldRecord(), "worlds/main", 4_000);
    const game = migrateReplicaRecordV3ToV4(worldRecord(GAME_ID), "worlds/main", 4_000);

    expect(lobby.state).toBe("migrated");
    expect(game.state).toBe("migrated");
    if (lobby.state === "migrated" && game.state === "migrated") {
      expect(lobby.key).not.toEqual(game.key);
      expect(lobby.key[1]).toBe(game.key[1]);
    }
  });

  test("uses the same compound identity for tombstones", () => {
    const lobby = migrateTombstoneV3ToV4(playerTombstone(), PLAYER_PATH, 4_000);
    const game = migrateTombstoneV3ToV4(playerTombstone(GAME_ID), PLAYER_PATH, 4_000);

    expect(lobby.state).toBe("migrated");
    expect(game.state).toBe("migrated");
    if (lobby.state === "migrated" && game.state === "migrated") {
      expect(lobby.key).not.toEqual(game.key);
      expect(lobby.key[1]).toBe(game.key[1]);
    }
  });

  test("quarantines an invalid v3 row with its source key and namespace evidence", () => {
    const invalid = { ...worldRecord(), recordKey: "worlds/not-main" };
    const result = migrateReplicaRecordV3ToV4(invalid, "worlds/not-main", 4_000);

    expect(result.state).toBe("quarantined");
    if (result.state === "quarantined") {
      expect(result.quarantine.sourceStore).toBe("replicaRecords");
      expect(result.quarantine.sourceKey).toBe("worlds/not-main");
      expect(result.quarantine.namespace?.namespaceKey).toBe(namespace().namespaceKey);
    }
  });

  test("does not attach a malformed namespace to quarantine evidence", () => {
    const invalid = {
      ...worldRecord(),
      namespaceKey: `${AUTH_UID}:main:${SESSION_ID}:${GAME_ID}`,
    };
    const result = migrateReplicaRecordV3ToV4(invalid, "worlds/main", 4_000);

    expect(result.state).toBe("quarantined");
    if (result.state === "quarantined") expect(result.quarantine.namespace).toBeNull();
  });
});
