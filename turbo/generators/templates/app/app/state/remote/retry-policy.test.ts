import { describe, expect, test } from "bun:test";

import { decideRetry, isRetryableFirestoreError } from "./retry-policy";

describe("remote retry policy", () => {
  test("is deterministic, exponential, and capped", () => {
    const first = decideRetry({
      stableKey: "command-a",
      attemptCount: 1,
      nowEpochMilliseconds: 1_000,
      notAfterEpochMilliseconds: 100_000,
    });
    expect(
      decideRetry({
        stableKey: "command-a",
        attemptCount: 1,
        nowEpochMilliseconds: 1_000,
        notAfterEpochMilliseconds: 100_000,
      }),
    ).toEqual(first);

    const later = decideRetry({
      stableKey: "command-a",
      attemptCount: 8,
      nowEpochMilliseconds: 1_000,
      notAfterEpochMilliseconds: 100_000,
    });
    expect(first.retry && later.retry && later.delayMilliseconds > first.delayMilliseconds).toBe(
      true,
    );
    expect(later.retry && later.delayMilliseconds <= 18_750).toBe(true);
  });

  test("refuses a retry that would cross notAfter", () => {
    expect(
      decideRetry({
        stableKey: "command-a",
        attemptCount: 1,
        nowEpochMilliseconds: 1_000,
        notAfterEpochMilliseconds: 1_100,
      }),
    ).toEqual({ retry: false, reason: "deadline-exhausted" });
  });

  test("retries availability failures, not authorization failures", () => {
    expect(isRetryableFirestoreError({ code: "firestore/unavailable" })).toBe(true);
    expect(isRetryableFirestoreError({ code: "permission-denied" })).toBe(false);
    expect(isRetryableFirestoreError(new Error("offline"))).toBe(false);
  });
});
