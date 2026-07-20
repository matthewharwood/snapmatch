import {
  type ActiveSessionPointer,
  buildReplicaNamespaceKey,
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
  activeSessionPointerAtom,
  appStore,
  reconcileDurableProjectionAtom,
  remoteProjectionAtom,
  syncLifecycleAtom,
  uiClockEpochMillisecondsAtom,
} from "~/state/atoms";
import type { HydratedState } from "~/state/hydration";
import { setActiveSessionPointer } from "~/state/persist";
import {
  type BrowserSessionController,
  createBrowserSessionController,
} from "./browser-session-controller";
import { pointerForConfirmedPlayerSession } from "./player-pointer-transition";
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
import {
  createRemoteSyncCoordinator,
  type RemoteSyncCoordinator,
} from "./snapmatch-sync-coordinator";

const CLOCK_INTERVAL_MS = 250;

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

      const gameNamespace =
        pointer?.gameId === null || pointer === null ? null : ReplicaNamespaceSchema.parse(pointer);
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
export async function startBrowserSession(displayName: unknown) {
  const controller = getBrowserSessionController();
  if (controller === null) throw new Error("Remote session state is disabled");
  return controller.start(displayName);
}

export async function abandonBrowserSession(reason?: "user-request" | "session-rotation") {
  const controller = getBrowserSessionController();
  if (controller === null) throw new Error("Remote session state is disabled");
  return controller.abandon(reason);
}

/** Wake every durable sender; prospective Game state remains projection-free. */
export function wakeRemoteSync(): void {
  getSessionSyncLane().runtimePort.wake();
  if (prospectiveGameSyncLane !== null) {
    void prospectiveGameSyncLane.wake().catch(publishOffline);
  }
  gameCoordinator?.wake();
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
  const offeredHydratedProspectiveNamespaces = useRef(new Set<string>());

  useEffect(() => {
    const controller = getBrowserSessionController();
    if (controller === null) return;
    void controller.resumeStored().catch(publishOffline);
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
        const candidates = selectProspectiveGameNamespaces(
          activePointer,
          hydratedState.outbox.values(),
        );
        for (const namespace of candidates) {
          if (cancelled) return;
          if (offeredHydratedProspectiveNamespaces.current.has(namespace.namespaceKey)) continue;
          offeredHydratedProspectiveNamespaces.current.add(namespace.namespaceKey);
          await getProspectiveGameSyncLane().offer(namespace);
        }
      })
      .catch(publishOffline);
    return () => {
      cancelled = true;
      void requestRemoteSync(null);
    };
  }, [activePointer, hydratedState]);
}
