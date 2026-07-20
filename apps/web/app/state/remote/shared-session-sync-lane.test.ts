import { describe, expect, test } from "bun:test";
import { ReplicaNamespaceSchema } from "@snapmatch/schemas";

import { createSharedSessionSyncLane } from "./shared-session-sync-lane";

const AUTH_UID = "anonymous-auth-uid-000001";
const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION_ID = "22222222-2222-4222-8222-222222222222";

function namespace(playerSessionId = SESSION_ID) {
  return ReplicaNamespaceSchema.parse({
    namespaceKey: `${AUTH_UID}:main:${playerSessionId}:lobby`,
    authUid: AUTH_UID,
    worldId: "main",
    playerSessionId,
    gameId: null,
  });
}

function harness() {
  const events: string[] = [];
  const lane = createSharedSessionSyncLane({
    async start(next) {
      events.push(`start:${next.playerSessionId}`);
    },
    async stop() {
      events.push("stop");
    },
    wake() {
      events.push("wake");
    },
  });
  return { events, lane };
}

describe("shared serialized session sync lane", () => {
  test("deduplicates host hydration and runtime ownership of the same namespace", async () => {
    const { events, lane } = harness();

    await lane.setHostNamespace(namespace());
    await lane.runtimePort.start(namespace());
    lane.runtimePort.wake();

    expect(events).toEqual([`start:${SESSION_ID}`, "wake"]);
  });

  test("lets a runtime stop remain a hard barrier over a hydrated host pointer", async () => {
    const { events, lane } = harness();

    await lane.setHostNamespace(namespace());
    await lane.runtimePort.start(namespace());
    await lane.runtimePort.stop();
    lane.runtimePort.wake();

    expect(events).toEqual([`start:${SESSION_ID}`, "stop"]);
  });

  test("releases stale runtime ownership when a different durable session becomes active", async () => {
    const { events, lane } = harness();

    await lane.runtimePort.start(namespace());
    await lane.runtimePort.stop();
    await lane.setHostNamespace(namespace(OTHER_SESSION_ID));

    expect(events).toEqual([`start:${SESSION_ID}`, "stop", `start:${OTHER_SESSION_ID}`]);
  });

  test("suspends every owner and rejects game namespaces", async () => {
    const { events, lane } = harness();

    await lane.runtimePort.start(namespace());
    await lane.suspend();

    expect(events).toEqual([`start:${SESSION_ID}`, "stop"]);
    expect(() =>
      lane.runtimePort.start(
        ReplicaNamespaceSchema.parse({
          ...namespace(),
          namespaceKey: `${AUTH_UID}:main:${SESSION_ID}:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
          gameId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        }),
      ),
    ).toThrow("only a lobby namespace");
  });
});
