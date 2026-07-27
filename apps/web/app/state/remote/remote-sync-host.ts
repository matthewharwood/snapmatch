import {
  type ActiveSessionPointer,
  buildReplicaNamespaceKey,
  type Command,
  type Game,
  type PlayerSession,
  ReplicaNamespaceSchema,
  ResolvedTimestampSchema,
  type SyncLifecycle,
  SyncLifecycleSchema,
} from "@snapmatch/schemas";
import { useAtomValue, useSetAtom } from "jotai";
import { useEffect, useRef } from "react";

import { firebaseEnv } from "~/env";
import {
  activeGameAtom,
  activeSessionPointerAtom,
  appStore,
  currentPlayerSessionAtom,
  enqueueOptimisticCommandAtom,
  reconcileDurableProjectionAtom,
  remoteProjectionAtom,
  syncLifecycleAtom,
  uiClockEpochMillisecondsAtom,
} from "~/state/atoms";
import type { HydratedState } from "~/state/hydration";
import {
  listOwnedReplicaNamespaces,
  readNamespaceState,
  setActiveSessionPointer,
} from "~/state/persist";
import {
  type BrowserSessionController,
  createBrowserSessionController,
} from "./browser-session-controller";
import { getFirestoreClient } from "./firebase-client";
import { decideMembershipForDesiredGame } from "./membership-reconciliation";
import {
  gameNamespaceForPointer,
  pointerForConfirmedPlayerSession,
} from "./player-pointer-transition";
import {
  createProspectiveGameSyncLane,
  type ProspectiveGameSyncLane,
  selectProspectiveGameNamespaces,
  subscribeProspectiveGameOutbox,
} from "./prospective-game-sync-lane";
import {
  createSharedSessionSyncLane,
  type SessionSyncPort,
  type SharedSessionSyncLane,
} from "./shared-session-sync-lane";
import { discoverPendingGame } from "./snapmatch-firestore-repository";
import {
  type GameCommandIntent,
  prepareGameCommand,
  waitForGameCommandSettlement as waitForDurableGameCommandSettlement,
} from "./snapmatch-game-command";
import {
  createRemoteSyncCoordinator,
  type RemoteSyncCoordinator,
} from "./snapmatch-sync-coordinator";

const CLOCK_INTERVAL_MS = 250;
const LOBBY_SESSION_CONFIRMATION_TIMEOUT_MS = 20_000;
const MEMBERSHIP_RETRY_DELAY_MS = 100;

let sessionCoordinator: RemoteSyncCoordinator | null = null;
let gameCoordinator: RemoteSyncCoordinator | null = null;
let prospectiveGameCoordinator: RemoteSyncCoordinator | null = null;
let prospectiveGameSyncLane: ProspectiveGameSyncLane | null = null;
let sessionSyncLane: SharedSessionSyncLane | null = null;
let browserSessionController: BrowserSessionController | null = null;
let activeGameNamespaceKey: string | null = null;
let transition = Promise.resolve();
let requestedTransition = 0;
let pointerTransition = Promise.resolve();
let lobbyReconciliation: {
  playerSessionId: string;
  promise: Promise<PlayerSession>;
} | null = null;
let leaveEnqueue: {
  gameId: string;
  promise: Promise<Command | null>;
} | null = null;

function publishLifecycle(lifecycle: SyncLifecycle): void {
  appStore.set(syncLifecycleAtom, lifecycle);
}

function publishOffline(error: unknown): void {
  console.error("remote-sync: coordinator failed", error);
  const since = ResolvedTimestampSchema.parse({
    state: "resolved",
    epochMilliseconds: Date.now(),
  });
  publishLifecycle(SyncLifecycleSchema.parse({ state: "offline", since }));
}

function transitionPointerFromConfirmedPlayer(
  sourceNamespace: ReturnType<typeof ReplicaNamespaceSchema.parse>,
  player: PlayerSession,
): Promise<void> {
  pointerTransition = pointerTransition
    .catch(publishOffline)
    .then(async () => {
      const pointer = appStore.get(activeSessionPointerAtom);
      if (pointer === null || pointer.namespaceKey !== sourceNamespace.namespaceKey) return;
      const nextPointer = pointerForConfirmedPlayerSession(pointer, player);
      if (nextPointer === null) return;
      await setActiveSessionPointer(nextPointer);
      if (appStore.get(activeSessionPointerAtom)?.namespaceKey === sourceNamespace.namespaceKey) {
        appStore.set(activeSessionPointerAtom, nextPointer);
      }
    })
    .catch(publishOffline);
  return pointerTransition;
}

function createCoordinator(): RemoteSyncCoordinator {
  return createRemoteSyncCoordinator({
    onLifecycle: publishLifecycle,
    onState: (state) => {
      void browserSessionController?.observeDurableState(state).catch(publishOffline);
      if (appStore.get(activeSessionPointerAtom)?.namespaceKey === state.namespaceKey) {
        appStore.set(reconcileDurableProjectionAtom, state);
      }
    },
    onError: publishOffline,
    onPlayerSessionConfirmed: transitionPointerFromConfirmedPlayer,
  });
}

function createProspectiveCoordinator(): RemoteSyncCoordinator {
  return createRemoteSyncCoordinator({
    onLifecycle: publishLifecycle,
    onState: (state) => {
      const observation = prospectiveGameSyncLane?.observeState(state);
      if (observation !== undefined) void observation.catch(publishOffline);
    },
    onError: publishOffline,
  });
}

function publishSessionRuntimePointer(
  pointer: ActiveSessionPointer | null,
  previouslyOwnedPointer: ActiveSessionPointer | null,
): void {
  const current = appStore.get(activeSessionPointerAtom);
  if (pointer === null) {
    if (
      previouslyOwnedPointer !== null &&
      current?.tabClaimIdHash === previouslyOwnedPointer.tabClaimIdHash &&
      current.playerSessionId === previouslyOwnedPointer.playerSessionId
    ) {
      appStore.set(activeSessionPointerAtom, null);
      appStore.set(remoteProjectionAtom, null);
    }
    return;
  }
  const sameIdentity =
    current !== null &&
    current.tabClaimIdHash === pointer.tabClaimIdHash &&
    current.authUid === pointer.authUid &&
    current.worldId === pointer.worldId &&
    current.playerSessionId === pointer.playerSessionId;
  if (
    sameIdentity &&
    (current.updatedAt.epochMilliseconds >= pointer.updatedAt.epochMilliseconds ||
      (current.gameId !== null && pointer.gameId === null))
  ) {
    return;
  }
  appStore.set(activeSessionPointerAtom, pointer);
}

function getBrowserSessionController(): BrowserSessionController | null {
  if (!firebaseEnv.domainSyncEnabled) return null;
  browserSessionController ??= createBrowserSessionController({
    sync: remoteSessionSyncPort,
    onPointer: publishSessionRuntimePointer,
    onError: publishOffline,
  });
  return browserSessionController;
}

function getSessionCoordinator(): RemoteSyncCoordinator {
  sessionCoordinator ??= createCoordinator();
  return sessionCoordinator;
}

function getGameCoordinator(): RemoteSyncCoordinator {
  gameCoordinator ??= createCoordinator();
  return gameCoordinator;
}

function ownsProspectiveNamespace(
  pointer: ActiveSessionPointer | null,
  namespace: ReturnType<typeof ReplicaNamespaceSchema.parse>,
): boolean {
  return (
    pointer !== null &&
    pointer.gameId === null &&
    pointer.authUid === namespace.authUid &&
    pointer.worldId === namespace.worldId &&
    pointer.playerSessionId === namespace.playerSessionId
  );
}

function getProspectiveGameSyncLane(): ProspectiveGameSyncLane {
  if (prospectiveGameSyncLane !== null) return prospectiveGameSyncLane;
  prospectiveGameCoordinator = createProspectiveCoordinator();
  prospectiveGameSyncLane = createProspectiveGameSyncLane(prospectiveGameCoordinator);
  void subscribeProspectiveGameOutbox((namespace) => {
    if (!firebaseEnv.domainSyncEnabled) return;
    const pointer = appStore.get(activeSessionPointerAtom);
    if (!ownsProspectiveNamespace(pointer, namespace)) return;
    const lane = prospectiveGameSyncLane;
    if (lane === null) return;
    void lane
      .resume()
      .then(() => {
        if (!ownsProspectiveNamespace(appStore.get(activeSessionPointerAtom), namespace)) return;
        return lane.offer(namespace);
      })
      .catch(publishOffline);
  });
  return prospectiveGameSyncLane;
}

function getSessionSyncLane(): SharedSessionSyncLane {
  sessionSyncLane ??= createSharedSessionSyncLane(getSessionCoordinator());
  return sessionSyncLane;
}

async function reconcileGameLane(
  namespace: ReturnType<typeof ReplicaNamespaceSchema.parse> | null,
): Promise<void> {
  if (namespace?.namespaceKey === activeGameNamespaceKey) return;
  activeGameNamespaceKey = null;
  if (gameCoordinator !== null) await gameCoordinator.stop();
  if (namespace === null) return;
  try {
    await getGameCoordinator().start(namespace);
    activeGameNamespaceKey = namespace.namespaceKey;
  } catch (error) {
    await gameCoordinator?.stop().catch(() => undefined);
    throw error;
  }
}

function lobbyNamespace(pointer: ActiveSessionPointer) {
  return ReplicaNamespaceSchema.parse({
    namespaceKey: buildReplicaNamespaceKey({ ...pointer, gameId: null }),
    authUid: pointer.authUid,
    worldId: pointer.worldId,
    playerSessionId: pointer.playerSessionId,
    gameId: null,
  });
}

export function selectMostRecentSessionPointer(
  hydratedState: HydratedState,
): ActiveSessionPointer | null {
  let selected: ActiveSessionPointer | null = null;
  for (const candidate of hydratedState.activeSessionPointers.values()) {
    if (
      selected === null ||
      candidate.updatedAt.epochMilliseconds > selected.updatedAt.epochMilliseconds ||
      (candidate.updatedAt.epochMilliseconds === selected.updatedAt.epochMilliseconds &&
        candidate.tabClaimIdHash.localeCompare(selected.tabClaimIdHash) < 0)
    ) {
      selected = candidate;
    }
  }
  return selected;
}

export function requestRemoteSync(pointer: ActiveSessionPointer | null): Promise<void> {
  requestedTransition += 1;
  const request = requestedTransition;
  transition = transition
    .catch(publishOffline)
    .then(async () => {
      if (request !== requestedTransition) return;
      if (!firebaseEnv.domainSyncEnabled) {
        await Promise.all([
          getSessionSyncLane().suspend(),
          prospectiveGameSyncLane?.suspend(),
          reconcileGameLane(null),
        ]);
        if (request === requestedTransition) {
          publishLifecycle(SyncLifecycleSchema.parse({ state: "local-ready" }));
        }
        return;
      }

      const gameNamespace = pointer === null ? null : gameNamespaceForPointer(pointer);
      const prospectiveLane = getProspectiveGameSyncLane();
      let gameTransition: Promise<void>;
      if (pointer === null) {
        gameTransition = Promise.all([prospectiveLane.suspend(), reconcileGameLane(null)]).then(
          () => undefined,
        );
      } else if (gameNamespace === null) {
        gameTransition = Promise.all([prospectiveLane.resume(), reconcileGameLane(null)]).then(
          () => undefined,
        );
      } else {
        gameTransition = prospectiveLane.handoffToConfirmed(gameNamespace, reconcileGameLane);
      }
      await Promise.all([
        getSessionSyncLane().setHostNamespace(pointer === null ? null : lobbyNamespace(pointer)),
        gameTransition,
      ]);
    })
    .catch(publishOffline);
  return transition;
}

/** The named-session runtime shares the host's one serialized lobby coordinator. */
export const remoteSessionSyncPort: SessionSyncPort = {
  start: (namespace) => getSessionSyncLane().runtimePort.start(namespace),
  stop: () => getSessionSyncLane().runtimePort.stop(),
  wake: () => getSessionSyncLane().runtimePort.wake(),
};

/** Route controllers call this only after the root hydration boundary resolves. */
export async function startBrowserSession(displayName?: unknown) {
  const controller = getBrowserSessionController();
  if (controller === null) throw new Error("Remote session state is disabled");
  return controller.start(displayName);
}

function confirmedLobbyPlayer(playerSessionId: string): PlayerSession | null {
  const pointer = appStore.get(activeSessionPointerAtom);
  const player = appStore.get(currentPlayerSessionAtom);
  if (
    pointer?.playerSessionId !== playerSessionId ||
    pointer.gameId !== null ||
    player?.id !== playerSessionId ||
    player.state !== "lobby"
  ) {
    return null;
  }
  return player;
}

function waitForMembershipRetry(): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, MEMBERSHIP_RETRY_DELAY_MS);
  });
}

function pendingLeaveCommand(gameId: Game["id"]): Command | null {
  const entry = appStore
    .get(remoteProjectionAtom)
    ?.outbox.find(
      (candidate) =>
        (candidate.status === "queued" ||
          candidate.status === "sending" ||
          candidate.status === "acknowledged") &&
        candidate.command.kind === "leave-game" &&
        candidate.command.gameId === gameId,
    );
  return entry?.command ?? null;
}

/**
 * Queues at most one leave for the confirmed pending membership. This is safe
 * to call from route blockers and pagehide; it never waits for network receipt.
 */
export function queueCurrentGameLeave(expectedGameId?: Game["id"]): Promise<Command | null> {
  const decision = decideMembershipForDesiredGame(
    appStore.get(activeSessionPointerAtom),
    appStore.get(currentPlayerSessionAtom),
    appStore.get(activeGameAtom),
    null,
  );
  if (
    decision.state !== "leave-game" ||
    (expectedGameId !== undefined && decision.gameId !== expectedGameId)
  ) {
    return Promise.resolve(null);
  }
  const queued = pendingLeaveCommand(decision.gameId);
  if (queued !== null) return Promise.resolve(queued);
  if (leaveEnqueue !== null) return leaveEnqueue.promise;

  const promise = submitGameCommandIntent({
    kind: "leave-game",
    gameId: decision.gameId,
    expectedGameRevision: decision.expectedGameRevision,
  });
  leaveEnqueue = { gameId: decision.gameId, promise };
  const clearEnqueue = () => {
    if (leaveEnqueue?.promise === promise) leaveEnqueue = null;
  };
  void promise.then(clearEnqueue, clearEnqueue);
  return promise;
}

async function waitForSettlementUntil(command: Command, deadline: number) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("Timed out while returning your player session to the lobby");
  const abortController = new AbortController();
  const timeout = globalThis.setTimeout(() => abortController.abort(), remaining);
  try {
    return await waitForGameCommandSettlement(command, abortController.signal);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("Timed out while returning your player session to the lobby", {
        cause: error,
      });
    }
    throw error;
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

async function reconcileLobbyPlayerSession(playerSessionId: string): Promise<PlayerSession> {
  const deadline = Date.now() + LOBBY_SESSION_CONFIRMATION_TIMEOUT_MS;
  let acceptedLeaveGameId: Game["id"] | null = null;
  while (Date.now() < deadline) {
    const confirmed = confirmedLobbyPlayer(playerSessionId);
    if (confirmed !== null) return confirmed;

    const decision = decideMembershipForDesiredGame(
      appStore.get(activeSessionPointerAtom),
      appStore.get(currentPlayerSessionAtom),
      appStore.get(activeGameAtom),
      null,
      acceptedLeaveGameId,
    );
    if (decision.state === "leave-game") {
      // oxlint-disable-next-line react-doctor/async-await-in-loop -- Exact leave settlement must precede the next authoritative membership decision.
      const command = await queueCurrentGameLeave(decision.gameId);
      if (command !== null) {
        const settlement = await waitForSettlementUntil(command, deadline);
        if (settlement.status === "dead-letter") {
          throw new Error(settlement.lastError ?? "The leave command could not be delivered");
        }
        if (settlement.status === "quarantined") {
          throw new Error(settlement.lastError ?? "The leave command could not be verified");
        }
        acceptedLeaveGameId = settlement.status === "acknowledged" ? decision.gameId : null;
      }
    }
    await waitForMembershipRetry();
  }
  throw new Error("Your player session could not return to the lobby. Check the connection.");
}

/**
 * Action handlers use this to bridge the short gap between the local UUID/name
 * claim becoming durable and the exact server-confirmed lobby PlayerSession
 * reaching IDB/Jotai. A confirmed pending-Game membership is first returned
 * through one durable leave command, including late joins acknowledged after
 * the route that requested them has already exited.
 */
export async function ensureLobbyPlayerSession(): Promise<PlayerSession> {
  const session = await startBrowserSession();
  const playerSessionId = session.pointer.playerSessionId;
  const confirmed = confirmedLobbyPlayer(playerSessionId);
  if (confirmed !== null) return confirmed;

  if (lobbyReconciliation?.playerSessionId === playerSessionId) {
    return lobbyReconciliation.promise;
  }
  const promise = reconcileLobbyPlayerSession(playerSessionId);
  lobbyReconciliation = { playerSessionId, promise };
  try {
    return await promise;
  } finally {
    if (lobbyReconciliation?.promise === promise) lobbyReconciliation = null;
  }
}

export async function abandonBrowserSession(reason?: "user-request" | "session-rotation") {
  const controller = getBrowserSessionController();
  if (controller === null) throw new Error("Remote session state is disabled");
  return controller.abandon(reason);
}

/**
 * The UI submits intent here; command identity, hashing, IDB persistence, and
 * sender wake-up remain behind the application boundary.
 */
export async function submitGameCommandIntent(intent: GameCommandIntent): Promise<Command> {
  if (!firebaseEnv.domainSyncEnabled) throw new Error("Remote Game state is disabled");
  const pointer = appStore.get(activeSessionPointerAtom);
  if (pointer === null) throw new Error("A Player session is required before entering a Game");
  const player = appStore.get(currentPlayerSessionAtom);
  if (player === null) throw new Error("Wait for the Player session to be confirmed");
  if (intent.kind === "leave-game" ? player.state !== "game" : player.state !== "lobby") {
    throw new Error("The Player session is not in the required Game lifecycle state");
  }
  const prepared = await prepareGameCommand(pointer, intent);
  await appStore.set(enqueueOptimisticCommandAtom, prepared.persistence);
  wakeRemoteSync();
  return prepared.command;
}

/** Resolves only after the exact durable receipt (or terminal local failure) is observable. */
export async function waitForGameCommandSettlement(command: Command, signal?: AbortSignal) {
  const pointer = appStore.get(activeSessionPointerAtom);
  if (pointer === null) throw new Error("A Player session is required to settle a Game command");
  return waitForDurableGameCommandSettlement(
    pointer,
    command,
    signal === undefined ? {} : { signal },
  );
}

/** Hydrates an exact invite through Firestore -> Zod -> IDB -> Jotai. */
export async function discoverInvitedGame(gameId: unknown): Promise<Game | null> {
  if (!firebaseEnv.domainSyncEnabled) throw new Error("Remote Game state is disabled");
  const pointer = appStore.get(activeSessionPointerAtom);
  if (pointer === null) throw new Error("A Player session is required before joining a Game");
  const player = appStore.get(currentPlayerSessionAtom);
  if (player === null || player.state !== "lobby") {
    throw new Error("Wait for the lobby Player session to be confirmed");
  }
  if (pointer.gameId !== null) throw new Error("Leave the active Game before opening an invite");
  const firestore = getFirestoreClient();
  if (firestore === null) throw new Error("Firestore is unavailable");
  const namespace = lobbyNamespace(pointer);
  const discovery = await discoverPendingGame(firestore, namespace, gameId);
  if (discovery === null) return null;
  if (appStore.get(activeSessionPointerAtom)?.namespaceKey === namespace.namespaceKey) {
    appStore.set(reconcileDurableProjectionAtom, discovery.state);
  }
  return discovery.game;
}

/** Wake every durable sender; prospective Game state remains projection-free. */
export function wakeRemoteSync(): void {
  getSessionSyncLane().runtimePort.wake();
  if (prospectiveGameSyncLane !== null) {
    void prospectiveGameSyncLane.wake().catch(publishOffline);
  }
  gameCoordinator?.wake();
}

async function offerOwnedProspectiveGameNamespaces(
  pointer: ActiveSessionPointer,
  cancelled: () => boolean,
): Promise<void> {
  const namespaces = await listOwnedReplicaNamespaces({
    authUid: pointer.authUid,
    worldId: pointer.worldId,
    playerSessionId: pointer.playerSessionId,
  });
  const states = await Promise.all(
    namespaces.map((namespace) => readNamespaceState(namespace.namespaceKey)),
  );
  const candidates = selectProspectiveGameNamespaces(
    pointer,
    states.flatMap((state) => state.outbox),
  );
  for (const namespace of candidates) {
    if (cancelled()) return;
    await getProspectiveGameSyncLane().offer(namespace);
  }
}

/**
 * Starts domain sync only after the root IDB Suspense boundary has resolved.
 * The UI clock is intentionally memory-only and pauses while the page is hidden.
 */
export function usePostHydrationRuntime(hydratedState: HydratedState): void {
  const activePointer = useAtomValue(activeSessionPointerAtom);
  const setActivePointer = useSetAtom(activeSessionPointerAtom);
  const setClock = useSetAtom(uiClockEpochMillisecondsAtom);
  const restoredPointer = useRef(false);

  useEffect(() => {
    const controller = getBrowserSessionController();
    if (controller === null) return;
    void controller
      .resumeStored()
      .then((session) => session ?? controller.start())
      .catch(publishOffline);
    return () => {
      void controller.stop().catch(publishOffline);
    };
  }, []);

  useEffect(() => {
    if (restoredPointer.current) return;
    restoredPointer.current = true;
    if (activePointer !== null) return;
    // With domain sync enabled, only the validated tab claim runtime may
    // publish a pointer. A bare origin-wide IDB row is not session ownership.
    if (firebaseEnv.domainSyncEnabled) return;
    const pointer = selectMostRecentSessionPointer(hydratedState);
    if (pointer !== null) setActivePointer(pointer);
  }, [activePointer, hydratedState, setActivePointer]);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") setClock(Date.now());
    };
    tick();
    const timer = window.setInterval(tick, CLOCK_INTERVAL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [setClock]);

  useEffect(() => {
    let cancelled = false;
    void requestRemoteSync(activePointer)
      .then(async () => {
        if (
          cancelled ||
          !firebaseEnv.domainSyncEnabled ||
          activePointer === null ||
          activePointer.gameId !== null
        ) {
          return;
        }
        await offerOwnedProspectiveGameNamespaces(activePointer, () => cancelled);
      })
      .catch(publishOffline);
    return () => {
      cancelled = true;
      void requestRemoteSync(null);
    };
  }, [activePointer]);
}
