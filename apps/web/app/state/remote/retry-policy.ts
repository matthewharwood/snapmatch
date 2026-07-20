import * as z from "zod";

const RetryInputSchema = z
  .object({
    stableKey: z.string().min(1),
    attemptCount: z.int().min(1),
    nowEpochMilliseconds: z.int().min(0),
    notAfterEpochMilliseconds: z.int().min(0),
  })
  .strict();

export const RetryDecisionSchema = z.discriminatedUnion("retry", [
  z.object({ retry: z.literal(false), reason: z.literal("deadline-exhausted") }).strict(),
  z
    .object({
      retry: z.literal(true),
      delayMilliseconds: z.int().min(1),
      nextAttemptEpochMilliseconds: z.int().min(0),
    })
    .strict(),
]);
export type RetryDecision = z.infer<typeof RetryDecisionSchema>;

const RETRYABLE_CODES = new Set([
  "aborted",
  "cancelled",
  "deadline-exceeded",
  "internal",
  "resource-exhausted",
  "unavailable",
  "unknown",
]);

function stableFraction(value: string): number {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0) / 0xffff_ffff;
}

/** Deterministic exponential backoff, bounded by the command's logical deadline. */
export function decideRetry(rawInput: unknown): RetryDecision {
  const input = RetryInputSchema.parse(rawInput);
  const exponential = Math.min(15_000, 250 * 2 ** Math.min(10, input.attemptCount - 1));
  const jitter = 0.75 + stableFraction(`${input.stableKey}:${input.attemptCount}`) * 0.5;
  const delayMilliseconds = Math.max(1, Math.round(exponential * jitter));
  const nextAttemptEpochMilliseconds = input.nowEpochMilliseconds + delayMilliseconds;
  if (nextAttemptEpochMilliseconds >= input.notAfterEpochMilliseconds) {
    return { retry: false, reason: "deadline-exhausted" };
  }
  return RetryDecisionSchema.parse({
    retry: true,
    delayMilliseconds,
    nextAttemptEpochMilliseconds,
  });
}

export function isRetryableFirestoreError(error: unknown): boolean {
  if (error === null || typeof error !== "object" || !("code" in error)) return false;
  const rawCode = String(error.code);
  const code = rawCode.startsWith("firestore/") ? rawCode.slice("firestore/".length) : rawCode;
  return RETRYABLE_CODES.has(code);
}
