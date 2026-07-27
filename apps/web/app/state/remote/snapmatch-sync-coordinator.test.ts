import { describe, expect, mock, test } from "bun:test";
import {
  buildReplicaNamespaceKey,
  type Command,
  CommandIdSchema,
  CommandSchema,
  CommittedReplicaRecordSchema,
  CURRENT_SCHEMA_VERSION,
  GameIdSchema,
  GameSchema,
  PlayerSessionIdSchema,
  PURGE_DELAY_MS,
  ReplicaNamespaceSchema,
  ResolvedTimestampSchema,
  RevisionSchema,
} from "@snapmatch/schemas";

import { type DurableNamespaceState, DurableNamespaceStateSchema } from "../storage-schema";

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

let repositoryOnState: ((state: DurableNamespaceState | TestState) => void) | null = null;
let coordinatorCommandsObserver: ((commands: Command[]) => void) | null = null;
let coordinatorFeedSubscriptions = 0;
let coordinatorFeedUnsubscribes = 0;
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
  subscribeNamespaceRepository: (options: {
    onState: (state: DurableNamespaceState | TestState) => void;
  }) => {
    repositoryOnState = options.onState;
    return {
      stop: async () => {
        repositoryStops += 1;
      },
      subscribeReceipt: () => () => undefined,
      subscribeCoordinatorCommands: (observer: (commands: Command[]) => void) => {
        coordinatorCommandsObserver = observer;
        coordinatorFeedSubscriptions += 1;
        return () => {
          coordinatorFeedUnsubscribes += 1;
        };
      },
    };
  },
}));

const {
  confirmedGameEvidence,
  createCommandEffectGate,
  createRemoteSyncCoordinator,
  isActiveCoordinatorGame,
  isTerminalOutboxBlock,
  selectCoordinatorCommandEffects,
  shouldReleaseCommandFeedForCreatorLeave,
  shouldProcessCoordinatorCommand,
  shouldResumeCommandFeedAfterCreatorLeave,
} = await import("./snapmatch-sync-coordinator");

async function settleAsyncTeardown(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function requireCoordinatorCommandsObserver(): (commands: Command[]) => void {
  if (coordinatorCommandsObserver === null) {
    throw new Error("Expected the coordinator command feed to be subscribed");
  }
  return coordinatorCommandsObserver;
}

function activeCoordinatorState(revisionValue: number, now: number) {
  const revision = RevisionSchema.parse(revisionValue);
  const game = GameSchema.parse({
    id: GAME_ID,
    worldId: "main",
    schemaVersion: CURRENT_SCHEMA_VERSION,
    revision,
    createdBySessionId: SESSION_ID,
    coordinatorSessionId: SESSION_ID,
    leftPerformerSessionId: SESSION_ID,
    rightPerformerSessionId: null,
    participantCount: 1,
    audienceCount: 0,
    catalogVersion: 1,
    status: "pending",
    phase: null,
    preparationStartedAt: null,
    preparationEndsAt: null,
    phaseStartedAt: null,
    phaseEndsAt: null,
    currentTurn: "none",
    rosterLockedAt: null,
    matchupSnapshot: null,
    mediaPolicy: null,
    report: null,
    createdAt: at(now - 1_000),
    pendingEndsAt: at(now + 59_000),
    updatedAt: at(now),
    endedAt: null,
    returnToLobbyAt: null,
    expiresAt: null,
    purgeAt: at(now + 59_000 + PURGE_DELAY_MS),
    endReason: null,
    lastAcceptedCommandId: null,
  });
  return DurableNamespaceStateSchema.parse({
    namespaceKey: gameNamespace.namespaceKey,
    replicaRecords: [
      CommittedReplicaRecordSchema.parse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        ...gameNamespace,
        recordKey: `worlds/main/games/${GAME_ID}`,
        entityType: "game",
        entityId: GAME_ID,
        committedRevision: revision,
        committedAt: game.updatedAt,
        expiresAt: null,
        value: game,
      }),
    ],
    outbox: [],
    projectionCheckpoint: null,
    syncCheckpoint: null,
    receipts: [],
    tombstones: [],
    quarantine: [],
    recovery: [],
  });
}

function creatorLeaveCommand(revisionValue: number, now: number) {
  return CommandSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId: "70000000-0000-4000-8000-000000000005",
    actorSessionId: SESSION_ID,
    worldId: "main",
    targetType: "game",
    targetId: GAME_ID,
    gameId: GAME_ID,
    expectedGameRevision: revisionValue,
    expectedGameStatus: "pending",
    expectedGamePhase: null,
    payloadHash: "a".repeat(64),
    clientCreatedAt: at(now),
    submittedAt: at(now + 1),
    notAfter: at(now + 15_000),
    expiresAt: at(now + 15_000),
    purgeAt: at(now + 15_000 + PURGE_DELAY_MS),
    kind: "leave-game",
    payload: {},
  });
}

describe("Snapmatch remote sync coordinator wiring", () => {
  test("shares one command effect between the outbox sender and coordinator feed", async () => {
    let processCount = 0;
    let prepareCount = 0;
    let releaseEffect: (() => void) | undefined;
    const effectResult = { outcome: "rejected" as const };
    const blockedEffect = new Promise<void>((resolve) => {
      releaseEffect = resolve;
    });
    const gate = createCommandEffectGate(async () => {
      processCount += 1;
      await blockedEffect;
      return effectResult;
    });
    const command = { commandId: COMMAND_ID };

    const senderEffect = gate.run(command, async () => {
      prepareCount += 1;
    });
    const feedEffect = gate.run(command, async () => {
      throw new Error("The feed must share the sender's reserved effect");
    });

    expect(feedEffect).toBe(senderEffect);
    releaseEffect?.();
    const [senderResult, feedResult] = await Promise.all([senderEffect, feedEffect]);
    await gate.drain();
    expect(senderResult).toBe(effectResult);
    expect(feedResult).toBe(effectResult);
    expect({ prepareCount, processCount }).toEqual({ prepareCount: 1, processCount: 1 });

    expect(await gate.run(command)).toBe(effectResult);
    expect(processCount).toBe(1);
    gate.clear();
    expect(await gate.run(command)).toBe(effectResult);
    expect(processCount).toBe(2);
  });

  test("owns the command feed only while the coordinator Game is active", () => {
    expect(
      isActiveCoordinatorGame(
        {
          coordinatorSessionId: SESSION_ID,
          endedAt: null,
          returnToLobbyAt: null,
          expiresAt: null,
          endReason: null,
        },
        SESSION_ID,
      ),
    ).toBe(true);
    expect(
      isActiveCoordinatorGame(
        {
          coordinatorSessionId: SESSION_ID,
          endedAt: at(2_000),
          returnToLobbyAt: at(2_000),
          expiresAt: at(2_000),
          endReason: "creator-left",
        },
        SESSION_ID,
      ),
    ).toBe(false);
  });

  test("detects creator leave against the latest Game revision without replacing the feed", async () => {
    coordinatorCommandsObserver = null;
    coordinatorFeedSubscriptions = 0;
    coordinatorFeedUnsubscribes = 0;
    const coordinator = createRemoteSyncCoordinator({
      onLifecycle: () => undefined,
      onState: () => undefined,
      onError: () => undefined,
    });
    const now = Date.now();

    await coordinator.start(gameNamespace);
    repositoryOnState?.(activeCoordinatorState(2, now));
    const installedObserver = requireCoordinatorCommandsObserver();
    expect(coordinatorFeedSubscriptions).toBe(1);

    repositoryOnState?.(activeCoordinatorState(3, now + 1));
    expect(requireCoordinatorCommandsObserver()).toBe(installedObserver);
    expect(coordinatorFeedSubscriptions).toBe(1);

    installedObserver([creatorLeaveCommand(3, now + 2)]);
    expect(coordinatorFeedUnsubscribes).toBe(1);

    await coordinator.stop();
  });

  test("releases the feed before an exact active creator leave revokes query authority", () => {
    const revision = RevisionSchema.parse(2);
    const game = {
      id: GAME_ID,
      revision,
      status: "pending" as const,
      phase: null,
      leftPerformerSessionId: SESSION_ID,
    };
    const creatorLeave = {
      actorSessionId: SESSION_ID,
      kind: "leave-game" as const,
      gameId: GAME_ID,
      expectedGameRevision: revision,
      expectedGameStatus: "pending" as const,
      expectedGamePhase: null,
      notAfter: at(5_000),
    };

    expect(shouldReleaseCommandFeedForCreatorLeave(creatorLeave, game, 4_000)).toBe(true);
    expect(
      shouldReleaseCommandFeedForCreatorLeave(
        { ...creatorLeave, actorSessionId: OTHER_SESSION_ID },
        game,
        4_000,
      ),
    ).toBe(false);
    expect(shouldReleaseCommandFeedForCreatorLeave(creatorLeave, game, 5_000)).toBe(false);
  });

  test("stops a delivered command page at creator leave and resumes only when rejected", () => {
    const revision = RevisionSchema.parse(2);
    const game = {
      id: GAME_ID,
      revision,
      status: "pending" as const,
      phase: null,
      leftPerformerSessionId: SESSION_ID,
    };
    const creatorLeave = {
      commandId: CommandIdSchema.parse("70000000-0000-4000-8000-000000000002"),
      actorSessionId: SESSION_ID,
      kind: "leave-game" as const,
      gameId: GAME_ID,
      expectedGameRevision: revision,
      expectedGameStatus: "pending" as const,
      expectedGamePhase: null,
      notAfter: at(5_000),
    };
    const earlierJoin = {
      ...creatorLeave,
      commandId: CommandIdSchema.parse("70000000-0000-4000-8000-000000000003"),
      actorSessionId: OTHER_SESSION_ID,
      kind: "join-as-performer" as const,
    };
    const laterJoin = {
      ...earlierJoin,
      commandId: CommandIdSchema.parse("70000000-0000-4000-8000-000000000004"),
    };

    const effects = selectCoordinatorCommandEffects(
      [earlierJoin, creatorLeave, laterJoin],
      SESSION_ID,
      game,
      4_000,
    );
    expect(effects.map(({ command }) => command.commandId)).toEqual([
      earlierJoin.commandId,
      creatorLeave.commandId,
    ]);
    expect(effects.map(({ releasesCommandFeed }) => releasesCommandFeed)).toEqual([false, true]);
    expect(
      selectCoordinatorCommandEffects(
        [earlierJoin, creatorLeave, laterJoin],
        SESSION_ID,
        game,
        4_000,
        new Set([creatorLeave.commandId]),
      ).map(({ command }) => command.commandId),
    ).toEqual([earlierJoin.commandId, creatorLeave.commandId, laterJoin.commandId]);
    expect(shouldResumeCommandFeedAfterCreatorLeave({ outcome: "rejected" })).toBe(true);
    expect(shouldResumeCommandFeedAfterCreatorLeave({ outcome: "accepted" })).toBe(false);
  });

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
