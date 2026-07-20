import { type ReplicaNamespace, ReplicaNamespaceSchema } from "@snapmatch/schemas";

export type SessionSyncPort = {
  start: (namespace: ReplicaNamespace) => Promise<void>;
  stop: () => Promise<void>;
  wake: () => void;
};

export type SharedSessionSyncLane = {
  setHostNamespace: (namespace: ReplicaNamespace | null) => Promise<void>;
  runtimePort: SessionSyncPort;
  releaseRuntime: () => Promise<void>;
  suspend: () => Promise<void>;
};

function parseLobbyNamespace(rawNamespace: unknown): ReplicaNamespace {
  const namespace = ReplicaNamespaceSchema.parse(rawNamespace);
  if (namespace.gameId !== null) {
    throw new TypeError("The shared session lane accepts only a lobby namespace");
  }
  return namespace;
}

function hasSameSessionIdentity(left: ReplicaNamespace, right: ReplicaNamespace): boolean {
  return (
    left.authUid === right.authUid &&
    left.worldId === right.worldId &&
    left.playerSessionId === right.playerSessionId
  );
}

/**
 * Gives pointer hydration and the named-session runtime one serialized lobby
 * coordinator. Runtime ownership is authoritative until it is released or a
 * different durable session identity becomes active.
 */
export function createSharedSessionSyncLane(coordinator: SessionSyncPort): SharedSessionSyncLane {
  let hostNamespace: ReplicaNamespace | null = null;
  let runtimeNamespace: ReplicaNamespace | null = null;
  let runtimeIdentity: ReplicaNamespace | null = null;
  let runtimeOwnsLane = false;
  let suspended = false;
  let activeNamespaceKey: string | null = null;
  let requestedReconciliation = 0;
  let transition = Promise.resolve();

  const desiredNamespace = () => {
    if (suspended) return null;
    return runtimeOwnsLane ? runtimeNamespace : hostNamespace;
  };

  const reconcile = (): Promise<void> => {
    requestedReconciliation += 1;
    const request = requestedReconciliation;
    const run = transition
      .catch(() => undefined)
      .then(async () => {
        if (request !== requestedReconciliation) return;
        const desired = desiredNamespace();
        if (desired?.namespaceKey === activeNamespaceKey) return;

        if (desired === null) {
          if (activeNamespaceKey !== null) {
            activeNamespaceKey = null;
            await coordinator.stop();
          }
          return;
        }

        activeNamespaceKey = null;
        try {
          // Coordinator.start owns the hard stop barrier before every switch.
          await coordinator.start(desired);
        } catch (error) {
          await coordinator.stop().catch(() => undefined);
          throw error;
        }
        if (request !== requestedReconciliation) {
          await coordinator.stop();
          return;
        }
        activeNamespaceKey = desired.namespaceKey;
      });
    transition = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  return {
    setHostNamespace(rawNamespace) {
      const next = rawNamespace === null ? null : parseLobbyNamespace(rawNamespace);
      if (
        next !== null &&
        runtimeOwnsLane &&
        runtimeIdentity !== null &&
        !hasSameSessionIdentity(next, runtimeIdentity)
      ) {
        runtimeOwnsLane = false;
        runtimeNamespace = null;
        runtimeIdentity = null;
      }
      suspended = false;
      hostNamespace = next;
      return reconcile();
    },
    runtimePort: {
      start(rawNamespace) {
        const next = parseLobbyNamespace(rawNamespace);
        suspended = false;
        runtimeOwnsLane = true;
        runtimeNamespace = next;
        runtimeIdentity = next;
        return reconcile();
      },
      stop() {
        runtimeOwnsLane = true;
        runtimeNamespace = null;
        return reconcile();
      },
      wake() {
        if (activeNamespaceKey !== null) coordinator.wake();
      },
    },
    releaseRuntime() {
      runtimeOwnsLane = false;
      runtimeNamespace = null;
      runtimeIdentity = null;
      return reconcile();
    },
    suspend() {
      suspended = true;
      hostNamespace = null;
      runtimeOwnsLane = false;
      runtimeNamespace = null;
      runtimeIdentity = null;
      return reconcile();
    },
  };
}
