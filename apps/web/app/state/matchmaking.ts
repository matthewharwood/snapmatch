import { MAX_MATCHMAKING_GAMES, PlayerSessionIdSchema } from "@snapmatch/schemas";
import * as z from "zod";

const MatchmakingRotationSchema = z.strictObject({
  playerSessionId: PlayerSessionIdSchema,
  candidateCount: z.int().min(0).max(MAX_MATCHMAKING_GAMES),
  round: z.int().min(0),
});

const MatchmakingGameCountSchema = z.int().min(0);

export function canCreateMatchmakingGame(rawGameCount: unknown): boolean {
  return MatchmakingGameCountSchema.parse(rawGameCount) < MAX_MATCHMAKING_GAMES;
}

function sessionHash(playerSessionId: string): number {
  let hash = 2_166_136_261;
  for (const character of playerSessionId) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

/**
 * Each browser session starts at a stable slot and advances one slot on every
 * retry. This distributes callers without pretending the browser owns a
 * trusted global matchmaking cursor.
 */
export function rotateMatchmakingCandidates<T>(
  candidates: readonly T[],
  rawPlayerSessionId: unknown,
  rawRound: unknown,
): T[] {
  const { playerSessionId, candidateCount, round } = MatchmakingRotationSchema.parse({
    playerSessionId: rawPlayerSessionId,
    candidateCount: candidates.length,
    round: rawRound,
  });
  if (candidateCount === 0) return [];
  const start = (sessionHash(playerSessionId) + round) % candidateCount;
  return [...candidates.slice(start), ...candidates.slice(0, start)];
}
