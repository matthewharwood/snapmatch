import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  ActiveSessionPointerSchema,
  buildReplicaNamespaceKey,
  CURRENT_SCHEMA_VERSION,
  GameIdSchema,
  type OutboxEntry,
  OutboxEntrySchema,
  PURGE_DELAY_MS,
  type RecoveryRecord,
  type ReplicaNamespace,
  ReplicaNamespaceSchema,
  ResolvedTimestampSchema,
} from "@snapmatch/schemas";
import type { RetirementIntent } from "../storage-schema";

import {
  type AnonymousAuthPort,
  BINDING_LIFETIME_MS,
  type ClaimChannelPort,
  createBrowserSessionPlatform,
  createSnapmatchSessionRuntime,
  defaultPlayerDisplayName,
  HEARTBEAT_INTERVAL_MS,
  REMOTE_LEASE_MS,
  type RemoteSyncPort,
  SESSION_CLAIM_CHANNEL_NAME,
  SESSION_CLAIM_STORAGE_KEY,
  type SessionClockPort,
  type SessionCommandSubmission,
  type SessionCommandTransport,
  type SessionCryptoPort,
  type SessionLifecyclePort,
  type SessionPersistencePort,
  type SessionRuntimeSnapshot,
  type SessionStoragePort,
  StoredRetirementMarkerSchema,
  StoredSessionClaimSchema,
} from "./snapmatch-session-runtime";

const AUTH_UID = "anonymous-auth-uid-session-test-0001";
const OTHER_AUTH_UID = "anonymous-auth-uid-session-test-0002";
const HASH_PATTERN = /^[a-f0-9]{64}$/;

async function settle(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
}

class FakeClock implements SessionClockPort {
  #now: number;
  #nextHandle = 1;
  #timers = new Map<number, { at: number; callback: () => void }>();

  constructor(now = 1_000) {
    this.#now = now;
  }

  nowEpochMilliseconds = (): number => this.#now;

  setTimeout = (callback: () => void, delayMilliseconds: number): number => {
    const handle = this.#nextHandle;
    this.#nextHandle += 1;
    this.#timers.set(handle, {
      at: this.#now + Math.max(0, delayMilliseconds),
      callback,
    });
    return handle;
  };

  clearTimeout = (handle: number): void => {
    this.#timers.delete(handle);
  };

  async advance(delayMilliseconds: number): Promise<void> {
    const target = this.#now + delayMilliseconds;
    while (true) {
      const next = [...this.#timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .toSorted((left, right) => left[1].at - right[1].at)[0];
      if (next === undefined) break;
      const [handle, timer] = next;
      this.#timers.delete(handle);
      this.#now = timer.at;
      timer.callback();
      await settle();
    }
    this.#now = target;
    await settle();
  }
}

class FakeStorage implements SessionStoragePort {
  readonly values = new Map<string, string>();
  readonly log: string[];

  constructor(log: string[] = []) {
    this.log = log;
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.log.push("storage:set");
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.log.push("storage:remove");
    this.values.delete(key);
  }

  clone(log: string[] = []): FakeStorage {
    const copy = new FakeStorage(log);
    for (const [key, value] of this.values) copy.values.set(key, value);
    return copy;
  }
}

class FakeClaimBus {
  readonly #ports = new Set<FakeClaimChannel>();

  createChannel(): ClaimChannelPort {
    const channel = new FakeClaimChannel(this);
    this.#ports.add(channel);
    return channel;
  }

  post(source: FakeClaimChannel, data: unknown): void {
    for (const port of this.#ports) {
      if (port !== source) port.deliver(data);
    }
  }

  remove(channel: FakeClaimChannel): void {
    this.#ports.delete(channel);
  }
}

class FakeClaimChannel implements ClaimChannelPort {
  readonly #bus: FakeClaimBus;
  readonly #listeners = new Set<(event: { data: unknown }) => void>();

  constructor(bus: FakeClaimBus) {
    this.#bus = bus;
  }

  postMessage(message: unknown): void {
    this.#bus.post(this, message);
  }

  addEventListener(_type: "message", listener: (event: { data: unknown }) => void): void {
    this.#listeners.add(listener);
  }

  removeEventListener(_type: "message", listener: (event: { data: unknown }) => void): void {
    this.#listeners.delete(listener);
  }

  deliver(data: unknown): void {
    for (const listener of this.#listeners) listener({ data });
  }

  close(): void {
    this.#listeners.clear();
    this.#bus.remove(this);
  }
}

class FakeLifecycle implements SessionLifecyclePort {
  foreground = true;
  online = true;
  readonly #visibilityListeners = new Set<() => void>();
  readonly #networkListeners = new Set<() => void>();

  isForeground = (): boolean => this.foreground;
  isOnline = (): boolean => this.online;

  subscribeVisibility = (listener: () => void): (() => void) => {
    this.#visibilityListeners.add(listener);
    return () => this.#visibilityListeners.delete(listener);
  };

  subscribeNetwork = (listener: () => void): (() => void) => {
    this.#networkListeners.add(listener);
    return () => this.#networkListeners.delete(listener);
  };

  setForeground(foreground: boolean): void {
    this.foreground = foreground;
    for (const listener of this.#visibilityListeners) listener();
  }

  setOnline(online: boolean): void {
    this.online = online;
    for (const listener of this.#networkListeners) listener();
  }
}

class FakeAuth implements AnonymousAuthPort {
  principal: { uid: string } | null = { uid: AUTH_UID };
  ensureCalls = 0;
  rotateCalls = 0;
  readonly #listeners = new Set<(principal: unknown) => void>();
  readonly #log: string[];

  constructor(log: string[] = []) {
    this.#log = log;
  }

  ensureAnonymousPrincipal = async (): Promise<unknown> => {
    this.ensureCalls += 1;
    this.#log.push("auth:ensure");
    return this.principal;
  };

  rotateAnonymousPrincipal = async (): Promise<unknown> => {
    this.rotateCalls += 1;
    this.#log.push("auth:rotate");
    this.setPrincipal({ uid: OTHER_AUTH_UID });
    return this.principal;
  };

  subscribePrincipal = (listener: (principal: unknown) => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  setPrincipal(principal: { uid: string } | null): void {
    this.principal = principal;
    for (const listener of this.#listeners) listener(principal);
  }
}

class FakePersistence implements SessionPersistencePort {
  readonly pointers = new Map<
    string,
    Parameters<SessionPersistencePort["persistActiveSessionPointer"]>[0]
  >();
  readonly cleared: ReplicaNamespace[] = [];
  readonly retired: RecoveryRecord[] = [];
  readonly namespaces = new Map<string, ReplicaNamespace>();
  readonly retirementIntents = new Map<string, RetirementIntent>();
  failNextPersist = false;
  failNextRetire = false;
  readonly #log: string[];

  constructor(log: string[] = []) {
    this.#log = log;
  }

  loadActiveSessionPointer = async (tabClaimIdHash: string) =>
    this.pointers.get(tabClaimIdHash) ?? null;

  listOwnedNamespaces = async (
    owner: Parameters<SessionPersistencePort["listOwnedNamespaces"]>[0],
  ): Promise<ReplicaNamespace[]> =>
    [...this.namespaces.values()].filter(
      (namespace) =>
        namespace.authUid === owner.authUid &&
        namespace.worldId === owner.worldId &&
        namespace.playerSessionId === owner.playerSessionId,
    );

  listRetirementIntents = async (): Promise<RetirementIntent[]> => [
    ...this.retirementIntents.values(),
  ];

  stageRetirementIntent = async (intent: RetirementIntent): Promise<void> => {
    this.retirementIntents.set(intent.tabClaimIdHash, intent);
  };

  completeRetirementIntent = async (tabClaimIdHash: string): Promise<void> => {
    this.retirementIntents.delete(tabClaimIdHash);
  };

  persistActiveSessionPointer = async (
    pointer: Parameters<SessionPersistencePort["persistActiveSessionPointer"]>[0],
  ): Promise<void> => {
    this.#log.push("idb:pointer");
    if (this.failNextPersist) {
      this.failNextPersist = false;
      throw new Error("Injected pointer persistence failure");
    }
    this.pointers.set(pointer.tabClaimIdHash, pointer);
    const namespace = ReplicaNamespaceSchema.parse({
      namespaceKey: pointer.namespaceKey,
      authUid: pointer.authUid,
      worldId: pointer.worldId,
      playerSessionId: pointer.playerSessionId,
      gameId: pointer.gameId,
    });
    this.namespaces.set(namespace.namespaceKey, namespace);
  };

  clearNamespace = async (namespace: ReplicaNamespace): Promise<void> => {
    this.#log.push("idb:clear");
    this.cleared.push(namespace);
    for (const [key, pointer] of this.pointers) {
      if (pointer.namespaceKey === namespace.namespaceKey) this.pointers.delete(key);
    }
  };

  retireNamespace = async (recovery: RecoveryRecord): Promise<void> => {
    this.#log.push("idb:retire");
    if (this.failNextRetire) {
      this.failNextRetire = false;
      throw new Error("Injected namespace retirement failure");
    }
    this.retired.push(recovery);
    this.namespaces.delete(recovery.namespaceKey);
    for (const [key, pointer] of this.pointers) {
      if (pointer.namespaceKey === recovery.namespaceKey) this.pointers.delete(key);
    }
  };
}

class FakeTransport implements SessionCommandTransport {
  readonly submissions: SessionCommandSubmission[] = [];
  failNextSubmit = false;
  readonly #log: string[];

  constructor(log: string[] = []) {
    this.#log = log;
  }

  submit = async (submission: SessionCommandSubmission): Promise<void> => {
    this.#log.push(`outbox:${submission.command.kind}`);
    if (this.failNextSubmit) {
      this.failNextSubmit = false;
      throw new Error("Injected outbox persistence failure");
    }
    this.submissions.push(submission);
  };
}

class FakeSync implements RemoteSyncPort {
  readonly starts: ReplicaNamespace[] = [];
  wakeCount = 0;
  stopCount = 0;
  stopBarrier: Promise<void> | null = null;
  readonly #log: string[];

  constructor(log: string[] = []) {
    this.#log = log;
  }

  start = async (namespace: ReplicaNamespace): Promise<void> => {
    this.#log.push("sync:start");
    this.starts.push(namespace);
  };

  wake = (): void => {
    this.#log.push("sync:wake");
    this.wakeCount += 1;
  };

  stop = async (): Promise<void> => {
    this.#log.push("sync:stop");
    this.stopCount += 1;
    if (this.stopBarrier !== null) await this.stopBarrier;
  };
}

function cryptoPort(start = 1): SessionCryptoPort {
  let next = start;
  let byteSeed = start;
  return {
    randomUUID() {
      const value = `00000000-0000-4000-8000-${next.toString().padStart(12, "0")}`;
      next += 1;
      return value;
    },
    randomBytes(length) {
      const bytes = new Uint8Array(length);
      bytes.fill(byteSeed % 256);
      byteSeed += 1;
      return bytes;
    },
    async sha256Hex(value) {
      return createHash("sha256").update(value).digest("hex");
    },
  };
}

type Harness = ReturnType<typeof createHarness>;

function createHarness(
  options: {
    clock?: FakeClock;
    storage?: FakeStorage;
    bus?: FakeClaimBus;
    persistence?: FakePersistence;
    cryptoStart?: number;
    auth?: FakeAuth;
    lifecycle?: FakeLifecycle;
  } = {},
) {
  const log: string[] = [];
  const clock = options.clock ?? new FakeClock();
  const storage = options.storage ?? new FakeStorage(log);
  const bus = options.bus ?? new FakeClaimBus();
  const persistence = options.persistence ?? new FakePersistence(log);
  const auth = options.auth ?? new FakeAuth(log);
  const lifecycle = options.lifecycle ?? new FakeLifecycle();
  const transport = new FakeTransport(log);
  const sync = new FakeSync(log);
  const snapshots: SessionRuntimeSnapshot[] = [];
  const errors: Error[] = [];
  const runtime = createSnapmatchSessionRuntime({
    dependencies: {
      auth,
      storage,
      channel: bus.createChannel(),
      clock,
      crypto: cryptoPort(options.cryptoStart),
      lifecycle,
      persistence,
      commandTransport: transport,
      sync,
      waitForClaimResponses: async () => Promise.resolve(),
    },
    onSnapshot(snapshot) {
      log.push(`snapshot:${snapshot.state}`);
      snapshots.push(snapshot);
    },
    onError(error) {
      errors.push(error);
    },
  });
  return {
    runtime,
    log,
    clock,
    storage,
    bus,
    persistence,
    auth,
    lifecycle,
    transport,
    sync,
    snapshots,
    errors,
  };
}

function lastSubmission(harness: Harness): SessionCommandSubmission {
  const submission = harness.transport.submissions.at(-1);
  if (submission === undefined) throw new Error("Expected one submitted command");
  return submission;
}

function storedRetirementMarker(harness: Harness) {
  const encoded = harness.storage.getItem(SESSION_CLAIM_STORAGE_KEY);
  if (encoded === null) throw new Error("Expected a stored retirement marker");
  return StoredRetirementMarkerSchema.parse(JSON.parse(encoded));
}

function terminalEntry(
  submission: SessionCommandSubmission,
  outcome: "acknowledged" | "rejected",
): OutboxEntry {
  const command = submission.command;
  const common = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ...submission.namespace,
    command,
    orderingEpochMilliseconds: command.clientCreatedAt.epochMilliseconds,
    attemptCount: 1,
    nextAttemptAt: null,
    lastError: null,
  };
  const receiptBase = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId: command.commandId,
    actorSessionId: command.actorSessionId,
    targetType: command.targetType,
    targetId: command.targetId,
    commandKind: command.kind,
    payloadHash: command.payloadHash,
    acceptedRevision: outcome === "acknowledged" ? 1 : null,
    expiresAt: command.expiresAt,
    purgeAt: command.purgeAt,
  };
  return OutboxEntrySchema.parse(
    outcome === "acknowledged"
      ? {
          ...common,
          status: "acknowledged",
          receipt: {
            ...receiptBase,
            outcome: "accepted",
            acceptedAt: ResolvedTimestampSchema.parse({
              state: "resolved",
              epochMilliseconds: command.clientCreatedAt.epochMilliseconds + 1,
            }),
          },
        }
      : {
          ...common,
          status: "rejected",
          receipt: {
            ...receiptBase,
            outcome: "rejected",
            code: "conflict",
            message: "Session must leave its active game first",
            observedGameRevision: null,
            observedGameStatus: null,
            observedGamePhase: null,
            rejectedAt: ResolvedTimestampSchema.parse({
              state: "resolved",
              epochMilliseconds: command.clientCreatedAt.epochMilliseconds + 1,
            }),
          },
        },
  );
}

describe("Snapmatch named-session runtime", () => {
  test("derives the default guest label from the generated session UUID", () => {
    expect(defaultPlayerDisplayName("11111111-1111-4111-8111-abcde12345ff")).toBe("PLAYER.345FF");
  });

  test("scopes claim storage and coordination to the app identity", () => {
    expect([SESSION_CLAIM_STORAGE_KEY, SESSION_CLAIM_CHANNEL_NAME]).toEqual([
      "@snapmatch/{{name}}:session-claim",
      "@snapmatch/{{name}}:session-claim",
    ]);
  });

  test("validates the name and durably stages identity before network exposure", async () => {
    const invalid = createHarness();
    await expect(invalid.runtime.start("<x>")).rejects.toThrow();
    expect(invalid.auth.ensureCalls).toBe(0);

    const harness = createHarness({ cryptoStart: 100 });
    const session = await harness.runtime.start("  e\u0301x  ");
    expect(session.displayName).toBe("éx");
    expect(session.resumed).toBe(false);
    expect(session.pointer.gameId).toBeNull();
    expect(session.bindingExpiresAtEpochMilliseconds - 1_000).toBe(BINDING_LIFETIME_MS);

    const create = harness.transport.submissions[0];
    expect(create?.command.kind).toBe("create-session");
    if (create?.command.kind !== "create-session") throw new Error("Expected create-session");
    expect(create.command.payload.displayName).toBe("éx");
    expect(create.command.payload.tabClaimIdHash).toMatch(HASH_PATTERN);
    expect(create.namespace.gameId).toBeNull();
    expect(create.command.gameId).toBeNull();

    const encodedClaim = harness.storage.getItem(SESSION_CLAIM_STORAGE_KEY);
    expect(encodedClaim).not.toBeNull();
    const storedClaim = StoredSessionClaimSchema.parse(JSON.parse(encodedClaim ?? "null"));
    expect(storedClaim.playerSessionId).toBe(session.pointer.playerSessionId);
    expect(storedClaim.rawTabClaim).not.toBe(storedClaim.tabClaimIdHash);
    expect(JSON.stringify(session)).not.toContain(storedClaim.rawTabClaim);

    const pointerIndex = harness.log.indexOf("idb:pointer");
    const outboxIndex = harness.log.indexOf("outbox:create-session");
    const exposureIndex = harness.log.indexOf("snapshot:active");
    const networkIndex = harness.log.indexOf("sync:start");
    expect(outboxIndex).toBeGreaterThan(-1);
    expect(pointerIndex).toBeGreaterThan(outboxIndex);
    expect(exposureIndex).toBeGreaterThan(pointerIndex);
    expect(networkIndex).toBeGreaterThan(exposureIndex);
    expect(harness.transport.submissions.map((item) => item.command.kind)).toEqual([
      "create-session",
      "heartbeat",
    ]);
  });

  test("never exposes or starts sync when either durable bootstrap stage fails", async () => {
    const outboxFailure = createHarness({ cryptoStart: 150 });
    outboxFailure.transport.failNextSubmit = true;
    await expect(outboxFailure.runtime.start("Outbox Failure")).rejects.toThrow(
      "Injected outbox persistence failure",
    );
    expect(outboxFailure.persistence.pointers).toHaveLength(0);
    expect(outboxFailure.persistence.cleared).toHaveLength(1);
    expect(outboxFailure.snapshots.some((snapshot) => snapshot.state === "active")).toBe(false);
    expect(outboxFailure.sync.starts).toHaveLength(0);

    const pointerFailure = createHarness({ cryptoStart: 175 });
    pointerFailure.persistence.failNextPersist = true;
    await expect(pointerFailure.runtime.start("Pointer Failure")).rejects.toThrow(
      "Injected pointer persistence failure",
    );
    expect(pointerFailure.transport.submissions.map((item) => item.command.kind)).toEqual([
      "create-session",
    ]);
    expect(pointerFailure.persistence.pointers).toHaveLength(0);
    expect(pointerFailure.persistence.cleared).toHaveLength(1);
    expect(pointerFailure.snapshots.some((snapshot) => snapshot.state === "active")).toBe(false);
    expect(pointerFailure.sync.starts).toHaveLength(0);
  });

  test("resumes the same tab without creating another remote session", async () => {
    const bus = new FakeClaimBus();
    const persistence = new FakePersistence();
    const storage = new FakeStorage();
    const first = createHarness({ bus, persistence, storage, cryptoStart: 200 });
    const initial = await first.runtime.start("Player One");
    await first.runtime.stop();

    const second = createHarness({
      bus,
      persistence,
      storage,
      cryptoStart: 300,
      clock: new FakeClock(2_000),
    });
    const resumed = await second.runtime.start();
    expect(resumed.resumed).toBe(true);
    expect(String(resumed.pointer.authUid)).toBe(AUTH_UID);
    expect(resumed.pointer.playerSessionId).toBe(initial.pointer.playerSessionId);
    expect(second.auth.rotateCalls).toBe(0);
    expect(second.transport.submissions.map((item) => item.command.kind)).toEqual(["heartbeat"]);
    expect(second.sync.starts[0]?.namespaceKey).toBe(resumed.sessionNamespace.namespaceKey);
  });

  test("rotates the newer duplicated tab while leaving the older owner intact", async () => {
    const bus = new FakeClaimBus();
    const persistence = new FakePersistence();
    const oldStorage = new FakeStorage();
    const older = createHarness({
      bus,
      persistence,
      storage: oldStorage,
      cryptoStart: 400,
      clock: new FakeClock(10_000),
    });
    const oldSession = await older.runtime.start("Same Name");

    const newStorage = oldStorage.clone();
    const newer = createHarness({
      bus,
      persistence,
      storage: newStorage,
      cryptoStart: 500,
      clock: new FakeClock(11_000),
    });
    const newSession = await newer.runtime.start();
    expect(newSession.resumed).toBe(false);
    expect(String(oldSession.pointer.authUid)).toBe(AUTH_UID);
    expect(String(newSession.pointer.authUid)).toBe(OTHER_AUTH_UID);
    expect(newSession.pointer.playerSessionId).not.toBe(oldSession.pointer.playerSessionId);
    expect(newSession.pointer.tabClaimIdHash).not.toBe(oldSession.pointer.tabClaimIdHash);
    expect(newSession.displayName).toBe("Same Name");
    expect(newer.auth.rotateCalls).toBe(1);
    expect(newer.log.indexOf("sync:stop")).toBeLessThan(newer.log.indexOf("auth:rotate"));
    expect(newer.log.indexOf("auth:rotate")).toBeLessThan(
      newer.log.indexOf("outbox:create-session"),
    );
    expect(newer.transport.submissions[0]?.command.kind).toBe("create-session");
    expect(older.runtime.getSnapshot().state).toBe("active");
    expect(persistence.cleared).toHaveLength(0);
  });

  test("re-derives the generated player label after duplicate-tab rotation", async () => {
    const bus = new FakeClaimBus();
    const persistence = new FakePersistence();
    const oldStorage = new FakeStorage();
    const older = createHarness({
      bus,
      persistence,
      storage: oldStorage,
      cryptoStart: 525,
      clock: new FakeClock(12_000),
    });
    const oldSession = await older.runtime.start();

    const newer = createHarness({
      bus,
      persistence,
      storage: oldStorage.clone(),
      cryptoStart: 550,
      clock: new FakeClock(13_000),
    });
    const newSession = await newer.runtime.start();

    expect(oldSession.displayName).toBe(
      defaultPlayerDisplayName(oldSession.pointer.playerSessionId),
    );
    expect(newSession.displayName).toBe(
      defaultPlayerDisplayName(newSession.pointer.playerSessionId),
    );
    expect(newSession.displayName).not.toBe(oldSession.displayName);
    const create = newer.transport.submissions[0];
    if (create?.command.kind !== "create-session") throw new Error("Expected create-session");
    expect(create.command.payload.displayName).toBe(newSession.displayName);
  });

  test("re-derives the generated player label after invalid stored-principal retirement", async () => {
    const bus = new FakeClaimBus();
    const persistence = new FakePersistence();
    const storage = new FakeStorage();
    const first = createHarness({
      bus,
      persistence,
      storage,
      cryptoStart: 575,
      clock: new FakeClock(14_000),
    });
    const oldSession = await first.runtime.start();
    await first.runtime.stop();

    const replacementAuth = new FakeAuth();
    replacementAuth.principal = { uid: OTHER_AUTH_UID };
    const replacement = createHarness({
      bus,
      persistence,
      storage,
      auth: replacementAuth,
      cryptoStart: 600,
      clock: new FakeClock(15_000),
    });
    const newSession = await replacement.runtime.start();

    expect(newSession.displayName).toBe(
      defaultPlayerDisplayName(newSession.pointer.playerSessionId),
    );
    expect(newSession.displayName).not.toBe(oldSession.displayName);
    expect(String(newSession.pointer.authUid)).toBe(OTHER_AUTH_UID);
    expect(replacementAuth.rotateCalls).toBe(0);
  });

  test("renews only foreground presence and heartbeats immediately after restoration", async () => {
    const harness = createHarness({ cryptoStart: 600 });
    const session = await harness.runtime.start("Heartbeat Hero");
    expect(harness.transport.submissions.map((item) => item.command.kind)).toEqual([
      "create-session",
      "heartbeat",
    ]);

    expect(await harness.runtime.heartbeat()).toBeNull();
    expect(harness.transport.submissions).toHaveLength(2);

    await harness.clock.advance(HEARTBEAT_INTERVAL_MS);
    const scheduled = lastSubmission(harness);
    expect(scheduled.command.kind).toBe("heartbeat");
    if (scheduled.command.kind !== "heartbeat") throw new Error("Expected heartbeat");
    expect(Number(scheduled.command.payload.leaseExpiresAt.epochMilliseconds)).toBe(
      harness.clock.nowEpochMilliseconds() + REMOTE_LEASE_MS,
    );
    expect(Number(session.bindingExpiresAtEpochMilliseconds)).toBe(1_000 + BINDING_LIFETIME_MS);

    harness.lifecycle.setForeground(false);
    await harness.clock.advance(60_000);
    expect(harness.transport.submissions).toHaveLength(3);
    harness.lifecycle.setForeground(true);
    await settle();
    expect(harness.transport.submissions.at(-1)?.command.kind).toBe("heartbeat");
    expect(harness.transport.submissions).toHaveLength(4);

    harness.lifecycle.setOnline(false);
    await harness.clock.advance(60_000);
    expect(harness.transport.submissions).toHaveLength(4);
    harness.lifecycle.setOnline(true);
    await settle();
    expect(harness.transport.submissions).toHaveLength(5);
    expect(harness.transport.submissions.at(-1)?.command.kind).toBe("heartbeat");
  });

  test("keeps abandon durable until its exact accepted receipt confirms teardown", async () => {
    const harness = createHarness({ cryptoStart: 700 });
    await harness.runtime.start("Leaving Player");
    const commandId = await harness.runtime.abandon();
    const abandon = lastSubmission(harness);
    expect(abandon.command.kind).toBe("abandon-session");
    expect(abandon.command.commandId).toBe(commandId);
    expect(harness.runtime.getSnapshot().state).toBe("abandoning");
    expect(harness.storage.getItem(SESSION_CLAIM_STORAGE_KEY)).not.toBeNull();
    expect(harness.persistence.cleared).toHaveLength(0);
    expect(harness.sync.stopCount).toBe(0);

    await harness.runtime.observeOutboxEntry(terminalEntry(abandon, "acknowledged"));
    expect(harness.runtime.getSnapshot()).toEqual({
      state: "rotation-required",
      reason: "abandoned",
    });
    expect(harness.storage.getItem(SESSION_CLAIM_STORAGE_KEY)).toBeNull();
    expect(harness.persistence.cleared).toHaveLength(0);
    expect(harness.persistence.retired).toHaveLength(1);
    expect(harness.persistence.retired[0]).toMatchObject({
      category: "abandoned-intent",
      userAction: "dismiss",
    });
    expect(harness.persistence.pointers).toHaveLength(0);
    expect(harness.sync.stopCount).toBe(1);
  });

  test("surfaces rejected abandon recovery without deleting the live namespace", async () => {
    const harness = createHarness({ cryptoStart: 800 });
    await harness.runtime.start("Still Playing");
    await harness.runtime.abandon();
    const abandon = lastSubmission(harness);

    await harness.runtime.observeOutboxEntry(terminalEntry(abandon, "rejected"));
    const snapshot = harness.runtime.getSnapshot();
    expect(snapshot.state).toBe("recovery-required");
    if (snapshot.state !== "recovery-required") throw new Error("Expected recovery state");
    expect(snapshot.evidence).toContain("active game");
    expect(harness.persistence.cleared).toHaveLength(0);
    expect(harness.storage.getItem(SESSION_CLAIM_STORAGE_KEY)).not.toBeNull();
    expect(harness.sync.stopCount).toBe(0);
  });

  test("hard-stops on immutable binding expiry or principal loss without abandoning", async () => {
    const expiryLifecycle = new FakeLifecycle();
    expiryLifecycle.foreground = false;
    const expiry = createHarness({
      cryptoStart: 900,
      lifecycle: expiryLifecycle,
    });
    await expiry.runtime.start("Expiry Player");
    await expiry.clock.advance(BINDING_LIFETIME_MS);
    expect(expiry.runtime.getSnapshot()).toEqual({
      state: "rotation-required",
      reason: "binding-expired",
    });
    expect(expiry.transport.submissions.map((item) => item.command.kind)).toEqual([
      "create-session",
    ]);
    expect(expiry.persistence.cleared).toHaveLength(0);
    expect(expiry.persistence.retired).toHaveLength(1);
    expect(expiry.persistence.retired[0]).toMatchObject({
      category: "expired",
      userAction: "rotate-session",
    });
    const retiredExpiryNamespace = expiry.persistence.retired[0]?.namespaceKey;
    const replacement = await expiry.runtime.start("Replacement Player");
    expect(replacement.sessionNamespace.namespaceKey).not.toBe(retiredExpiryNamespace);
    expect(
      [...expiry.persistence.pointers.values()].some(
        (pointer) => pointer.namespaceKey === retiredExpiryNamespace,
      ),
    ).toBe(false);

    const principal = createHarness({ cryptoStart: 1_000 });
    await principal.runtime.start("Principal Player");
    principal.auth.setPrincipal({ uid: OTHER_AUTH_UID });
    await settle();
    expect(principal.runtime.getSnapshot()).toEqual({
      state: "rotation-required",
      reason: "principal-lost",
    });
    expect(principal.transport.submissions.map((item) => item.command.kind)).toEqual([
      "create-session",
      "heartbeat",
    ]);
    expect(principal.persistence.cleared).toHaveLength(0);
    expect(principal.persistence.retired).toHaveLength(1);
    expect(principal.persistence.retired[0]).toMatchObject({
      category: "rejected",
      userAction: "rotate-session",
    });
    expect(
      Number(principal.persistence.retired[0]?.retainUntil.epochMilliseconds) -
        Number(principal.persistence.retired[0]?.createdAt.epochMilliseconds),
    ).toBe(PURGE_DELAY_MS);
  });

  test("retires historical Game state after its pointer has already returned to lobby", async () => {
    const harness = createHarness({ cryptoStart: 1_050 });
    const session = await harness.runtime.start("Returning Player");
    const gameId = GameIdSchema.parse("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    const gameNamespace = ReplicaNamespaceSchema.parse({
      ...session.sessionNamespace,
      namespaceKey: buildReplicaNamespaceKey({ ...session.sessionNamespace, gameId }),
      gameId,
    });
    await harness.persistence.persistActiveSessionPointer(
      ActiveSessionPointerSchema.parse({
        ...session.pointer,
        ...gameNamespace,
      }),
    );
    await harness.persistence.persistActiveSessionPointer(session.pointer);
    expect(harness.persistence.pointers.get(session.pointer.tabClaimIdHash)?.gameId).toBeNull();

    harness.auth.setPrincipal({ uid: OTHER_AUTH_UID });
    await settle();

    const retiredKeys = harness.persistence.retired.map((record) => record.namespaceKey);
    expect(new Set(retiredKeys)).toEqual(
      new Set([session.sessionNamespace.namespaceKey, gameNamespace.namespaceKey]),
    );
    expect(harness.persistence.retired).toHaveLength(2);
    for (const recovery of harness.persistence.retired) {
      expect(recovery).toMatchObject({ category: "rejected", userAction: "rotate-session" });
      expect("raw" in recovery).toBe(false);
      expect("outbox" in recovery).toBe(false);
      expect(recovery.retainUntil.epochMilliseconds - recovery.createdAt.epochMilliseconds).toBe(
        PURGE_DELAY_MS,
      );
    }
  });

  test("clears the rendered identity even when durable retirement fails", async () => {
    const harness = createHarness({ cryptoStart: 1_100 });
    await harness.runtime.start("Fail Closed Player");
    harness.persistence.failNextRetire = true;

    harness.auth.setPrincipal({ uid: OTHER_AUTH_UID });
    await settle();

    expect(harness.runtime.getSnapshot()).toEqual({
      state: "rotation-required",
      reason: "principal-lost",
    });
    const marker = storedRetirementMarker(harness);
    expect(marker.retirement.reason).toBe("principal-lost");
    expect("rawTabClaim" in marker.retirement).toBe(false);
    expect("displayName" in marker.retirement).toBe(false);
    expect(harness.sync.stopCount).toBe(1);
    expect(harness.errors.map((error) => error.message)).toContain(
      "Injected namespace retirement failure",
    );
  });

  test("continues retirement after one failure and retries before replacement bootstrap", async () => {
    const harness = createHarness({ cryptoStart: 1_150 });
    const session = await harness.runtime.start("Retry Retirement Player");
    const gameId = GameIdSchema.parse("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
    const gameNamespace = ReplicaNamespaceSchema.parse({
      ...session.sessionNamespace,
      namespaceKey: buildReplicaNamespaceKey({ ...session.sessionNamespace, gameId }),
      gameId,
    });
    await harness.persistence.persistActiveSessionPointer(
      ActiveSessionPointerSchema.parse({ ...session.pointer, ...gameNamespace }),
    );
    await harness.persistence.persistActiveSessionPointer(session.pointer);
    harness.persistence.failNextRetire = true;

    harness.auth.setPrincipal({ uid: OTHER_AUTH_UID });
    await settle();

    expect(harness.runtime.getSnapshot()).toEqual({
      state: "rotation-required",
      reason: "principal-lost",
    });
    expect(harness.persistence.retired.map((record) => record.namespaceKey)).toEqual([
      gameNamespace.namespaceKey,
    ]);

    expect(harness.persistence.retirementIntents).toHaveLength(1);
    await harness.runtime.dispose();
    const reloaded = createHarness({
      cryptoStart: 1_175,
      persistence: harness.persistence,
      storage: harness.storage,
      auth: harness.auth,
    });
    const replacement = await reloaded.runtime.start("Replacement After Retry");
    expect(String(replacement.pointer.authUid)).toBe(OTHER_AUTH_UID);
    expect(harness.persistence.retirementIntents).toHaveLength(0);
    expect(new Set(harness.persistence.retired.map((record) => record.namespaceKey))).toEqual(
      new Set([session.sessionNamespace.namespaceKey, gameNamespace.namespaceKey]),
    );
  });

  test("clears the rendered identity before slow sync shutdown completes", async () => {
    const harness = createHarness({ cryptoStart: 1_200 });
    await harness.runtime.start("Slow Shutdown Player");
    let releaseStop: () => void = () => undefined;
    harness.sync.stopBarrier = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });

    harness.auth.setPrincipal({ uid: OTHER_AUTH_UID });
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.runtime.getSnapshot()).toEqual({
      state: "rotation-required",
      reason: "principal-lost",
    });
    expect(storedRetirementMarker(harness).retirement.reason).toBe("principal-lost");
    expect(harness.sync.stopCount).toBe(1);
    expect(harness.persistence.retired).toHaveLength(0);

    releaseStop();
    await settle();
    expect(harness.persistence.retired.length).toBeGreaterThan(0);
    expect(harness.storage.getItem(SESSION_CLAIM_STORAGE_KEY)).toBeNull();
  });

  test("does not construct browser storage, channels, or timers during prerender", () => {
    expect(createBrowserSessionPlatform()).toBeNull();
  });
});
