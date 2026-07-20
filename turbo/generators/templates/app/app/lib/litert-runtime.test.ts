import { describe, expect, test } from "bun:test";

import { buildLiteRtWasmPath, LiteRtRuntimeOptionsSchema } from "./litert-runtime";

describe("LiteRT.js runtime", () => {
  test("builds a root-deploy Wasm path", () => {
    expect(buildLiteRtWasmPath("/")).toBe("/litert/wasm/");
  });

  test("builds a GitHub project-pages Wasm path", () => {
    expect(buildLiteRtWasmPath("/snapmatch")).toBe("/snapmatch/litert/wasm/");
  });

  test("rejects mutually exclusive Wasm variants", () => {
    expect(LiteRtRuntimeOptionsSchema.safeParse({ jspi: true, threads: true }).success).toBe(false);
  });
});
