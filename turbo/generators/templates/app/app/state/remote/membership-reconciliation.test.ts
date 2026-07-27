import { describe, expect, test } from "bun:test";
import {
  ActiveSessionPointerSchema,
  CURRENT_SCHEMA_VERSION,
  GameIdSchema,
  GameSchema,
  PlayerSessionSchema,
  ResolvedTimestampSchema,
} from "@snapmatch/schemas";

import {
  decideMembershipForDesiredGame,
  shouldReconcileLobbyMembership,
} from "./membership-reconciliation";

const AUTH_UID = "anonymous-auth-uid-000001";
const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const GAME_A = GameIdSchema.parse("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
const GAME_B = GameIdSchema.parse("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");

const at = (epochMilliseconds: number) =>
  ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });

function pointer(gameId: string | null) {
  return ActiveSessionPointerSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    namespaceKey: `${AUTH_UID}:main:${SESSION_ID}:${gameId ?? "lobby"}`,
    authUid: AUTH_UID,
    worldId: "main",
    playerSessionId: SESSION_ID,
    gameId,
    tabClaimIdHash: "a".repeat(64),
    claimedAt: at(1_000),
    updatedAt: at(2_000),
  });
}

function player(state: "lobby" | "game") {
  return PlayerSessionSchema.parse({
    id: SESSION_ID,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    displayName: "PLAYER.11111",
    state,
    currentGameId: state === "game" ? GAME_A : null,
    gameRole: state === "game" ? "performer-left" : null,
    revision: 2,
    createdAt: at(1_000),
    updatedAt: at(2_000),
    lastSeenAt: at(2_000),
    leaseExpiresAt: at(92_000),
    expiresAt: null,
    purgeAt: at(3_692_000),
    mediaReadiness: "permission-needed",
  });
}

function game() {
  return GameSchema.parse({
    id: GAME_A,
    worldId: "main",
    schemaVersion: CURRENT_SCHEMA_VERSION,
    revision: 3,
    createdBySessionId: SESSION_ID,
    coordinatorSessionId: SESSION_ID,
    leftPerformerSessionId: SESSION_ID,
    rightPerformerSessionId: null,
    participantCount: 1,
    audienceCount: 0,
    catalogVersion: 1,
    status: "pending",
    phase: null,
    preparationStartedAt: null,
    preparationEndsAt: null,
    phaseStartedAt: null,
    phaseEndsAt: null,
    currentTurn: "none",
    rosterLockedAt: null,
    matchupSnapshot: null,
    mediaPolicy: null,
    report: null,
    createdAt: at(1_000),
    pendingEndsAt: at(61_000),
    updatedAt: at(2_000),
    endedAt: null,
    returnToLobbyAt: null,
    expiresAt: null,
    purgeAt: at(3_661_000),
    endReason: null,
    lastAcceptedCommandId: null,
  });
}

describe("route-to-membership reconciliation", () => {
  test("does not mistake an intentional forward navigation for History Back", () => {
    expect(shouldReconcileLobbyMembership(true, true)).toBe(false);
    expect(shouldReconcileLobbyMembership(true, false)).toBe(true);
    expect(shouldReconcileLobbyMembership(false, false)).toBe(false);
  });

  test("keeps a confirmed lobby ready for Home or a requested room", () => {
    expect(decideMembershipForDesiredGame(pointer(null), player("lobby"), null, null).state).toBe(
      "ready-lobby",
    );
    expect(
      decideMembershipForDesiredGame(pointer(null), player("lobby"), null, GAME_B),
    ).toMatchObject({ state: "join-game", gameId: GAME_B });
  });

  test("resumes the current room but leaves it before Home or another room", () => {
    expect(
      decideMembershipForDesiredGame(pointer(GAME_A), player("game"), game(), GAME_A),
    ).toMatchObject({ state: "ready-game", gameId: GAME_A });
    expect(
      decideMembershipForDesiredGame(pointer(GAME_A), player("game"), game(), null),
    ).toMatchObject({
      state: "leave-game",
      gameId: GAME_A,
      expectedGameRevision: 3,
    });
    expect(
      decideMembershipForDesiredGame(pointer(GAME_A), player("game"), game(), GAME_B),
    ).toMatchObject({ state: "leave-game", gameId: GAME_A });
  });

  test("waits through pointer handoff and terminal Game reconciliation", () => {
    expect(decideMembershipForDesiredGame(pointer(null), player("game"), game(), null).state).toBe(
      "wait",
    );
    expect(
      decideMembershipForDesiredGame(
        pointer(GAME_A),
        player("game"),
        GameSchema.parse({
          ...game(),
          endedAt: at(5_000),
          returnToLobbyAt: at(5_000),
          expiresAt: at(5_000),
          purgeAt: at(3_605_000),
          endReason: "creator-left",
        }),
        null,
      ).state,
    ).toBe("wait");
  });

  test("does not queue a second leave while an accepted receipt awaits lobby handoff", () => {
    expect(
      decideMembershipForDesiredGame(pointer(GAME_A), player("game"), game(), null, GAME_A),
    ).toMatchObject({ state: "await-lobby", gameId: GAME_A });
  });
});
