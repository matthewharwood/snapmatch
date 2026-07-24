import { describe, expect, test } from "bun:test";

import { elapsedQueueSeconds } from "./queue-time";

describe("elapsed queue time", () => {
  test("starts at zero and counts upward beyond sixty seconds", () => {
    expect(elapsedQueueSeconds(null, 20_000)).toBe(0);
    expect(elapsedQueueSeconds(20_000, null)).toBe(0);
    expect(elapsedQueueSeconds(20_000, 19_000)).toBe(0);
    expect(elapsedQueueSeconds(20_000, 20_999)).toBe(0);
    expect(elapsedQueueSeconds(20_000, 21_000)).toBe(1);
    expect(elapsedQueueSeconds(20_000, 81_000)).toBe(61);
  });
});
