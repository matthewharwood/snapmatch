import { describe, expect, test } from "bun:test";

import { canCreateMatchmakingGame, rotateMatchmakingCandidates } from "./matchmaking";

const PLAYER_SESSION_ID = "550e8400-e29b-41d4-a716-446655440000";

describe("matchmaking round robin", () => {
  test("keeps all eight candidates and advances one slot per round", () => {
    const candidates = Array.from({ length: 8 }, (_, index) => `game-${index + 1}`);
    const first = rotateMatchmakingCandidates(candidates, PLAYER_SESSION_ID, 0);
    const second = rotateMatchmakingCandidates(candidates, PLAYER_SESSION_ID, 1);

    expect(new Set(first)).toEqual(new Set(candidates));
    expect(second.slice(0, -1)).toEqual(first.slice(1));
    expect(second.at(-1)).toBe(first[0]);
  });

  test("returns an empty list when no pending Game can be joined", () => {
    expect(rotateMatchmakingCandidates([], PLAYER_SESSION_ID, 0)).toEqual([]);
  });

  test("rejects an unbounded ninth candidate", () => {
    const candidates = Array.from({ length: 9 }, (_, index) => `game-${index + 1}`);
    expect(() => rotateMatchmakingCandidates(candidates, PLAYER_SESSION_ID, 0)).toThrow();
  });

  test("allows at most eight official matchmaking games", () => {
    expect(canCreateMatchmakingGame(7)).toBe(true);
    expect(canCreateMatchmakingGame(8)).toBe(false);
    expect(canCreateMatchmakingGame(9)).toBe(false);
  });
});
