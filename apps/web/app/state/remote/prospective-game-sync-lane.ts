import {
  type ActiveSessionPointer,
  type OutboxEntry,
  OutboxEntrySchema,
  type ReplicaNamespace,
  ReplicaNamespaceSchema,
} from "@snapmatch/schemas";

import type { DurableNamespaceState } from "../storage-schema";

const MAX_PROSPECTIVE_GAME_NAMESPACES = 8;
const ESTABLISHMENT_COMMAND_KINDS = new Set<OutboxEntry["command"]["kind"]>([
  "create-game",
  "join-as-performer",
  "join-as-audience",
]);

type ProspectiveGameSyncPort = {
  start: (namespace: ReplicaNamespace) => Promise<void>;
  stop: () => Promise<void>;
  wake: () => void;
};

type ConfirmedGameStarter = (namespace: ReplicaNamespace) => Promise<void>;

export type ProspectiveGameSyncLane = {
  resume: () => Promise<void>;
  offer: (namespace: ReplicaNamespace) => Promise<void>;
  observeState: (state: DurableNamespaceState) => Promise<void>;
  wake: () => Promise<void>;
  suspend: () => Promise<void>;
  handoffToConfirmed: (
    namespace: ReplicaNamespace,
    startConfirmed: ConfirmedGameStarter,
  ) => Promise<void>;
};

type PendingNamespace = {
  namespace: ReplicaNamespace;
  version: number;
};

type ProspectiveOutboxListener = (namespace: ReplicaNamespace) => void;

const prospectiveOutboxListeners = new Set<ProspectiveOutboxListener>();
const bufferedProspectiveNamespaces = new Map<string, ReplicaNamespace>();

function namespaceFromEntry(entry: OutboxEntry): ReplicaNamespace {
  return ReplicaNamespaceSchema.parse({
    namespaceKey: entry.namespaceKey,
    authUid: entry.authUid,
    worldId: entry.worldId,
    playerSessionId: entry.playerSessionId,
    gameId: entry.gameId,
  });
}

function parseGameNamespace(rawNamespace: unknown): ReplicaNamespace {
  const namespace = ReplicaNamespaceSchema.parse(rawNamespace);
  if (namespace.gameId === null) {
    throw new TypeError("The prospective Game lane accepts only a Game namespace");
  }
  return namespace;
}

function isPendingEstablishmentEntry(entry: OutboxEntry): boolean {
  return (
    entry.gameId !== null &&
    (entry.status === "queued" || entry.status === "sending") &&
    ESTABLISHMENT_COMMAND_KINDS.has(entry.command.kind)
  );
}

function isOwnedByLobbyPointer(pointer: ActiveSessionPointer, entry: OutboxEntry): boolean {
  return (
    pointer.gameId === null &&
    pointer.authUid === entry.authUid &&
    pointer.worldId === entry.worldId &&
    pointer.playerSessionId === entry.playerSessionId
  );
}

/**
 * Finds durable Game-establishment work owned by the current lobby session.
 * The returned namespaces are sender inputs only; they are never UI projections.
 */
export function selectProspectiveGameNamespaces(
  pointer: ActiveSessionPointer | null,
  entries: Iterable<OutboxEntry>,
): ReplicaNamespace[] {
  if (pointer === null || pointer.gameId !== null) return [];
  const orderedEntries = [...entries]
    .filter((entry) => isPendingEstablishmentEntry(entry) && isOwnedByLobbyPointer(pointer, entry))
    .toSorted(
      (left, right) =>
        left.orderingEpochMilliseconds - right.orderingEpochMilliseconds ||
        left.command.commandId.localeCompare(right.command.commandId),
    );
  const namespaces = new Map<string, ReplicaNamespace>();
  for (const entry of orderedEntries) {
    if (namespaces.has(entry.namespaceKey)) continue;
    namespaces.set(entry.namespaceKey, namespaceFromEntry(entry));
    if (namespaces.size === MAX_PROSPECTIVE_GAME_NAMESPACES) break;
  }
  return [...namespaces.values()];
}

/** Emits only after the optimistic command and checkpoint have committed atomically to IDB. */
export function notifyProspectiveGameOutbox(rawEntry: unknown): void {
  const entry = OutboxEntrySchema.parse(rawEntry);
  if (!isPendingEstablishmentEntry(entry)) return;
  const namespace = namespaceFromEntry(entry);
  if (prospectiveOutboxListeners.size === 0) {
    if (
      bufferedProspectiveNamespaces.has(namespace.namespaceKey) ||
      bufferedProspectiveNamespaces.size < MAX_PROSPECTIVE_GAME_NAMESPACES
    ) {
      bufferedProspectiveNamespaces.set(namespace.namespaceKey, namespace);
    }
    return;
  }
  for (const listener of prospectiveOutboxListeners) listener(namespace);
}

export function subscribeProspectiveGameOutbox(listener: ProspectiveOutboxListener): () => void {
  prospectiveOutboxListeners.add(listener);
  for (const namespace of bufferedProspectiveNamespaces.values()) listener(namespace);
  bufferedProspectiveNamespaces.clear();
  return () => prospectiveOutboxListeners.delete(listener);
}

/**
 * Serializes the short-lived coordinator that establishes a Game while the
 * confirmed PlayerSession still owns only its lobby namespace.
 */
export function createProspectiveGameSyncLane(
  coordinator: ProspectiveGameSyncPort,
): ProspectiveGameSyncLane {
  const queuedNamespaces = new Map<string, PendingNamespace>();
  let activeNamespace: PendingNamespace | null = null;
  let version = 0;
  let suspended = true;
  let transition = Promise.resolve();

  const serialize = (operation: () => Promise<void>): Promise<void> => {
    const run = transition.catch(() => undefined).then(operation);
    transition = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const startNext = async (): Promise<void> => {
    if (suspended || activeNamespace !== null) return;
    const next = queuedNamespaces.values().next().value;
    if (next === undefined) return;
    queuedNamespaces.delete(next.namespace.namespaceKey);
    activeNamespace = next;
    try {
      await coordinator.start(next.namespace);
    } catch (error) {
      if (!suspended) queuedNamespaces.set(next.namespace.namespaceKey, next);
      activeNamespace = null;
      throw error;
    }
  };

  const stopActive = async (): Promise<void> => {
    if (activeNamespace === null) return;
    activeNamespace = null;
    await coordinator.stop();
  };

  return {
    resume() {
      suspended = false;
      return serialize(startNext);
    },
    offer(rawNamespace) {
      const namespace = parseGameNamespace(rawNamespace);
      version += 1;
      if (activeNamespace?.namespace.namespaceKey === namespace.namespaceKey) {
        activeNamespace.namespace = namespace;
        activeNamespace.version = version;
        coordinator.wake();
        return transition;
      }
      const pending = queuedNamespaces.get(namespace.namespaceKey);
      if (pending !== undefined) {
        pending.namespace = namespace;
        pending.version = version;
      } else {
        const namespaceCount = queuedNamespaces.size + (activeNamespace === null ? 0 : 1);
        if (namespaceCount >= MAX_PROSPECTIVE_GAME_NAMESPACES) {
          return Promise.reject(
            new Error(
              `Prospective Game lane is limited to ${MAX_PROSPECTIVE_GAME_NAMESPACES} namespaces`,
            ),
          );
        }
        queuedNamespaces.set(namespace.namespaceKey, { namespace, version });
      }
      return serialize(startNext);
    },
    observeState(state) {
      if (state.namespaceKey !== activeNamespace?.namespace.namespaceKey) {
        return Promise.resolve();
      }
      if (state.outbox.some(isPendingEstablishmentEntry)) {
        coordinator.wake();
        return Promise.resolve();
      }
      const observedNamespaceKey = activeNamespace.namespace.namespaceKey;
      const observedVersion = activeNamespace.version;
      return serialize(async () => {
        if (
          activeNamespace?.namespace.namespaceKey !== observedNamespaceKey ||
          activeNamespace.version !== observedVersion
        ) {
          return;
        }
        await stopActive();
        await startNext();
      });
    },
    wake() {
      if (activeNamespace !== null) {
        coordinator.wake();
        return Promise.resolve();
      }
      return serialize(startNext);
    },
    suspend() {
      suspended = true;
      queuedNamespaces.clear();
      return serialize(stopActive);
    },
    handoffToConfirmed(rawNamespace, startConfirmed) {
      const namespace = parseGameNamespace(rawNamespace);
      suspended = true;
      queuedNamespaces.clear();
      return serialize(async () => {
        await stopActive();
        await startConfirmed(namespace);
      });
    },
  };
}
