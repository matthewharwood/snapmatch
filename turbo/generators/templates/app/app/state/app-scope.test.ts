import { describe, expect, test } from "bun:test";

import { APP_DB_NAME } from "./db";
import { REPLICA_INVALIDATION_CHANNEL_NAME } from "./persist";

describe("app-scoped durable state channels", () => {
  test("isolates IndexedDB and replica invalidations by app identity", () => {
    expect([APP_DB_NAME, REPLICA_INVALIDATION_CHANNEL_NAME]).toEqual([
      "@snapmatch/{{name}}",
      "@snapmatch/{{name}}:idb",
    ]);
  });
});
