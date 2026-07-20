import { describe, expect, test } from "bun:test";

import { computeProjectionHash } from "./projection-hash";

const NAMESPACE = "anonymous-auth-uid-000001:main:11111111-1111-4111-8111-111111111111:lobby";
const FIRST = "70000000-0000-4000-8000-000000000001";
const SECOND = "70000000-0000-4000-8000-000000000002";

describe("projection hash contract", () => {
  test("is order-independent and normalizes duplicate pending command IDs", async () => {
    const canonical = await computeProjectionHash({
      namespaceKey: NAMESPACE,
      committedRevision: 2,
      pendingCommandIds: [FIRST, SECOND],
    });
    const reordered = await computeProjectionHash({
      namespaceKey: NAMESPACE,
      committedRevision: 2,
      pendingCommandIds: [SECOND, FIRST, SECOND],
    });
    expect(reordered).toBe(canonical);
  });

  test("binds the digest to namespace and committed revision", async () => {
    const baseline = await computeProjectionHash({
      namespaceKey: NAMESPACE,
      committedRevision: 2,
      pendingCommandIds: [FIRST],
    });
    expect(
      await computeProjectionHash({
        namespaceKey: NAMESPACE,
        committedRevision: 3,
        pendingCommandIds: [FIRST],
      }),
    ).not.toBe(baseline);
    expect(
      await computeProjectionHash({
        namespaceKey: "anonymous-auth-uid-000001:main:22222222-2222-4222-8222-222222222222:lobby",
        committedRevision: 2,
        pendingCommandIds: [FIRST],
      }),
    ).not.toBe(baseline);
  });
});
