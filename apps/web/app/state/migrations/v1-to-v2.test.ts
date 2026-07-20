import { describe, expect, test } from "bun:test";

import { migrateProgressV1toV2 } from "./v1-to-v2";

describe("migrateProgressV1toV2", () => {
  test("preserves id, score, and round", () => {
    const next = migrateProgressV1toV2({ id: "sample-1", score: 3, round: 2 });
    expect(next.id).toBe("sample-1");
    expect(next.score).toBe(3);
    expect(next.round).toBe(2);
  });

  test("defaults completed to false", () => {
    const next = migrateProgressV1toV2({ id: "x" });
    expect(next.completed).toBe(false);
  });
});
