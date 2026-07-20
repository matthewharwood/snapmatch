import { type GameProgress, GameProgressSchema } from "@snapmatch/schemas";
import * as z from "zod";

// v1 progress rows had no `completed` field. v2 adds it; existing rows default to `false`.
// The integration of this transform inside `upgrade(db, 1, 2, tx)` lives in `state/db.ts`;
// this pure function is what `bun:test` exercises (the real upgrade runs in Playwright).
const GameProgressV1Schema = z.object({
  id: z.string().min(1),
  score: z.int().min(0).default(0),
  round: z.int().min(1).default(1),
});

export function migrateProgressV1toV2(old: unknown): GameProgress {
  return GameProgressSchema.parse({ ...GameProgressV1Schema.parse(old), completed: false });
}
