import { describe, expect, mock, test } from "bun:test";
import {
  buildReplicaNamespaceKey,
  CURRENT_SCHEMA_VERSION,
  GameIdSchema,
  PlayerSessionIdSchema,
  ReplicaNamespaceSchema,
  ResolvedTimestampSchema,
} from "@snapmatch/schemas";

import { DurableNamespaceStateSchema } from "../storage-schema";

const AUTH_UID = "anonymous-auth-uid-000001";
const SESSION_ID = PlayerSessionIdSchema.parse("11111111-1111-4111-8111-111111111111");
const OTHER_SESSION_ID = PlayerSessionIdSchema.parse("22222222-2222-4222-8222-222222222222");
const COMMAND_ID = "70000000-0000-4000-8000-000000000001";
const GAME_ID = GameIdSchema.parse("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");

const at = (epochMilliseconds: number) =>
  ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });

const namespace = ReplicaNamespaceSchema.parse({
  namespaceKey: `${AUTH_UID}:main:${SESSION_ID}:lobby`,
  authUid: AUTH_UID,
  worldId: "main",
  playerSessionId: SESSION_ID,
  gameId: null,
});
const gameNamespace = ReplicaNamespaceSchema.parse({
  ...namespace,
  namespaceKey: buildReplicaNamespaceKey({ ...namespace, gameId: GAME_ID }),
  gameId: GAME_ID,
});

type TestState = {
  namespaceKey: typeof namespace.namespaceKey;
  replicaRecords: unknown[];
  outbox: Array<{ status: string; command: { commandId: string } }>;
  projectionCheckpoint: null;
  syncCheckpoint: null;
  receipts: unknown[];
  tombstones: unknown[];
  quarantine: unknown[];
  recovery: unknown[];
};

function emptyState(): TestState {
  return {
    namespaceKey: namespace.namespaceKey,
    replicaRecords: [],
    outbox: [],
    projectionCheckpoint: null,
    syncCheckpoint: null,
    receipts: [],
    tombstones: [],
    quarantine: [],
    recovery: [],
  };
}

let repositoryOnState: ((state: TestState) => void) | null = null;
let authObserver: ((principal: { uid: string } | null) => void) | null = null;
let repositoryStops = 0;
let authUnsubscribes = 0;
let replicaUnsubscribes = 0;

const actualFirestoreRepository = await import("./snapmatch-firestore-repository");

mock.module("../persist", () => ({
  claimOutboxEntry: async () => null,
  deadLetterOutboxEntry: async () => undefined,
  listSendableOutbox: async () => [],
  readInvalidatedState: async () => ({ namespaceState: null }),
  readNamespaceState: async () => emptyState(),
  recordRecovery: async () => undefined,
  releaseOutboxEntry: async () => undefined,
  setActiveSessionPointer: async () => undefined,
  subscribeReplicaWrites: () => () => {
    replicaUnsubscribes += 1;
  },
}));

mock.module("./firebase-client", () => ({
  ensureAnonymousPrincipal: async () => ({ uid: AUTH_UID }),
  getFirestoreClient: () => ({}),
  signOutAnonymousPrincipal: async () => undefined,
  subscribeFirebasePrincipal: (observer: (principal: { uid: string } | null) => void) => {
    authObserver = observer;
    return () => {
      authUnsubscribes += 1;
    };
  },
}));

mock.module("./snapmatch-firestore-repository", () => ({
  ...actualFirestoreRepository,
  subscribeNamespaceRepository: (options: { onState: (state: TestState) => void }) => {
    repositoryOnState = options.onState;
    return {
      stop: async () => {
        repositoryStops += 1;
      },
      subscribeReceipt: () => () => undefined,
      subscribeCoordinatorCommands: () => () => undefined,
    };
  },
}));

const {
  confirmedGameEvidence,
  createRemoteSyncCoordinator,
  isTerminalOutboxBlock,
  shouldProcessCoordinatorCommand,
} = await import("./snapmatch-sync-coordinator");

async function settleAsyncTeardown(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("Snapmatch remote sync coordinator wiring", () => {
  test("keeps immutable bootstrap commands out of the coordinator replay feed", () => {
    expect(
      shouldProcessCoordinatorCommand(
        { actorSessionId: SESSION_ID, kind: "create-game" },
        SESSION_ID,
      ),
    ).toBe(false);
    expect(
      shouldProcessCoordinatorCommand(
        { actorSessionId: SESSION_ID, kind: "create-session" },
        SESSION_ID,
      ),
    ).toBe(false);
    expect(
      shouldProcessCoordinatorCommand(
        { actorSessionId: SESSION_ID, kind: "set-ready" },
        SESSION_ID,
      ),
    ).toBe(true);
    expect(
      shouldProcessCoordinatorCommand(
        { actorSessionId: OTHER_SESSION_ID, kind: "join-as-performer" },
        SESSION_ID,
      ),
    ).toBe(true);
    expect(
      shouldProcessCoordinatorCommand(
        { actorSessionId: OTHER_SESSION_ID, kind: "set-ready" },
        SESSION_ID,
      ),
    ).toBe(false);
  });

  test("waits through common-document sync until Game evidence is confirmed", () => {
    const commonDocumentsBeforeGame = DurableNamespaceStateSchema.parse({
      namespaceKey: gameNamespace.namespaceKey,
      replicaRecords: [],
      outbox: [],
      projectionCheckpoint: null,
      syncCheckpoint: {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        ...gameNamespace,
        listenerGeneration: 1,
        lastServerRevision: 2,
        lastReceiptId: null,
        lastSuccessfulSyncAt: at(3_000),
        retryCount: 0,
        nextRetryAt: null,
      },
      receipts: [],
      tombstones: [],
      quarantine: [],
      recovery: [],
    });
    expect(confirmedGameEvidence(gameNamespace, commonDocumentsBeforeGame)).toEqual({
      hasConfirmedGameAbsence: false,
      hasConfirmedGameRevision: false,
    });
    expect(
      isTerminalOutboxBlock("missing-game", {
        hasConfirmedGameAbsence: false,
        hasConfirmedGameRevision: false,
      }),
    ).toBe(false);
    expect(
      isTerminalOutboxBlock("missing-game", {
        hasConfirmedGameAbsence: true,
        hasConfirmedGameRevision: false,
      }),
    ).toBe(true);
    expect(
      isTerminalOutboxBlock("stale-revision", {
        hasConfirmedGameAbsence: false,
        hasConfirmedGameRevision: false,
      }),
    ).toBe(false);
    expect(
      isTerminalOutboxBlock("stale-revision", {
        hasConfirmedGameAbsence: false,
        hasConfirmedGameRevision: true,
      }),
    ).toBe(true);
    expect(
      isTerminalOutboxBlock("namespace-mismatch", {
        hasConfirmedGameAbsence: false,
        hasConfirmedGameRevision: false,
      }),
    ).toBe(true);
    expect(
      isTerminalOutboxBlock("retry-not-due", {
        hasConfirmedGameAbsence: false,
        hasConfirmedGameRevision: true,
      }),
    ).toBe(false);
  });

  test("waits for repository receipt reconciliation before publishing synced", async () => {
    const lifecycle: string[] = [];
    const coordinator = createRemoteSyncCoordinator({
      onLifecycle: (state) => lifecycle.push(state.state),
      onState: () => undefined,
      onError: (error) => {
        throw error;
      },
    });

    await coordinator.start(namespace);
    expect(lifecycle).toEqual(["authenticating", "reconciling"]);

    repositoryOnState?.({
      ...emptyState(),
      outbox: [
        {
          status: "acknowledged",
          command: { commandId: COMMAND_ID },
        },
      ],
    });
    expect(lifecycle.at(-1)).toBe("synced");

    await coordinator.stop();
  });

  test("hard-tears down listeners before exposing local-ready on principal loss", async () => {
    repositoryStops = 0;
    authUnsubscribes = 0;
    replicaUnsubscribes = 0;
    const lifecycle: string[] = [];
    const coordinator = createRemoteSyncCoordinator({
      onLifecycle: (state) => lifecycle.push(state.state),
      onState: () => undefined,
      onError: (error) => {
        throw error;
      },
    });

    await coordinator.start(namespace);
    authObserver?.(null);
    await settleAsyncTeardown();

    expect(repositoryStops).toBe(1);
    expect(authUnsubscribes).toBe(1);
    expect(replicaUnsubscribes).toBe(1);
    expect(lifecycle.at(-1)).toBe("local-ready");
    await coordinator.stop();
  });
});
