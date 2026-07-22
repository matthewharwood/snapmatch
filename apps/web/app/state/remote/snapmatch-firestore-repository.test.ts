import { describe, expect, test } from "bun:test";
import {
  CommandReceiptSchema,
  CURRENT_SCHEMA_VERSION,
  ProjectionCheckpointSchema,
  PURGE_DELAY_MS,
  type RemoteCommand,
  RemoteCommandSchema,
  ReplicaNamespaceSchema,
  ResolvedTimestampSchema,
  WorldSchema,
} from "@snapmatch/schemas";

import {
  COORDINATOR_COMMAND_PAGE_SIZE,
  type CoordinatorCommandPageEntry,
  createDeferredListener,
  reconcileProjectionCheckpoint,
  subscribeCoordinatorCommandPageDrain,
  toReplicaUpsert,
} from "./snapmatch-firestore-repository";

describe("deferred listener lifecycle", () => {
  test("starts once after confirmation and cannot restart after stop", () => {
    let subscribeCount = 0;
    let unsubscribeCount = 0;
    const listener = createDeferredListener(() => {
      subscribeCount += 1;
      return () => {
        unsubscribeCount += 1;
      };
    });

    expect(subscribeCount).toBe(0);
    listener.start();
    listener.start();
    expect(subscribeCount).toBe(1);
    listener.stop();
    listener.stop();
    listener.start();
    expect(unsubscribeCount).toBe(1);
    expect(subscribeCount).toBe(1);
  });

  test("stopping before confirmation prevents a late listener", () => {
    let subscribeCount = 0;
    const listener = createDeferredListener(() => {
      subscribeCount += 1;
      return () => undefined;
    });

    listener.stop();
    listener.start();
    expect(subscribeCount).toBe(0);
  });
});

const resolved = (epochMilliseconds: number) =>
  ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });

const namespace = ReplicaNamespaceSchema.parse({
  namespaceKey: "anonymous-auth-uid-000001:main:11111111-1111-4111-8111-111111111111:lobby",
  authUid: "anonymous-auth-uid-000001",
  worldId: "main",
  playerSessionId: "11111111-1111-4111-8111-111111111111",
  gameId: null,
});

describe("Snapmatch Firestore repository mapping", () => {
  test("wraps a parsed server value in its Auth/session namespace", () => {
    const world = WorldSchema.parse({
      id: "main",
      schemaVersion: CURRENT_SCHEMA_VERSION,
      status: "open",
      publishedCatalogVersion: 1,
      policyVersion: 1,
      createdAt: resolved(1_000),
      updatedAt: resolved(2_000),
    });
    const event = toReplicaUpsert(namespace, "worlds/main", "world", world);
    expect(event.kind).toBe("upsert");
    if (event.kind !== "upsert") throw new Error("Expected an upsert event");
    expect(event.record).toMatchObject({
      namespaceKey: namespace.namespaceKey,
      entityType: "world",
      entityId: "main",
      recordKey: "worlds/main",
      committedRevision: null,
      committedAt: resolved(2_000),
    });
  });

  test("rejects an invalid remote value before it can become a replica event", () => {
    expect(() =>
      toReplicaUpsert(namespace, "worlds/main", "world", {
        id: "main",
        schemaVersion: 99,
      }),
    ).toThrow();
  });

  test("removes only the exactly acknowledged command from the projection checkpoint", async () => {
    const commandId = "70000000-0000-4000-8000-000000000001";
    const otherCommandId = "70000000-0000-4000-8000-000000000002";
    const checkpoint = ProjectionCheckpointSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      ...namespace,
      committedRevision: 2,
      pendingCommandIds: [commandId, otherCommandId],
      projectionHash: "0".repeat(64),
      updatedAt: resolved(2_000),
    });
    const receipt = CommandReceiptSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      commandId,
      actorSessionId: namespace.playerSessionId,
      targetType: "session",
      targetId: namespace.playerSessionId,
      commandKind: "heartbeat",
      payloadHash: "a".repeat(64),
      acceptedRevision: null,
      expiresAt: resolved(60_000),
      purgeAt: resolved(60_000 + PURGE_DELAY_MS),
      outcome: "accepted",
      acceptedAt: resolved(3_000),
    });

    const reconciled = await reconcileProjectionCheckpoint(checkpoint, receipt, resolved(3_000));

    expect(reconciled).toMatchObject({
      committedRevision: 2,
      pendingCommandIds: [otherCommandId],
      updatedAt: resolved(3_000),
    });
    expect(reconciled?.projectionHash).not.toBe(checkpoint.projectionHash);
  });
});

type FakePageListener = {
  active: boolean;
  after: number | null;
  onPage: (entries: readonly CoordinatorCommandPageEntry<number>[]) => void;
};

class FakeCoordinatorCommandPages {
  readonly commands: RemoteCommand[] = [];
  readonly listeners = new Map<number, FakePageListener>();
  unsubscribeCount = 0;
  #nextListenerId = 0;

  readonly subscribePage = (
    after: number | null,
    onPage: (entries: readonly CoordinatorCommandPageEntry<number>[]) => void,
    _onError: (error: Error) => void,
  ) => {
    const listenerId = this.#nextListenerId;
    this.#nextListenerId += 1;
    this.listeners.set(listenerId, { active: true, after, onPage });
    return () => {
      const listener = this.listeners.get(listenerId);
      if (listener === undefined || !listener.active) return;
      listener.active = false;
      this.unsubscribeCount += 1;
    };
  };

  append(commands: readonly RemoteCommand[]): void {
    this.commands.push(...commands);
  }

  activeListenerId(): number {
    const active = [...this.listeners].filter(([, listener]) => listener.active);
    if (active.length !== 1)
      throw new Error(`Expected one active page listener, got ${active.length}`);
    const listenerId = active[0]?.[0];
    if (listenerId === undefined) throw new Error("Missing active page listener");
    return listenerId;
  }

  activeAfter(): number | null {
    const listener = this.listeners.get(this.activeListenerId());
    if (listener === undefined) throw new Error("Missing active page listener");
    return listener.after;
  }

  activeCount(): number {
    return [...this.listeners.values()].filter((listener) => listener.active).length;
  }

  emitActive(): number {
    const listenerId = this.activeListenerId();
    this.emit(listenerId);
    return listenerId;
  }

  emit(listenerId: number): void {
    const listener = this.listeners.get(listenerId);
    if (listener === undefined) throw new Error(`Unknown page listener ${listenerId}`);
    const start = (listener.after ?? -1) + 1;
    listener.onPage(
      this.commands.slice(start, start + COORDINATOR_COMMAND_PAGE_SIZE).map((command, offset) => ({
        cursor: start + offset,
        documentId: command.commandId,
        command,
      })),
    );
  }
}

function makeRemoteCommand(index: number): RemoteCommand {
  const clientCreatedAt = 1_000 + index;
  const notAfter = clientCreatedAt + 60_000;
  return RemoteCommandSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId: `70000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    actorSessionId: namespace.playerSessionId,
    worldId: namespace.worldId,
    targetType: "game",
    targetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    gameId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    expectedGameRevision: index,
    expectedGameStatus: "pending",
    expectedGamePhase: null,
    payloadHash: index.toString(16).padStart(64, "0"),
    clientCreatedAt: resolved(clientCreatedAt),
    submittedAt: resolved(clientCreatedAt + 1),
    notAfter: resolved(notAfter),
    expiresAt: resolved(notAfter),
    purgeAt: resolved(notAfter + PURGE_DELAY_MS),
    kind: "set-ready",
    payload: {
      ready: true,
      mediaConsent: {
        camera: "unknown",
        microphone: "unknown",
        audienceReactionOptIn: false,
      },
    },
  });
}

function commandRange(start: number, count: number): RemoteCommand[] {
  return Array.from({ length: count }, (_, offset) => makeRemoteCommand(start + offset));
}

function startFakeDrain(
  source: FakeCoordinatorCommandPages,
  received: RemoteCommand[],
  errors: Error[],
) {
  return subscribeCoordinatorCommandPageDrain({
    subscribePage: source.subscribePage,
    onCommands: (commands) => received.push(...commands),
    onError: (error) => errors.push(error),
  });
}

describe("coordinator command page drain", () => {
  test("drains a burst beyond 50 in server order without stale-listener duplicates", () => {
    const source = new FakeCoordinatorCommandPages();
    const received: RemoteCommand[] = [];
    const errors: Error[] = [];
    source.append(commandRange(0, 30));
    const stop = startFakeDrain(source, received, errors);
    const oldestPageListener = source.emitActive();
    source.emitActive();
    expect(received).toHaveLength(30);

    source.append(commandRange(30, 80));
    source.emitActive();
    expect(source.activeAfter()).toBe(49);
    source.emit(oldestPageListener);
    source.emitActive();
    expect(source.activeAfter()).toBe(99);
    const tailListener = source.emitActive();

    expect(received.map((command) => command.commandId)).toEqual(
      commandRange(0, 110).map((command) => command.commandId),
    );
    expect(errors).toEqual([]);
    expect(source.activeCount()).toBe(1);
    stop();
    expect(source.activeCount()).toBe(0);
    expect(source.unsubscribeCount).toBe(3);
    source.emit(tailListener);
    expect(received).toHaveLength(110);
  });

  test("restart replays receipt-idempotent pages and advances past the oldest 50", () => {
    const source = new FakeCoordinatorCommandPages();
    source.append(commandRange(0, 110));
    const firstRun: RemoteCommand[] = [];
    const errors: Error[] = [];
    const stopFirst = startFakeDrain(source, firstRun, errors);
    source.emitActive();
    source.emitActive();
    source.emitActive();
    stopFirst();

    const restarted: RemoteCommand[] = [];
    const stopRestarted = startFakeDrain(source, restarted, errors);
    source.emitActive();
    source.emitActive();
    source.emitActive();
    expect(source.activeAfter()).toBe(99);
    expect(restarted.map((command) => command.commandId)).toEqual(
      firstRun.map((command) => command.commandId),
    );

    source.append(commandRange(110, 1));
    source.emitActive();
    expect(restarted.at(-1)?.commandId).toBe(makeRemoteCommand(110).commandId);
    expect(restarted).toHaveLength(111);
    expect(errors).toEqual([]);
    stopRestarted();
  });
});
