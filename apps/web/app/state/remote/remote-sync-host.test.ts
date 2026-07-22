import { describe, expect, test } from "bun:test";
import {
  ActiveSessionPointerSchema,
  CURRENT_SCHEMA_VERSION,
  PlayerSessionSchema,
  ReplicaNamespaceSchema,
  ResolvedTimestampSchema,
} from "@snapmatch/schemas";

import {
  gameNamespaceForPointer,
  pointerForConfirmedPlayerSession,
} from "./player-pointer-transition";

const AUTH_UID = "anonymous-auth-uid-000001";
const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION_ID = "22222222-2222-4222-8222-222222222222";
const GAME_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const resolved = (epochMilliseconds: number) =>
  ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });

function pointer(gameId: string | null = null) {
  return ActiveSessionPointerSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    namespaceKey: `${AUTH_UID}:main:${SESSION_ID}:${gameId ?? "lobby"}`,
    authUid: AUTH_UID,
    worldId: "main",
    playerSessionId: SESSION_ID,
    gameId,
    tabClaimIdHash: "a".repeat(64),
    claimedAt: resolved(1_000),
    updatedAt: resolved(2_000),
  });
}

function player(state: "lobby" | "game", id = SESSION_ID) {
  return PlayerSessionSchema.parse({
    id,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    displayName: "Player One",
    state,
    currentGameId: state === "game" ? GAME_ID : null,
    gameRole: state === "game" ? "performer-left" : null,
    revision: 2,
    createdAt: resolved(1_000),
    updatedAt: resolved(3_000),
    lastSeenAt: resolved(2_000),
    leaseExpiresAt: resolved(92_000),
    expiresAt: null,
    purgeAt: resolved(3_692_000),
    mediaReadiness: "live",
  });
}

describe("authoritative PlayerSession pointer choreography", () => {
  test("switches lobby to the canonical Game namespace", () => {
    expect(pointerForConfirmedPlayerSession(pointer(), player("game"))).toMatchObject({
      namespaceKey: `${AUTH_UID}:main:${SESSION_ID}:${GAME_ID}`,
      gameId: GAME_ID,
      updatedAt: resolved(3_000),
    });
  });

  test("switches an ended Game back to the lobby namespace", () => {
    expect(pointerForConfirmedPlayerSession(pointer(GAME_ID), player("lobby"))).toMatchObject({
      namespaceKey: `${AUTH_UID}:main:${SESSION_ID}:lobby`,
      gameId: null,
      updatedAt: resolved(3_000),
    });
  });

  test("ignores another Player and an already-current namespace", () => {
    expect(
      pointerForConfirmedPlayerSession(pointer(), player("game", OTHER_SESSION_ID)),
    ).toBeNull();
    expect(pointerForConfirmedPlayerSession(pointer(), player("lobby"))).toBeNull();
  });
});

describe("strict Game namespace projection", () => {
  test("drops pointer-only fields before the confirmed Game lane starts", () => {
    expect(gameNamespaceForPointer(pointer(GAME_ID))).toEqual(
      ReplicaNamespaceSchema.parse({
        namespaceKey: `${AUTH_UID}:main:${SESSION_ID}:${GAME_ID}`,
        authUid: AUTH_UID,
        worldId: "main",
        playerSessionId: SESSION_ID,
        gameId: GAME_ID,
      }),
    );
  });

  test("keeps a lobby pointer out of the Game lane", () => {
    expect(gameNamespaceForPointer(pointer())).toBeNull();
  });
});
