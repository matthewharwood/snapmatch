import {
  type ActiveSessionPointer,
  ActiveSessionPointerSchema,
  type Game,
  type GameProgress,
  GameProgressSchema,
  SETTINGS_DEFAULT,
  SettingsSchema,
  SyncLifecycleSchema,
} from "@snapmatch/schemas";
import { atom, createStore, type WritableAtom } from "jotai";

import { atomWithIDB } from "~/lib/atom-with-idb";

import { getHydratedSnapshot } from "./hydration";
import {
  PersistOptimisticCommandInputSchema,
  persistOptimisticCommand,
  persistProgress,
  persistSettings,
  readInvalidatedState,
  readNamespaceState,
  setActiveSessionPointer,
  subscribeReplicaWrites,
} from "./persist";
import { notifyProspectiveGameOutbox } from "./remote/prospective-game-sync-lane";
import { type DurableNamespaceState, DurableNamespaceStateSchema } from "./storage-schema";

export const appStore = createStore();

export const settingsAtom = atomWithIDB(
  SettingsSchema,
  (snapshot) => snapshot.settings,
  persistSettings,
  SETTINGS_DEFAULT,
);

type ProgressAtom = WritableAtom<
  GameProgress,
  [GameProgress | ((prev: GameProgress) => GameProgress)],
  void
>;

const progressAtoms = new Map<string, ProgressAtom>();

export function getProgressAtom(id: string): ProgressAtom {
  let cached = progressAtoms.get(id);
  if (!cached) {
    cached = atomWithIDB(
      GameProgressSchema,
      (snapshot) => snapshot.progress.get(id),
      persistProgress,
      GameProgressSchema.parse({ id }),
    );
    progressAtoms.set(id, cached);
  }
  return cached;
}

function hydratedNamespaceState(namespaceKey: string): DurableNamespaceState {
  const snapshot = getHydratedSnapshot();
  if (snapshot === null) {
    return DurableNamespaceStateSchema.parse({
      namespaceKey,
      replicaRecords: [],
      outbox: [],
      projectionCheckpoint: null,
      syncCheckpoint: null,
      receipts: [],
      tombstones: [],
      quarantine: [],
      recovery: [],
    });
  }
  return DurableNamespaceStateSchema.parse({
    namespaceKey,
    replicaRecords: [...snapshot.replicaRecords.values()].filter(
      (record) => record.namespaceKey === namespaceKey,
    ),
    outbox: [...snapshot.outbox.values()].filter((entry) => entry.namespaceKey === namespaceKey),
    projectionCheckpoint: snapshot.projectionCheckpoints.get(namespaceKey) ?? null,
    syncCheckpoint: snapshot.syncCheckpoints.get(namespaceKey) ?? null,
    receipts: [...snapshot.receipts.values()].filter(
      (record) => record.namespaceKey === namespaceKey,
    ),
    tombstones: [...snapshot.tombstones.values()].filter(
      (record) => record.namespaceKey === namespaceKey,
    ),
    quarantine: snapshot.quarantine.filter(
      (record) => record.namespace?.namespaceKey === namespaceKey,
    ),
    recovery: snapshot.recovery.filter((record) => record.namespaceKey === namespaceKey),
  });
}

export const remoteProjectionAtom = atom<DurableNamespaceState | null>(null);
export const activeSessionPointerAtom = atom<ActiveSessionPointer | null>(null);
export const syncLifecycleAtom = atom(SyncLifecycleSchema.parse({ state: "local-ready" }));
/** UI controllers update this in-memory clock; no per-second value is persisted. */
export const uiClockEpochMillisecondsAtom = atom<number | null>(null);

export function ownsActiveProjection(
  pointer: ActiveSessionPointer | null,
  namespaceKey: string,
): boolean {
  return pointer?.namespaceKey === namespaceKey;
}

function hasSameSessionOwner(
  current: ActiveSessionPointer,
  candidate: ActiveSessionPointer,
): boolean {
  return (
    candidate.tabClaimIdHash === current.tabClaimIdHash &&
    candidate.authUid === current.authUid &&
    candidate.worldId === current.worldId &&
    candidate.playerSessionId === current.playerSessionId &&
    candidate.claimedAt.epochMilliseconds === current.claimedAt.epochMilliseconds
  );
}

/**
 * Replica invalidations may refresh identity already selected by this tab's
 * browser-session runtime. They never select an identity for an unowned tab.
 */
export function selectOwnedSessionPointerRefresh(
  current: ActiveSessionPointer | null,
  candidates: readonly ActiveSessionPointer[],
): ActiveSessionPointer | null {
  if (current === null) return null;
  let selected = current;
  for (const candidate of candidates) {
    if (
      hasSameSessionOwner(current, candidate) &&
      candidate.updatedAt.epochMilliseconds > selected.updatedAt.epochMilliseconds
    ) {
      selected = candidate;
    }
  }
  return selected;
}

const EMPTY_REPLICA_RECORDS: DurableNamespaceState["replicaRecords"] = [];
const replicaRecordsAtom = atom(
  (get) => get(remoteProjectionAtom)?.replicaRecords ?? EMPTY_REPLICA_RECORDS,
);

const openPendingGamesCache = new WeakMap<DurableNamespaceState["replicaRecords"], Game[]>();

function deriveOpenPendingGames(
  records: DurableNamespaceState["replicaRecords"],
  now: number | null,
): Game[] {
  const next = records
    .flatMap((record) =>
      record.entityType === "game" &&
      record.value.status === "pending" &&
      record.value.endedAt === null &&
      record.value.expiresAt === null &&
      (now === null || record.value.pendingEndsAt.epochMilliseconds > now)
        ? [record.value]
        : [],
    )
    .toSorted(
      (left, right) =>
        right.createdAt.epochMilliseconds - left.createdAt.epochMilliseconds ||
        left.id.localeCompare(right.id),
    );
  const previous = openPendingGamesCache.get(records);
  if (
    previous !== undefined &&
    previous.length === next.length &&
    previous.every((game, index) => game === next[index])
  ) {
    return previous;
  }
  openPendingGamesCache.set(records, next);
  return next;
}

/** Domain projection atoms stay Firebase-free and derive only from the durable replica. */
export const activeWorldAtom = atom(
  (get) => get(replicaRecordsAtom).find((record) => record.entityType === "world")?.value ?? null,
);

export const currentPlayerSessionAtom = atom((get) => {
  const pointer = get(activeSessionPointerAtom);
  if (pointer === null) return null;
  const record = get(replicaRecordsAtom).find(
    (candidate) =>
      candidate.entityType === "player-session" && candidate.entityId === pointer.playerSessionId,
  );
  return record?.entityType === "player-session" ? record.value : null;
});

export const openPendingGamesAtom = atom((get) => {
  const now = get(uiClockEpochMillisecondsAtom);
  return deriveOpenPendingGames(get(replicaRecordsAtom), now);
});

export const activeGameAtom = atom((get) => {
  const gameId = get(activeSessionPointerAtom)?.gameId ?? null;
  if (gameId === null) return null;
  const record = get(replicaRecordsAtom).find(
    (candidate) => candidate.entityType === "game" && candidate.entityId === gameId,
  );
  return record?.entityType === "game" ? record.value : null;
});

export const participantsAtom = atom((get) => {
  if (get(activeGameAtom) === null) return [];
  return get(replicaRecordsAtom)
    .flatMap((record) => (record.entityType === "participant" ? [record.value] : []))
    .toSorted(
      (left, right) =>
        left.joinedAt.epochMilliseconds - right.joinedAt.epochMilliseconds ||
        left.playerSessionId.localeCompare(right.playerSessionId),
    );
});

export const gameStatusAtom = atom((get) => get(activeGameAtom)?.status ?? null);
export const gamePhaseAtom = atom((get) => get(activeGameAtom)?.phase ?? null);
export const currentTurnAtom = atom((get) => get(activeGameAtom)?.currentTurn ?? "none");
export const phaseDeadlineAtom = atom((get) => {
  const game = get(activeGameAtom);
  if (game === null || game.status === "pending") return null;
  return game.status === "loading" ? game.preparationEndsAt : game.phaseEndsAt;
});

export const derivedPhaseTimeRemainingAtom = atom((get) => {
  const deadline = get(phaseDeadlineAtom);
  const now = get(uiClockEpochMillisecondsAtom);
  return deadline === null || now === null ? null : Math.max(0, deadline.epochMilliseconds - now);
});

export const participantRoleAtom = atom((get) => get(currentPlayerSessionAtom)?.gameRole ?? null);
export const desiredMediaPolicyAtom = atom((get) => get(activeGameAtom)?.mediaPolicy ?? null);
export const serializableMediaStatusAtom = atom((get) => {
  const sessionId = get(activeSessionPointerAtom)?.playerSessionId ?? null;
  const participant = get(participantsAtom).find(
    (candidate) => candidate.playerSessionId === sessionId,
  );
  return participant?.mediaReadiness ?? get(currentPlayerSessionAtom)?.mediaReadiness ?? null;
});
export const ballotAtom = atom((get) => {
  const sessionId = get(activeSessionPointerAtom)?.playerSessionId ?? null;
  const record = get(replicaRecordsAtom).find(
    (candidate) => candidate.entityType === "vote" && candidate.entityId === sessionId,
  );
  return record?.entityType === "vote" ? record.value : null;
});
export const matchReportAtom = atom((get) => get(activeGameAtom)?.report ?? null);
export const pendingCommandsAtom = atom(
  (get) =>
    get(remoteProjectionAtom)?.outbox.filter(
      (entry) => entry.status === "queued" || entry.status === "sending",
    ) ?? [],
);
export const recoverableGameErrorAtom = atom((get) => {
  const projection = get(remoteProjectionAtom);
  if (projection === null) return null;
  const terminal = projection.outbox.find(
    (entry) => entry.status === "rejected" || entry.status === "dead-letter",
  );
  if (terminal !== undefined) {
    return {
      kind: terminal.status,
      commandId: terminal.command.commandId,
      evidence:
        terminal.status === "rejected"
          ? terminal.receipt.code
          : (terminal.lastError ?? "Command deadline exhausted"),
    } as const;
  }
  const recovery = projection.recovery.at(-1);
  if (recovery !== undefined) {
    return {
      kind: "recovery",
      commandId: null,
      evidence: recovery.evidence,
    } as const;
  }
  const quarantine = projection.quarantine.at(-1);
  return quarantine === undefined
    ? null
    : ({
        kind: "quarantine",
        commandId: null,
        evidence: quarantine.evidence,
      } as const);
});

export const hydrateNamespaceAtom = atom(null, async (_get, set, rawNamespaceKey: unknown) => {
  const namespaceKey = DurableNamespaceStateSchema.shape.namespaceKey.parse(rawNamespaceKey);
  const cached = hydratedNamespaceState(namespaceKey);
  set(remoteProjectionAtom, cached);
  const durable = await readNamespaceState(namespaceKey);
  set(remoteProjectionAtom, durable);
  return durable;
});

export const setActiveSessionPointerAtom = atom(null, async (_get, set, rawPointer: unknown) => {
  const pointer = ActiveSessionPointerSchema.parse(rawPointer);
  await setActiveSessionPointer(pointer);
  set(activeSessionPointerAtom, pointer);
});

export const enqueueOptimisticCommandAtom = atom(null, async (get, set, rawInput: unknown) => {
  const input = PersistOptimisticCommandInputSchema.parse(rawInput);
  const ownsProjection = ownsActiveProjection(
    get(activeSessionPointerAtom),
    input.entry.namespaceKey,
  );
  const optimistic = ownsProjection
    ? (() => {
        const previous = get(remoteProjectionAtom);
        const base =
          previous?.namespaceKey === input.entry.namespaceKey
            ? previous
            : hydratedNamespaceState(input.entry.namespaceKey);
        return DurableNamespaceStateSchema.parse({
          ...base,
          outbox: [
            ...base.outbox.filter(
              (entry) => entry.command.commandId !== input.entry.command.commandId,
            ),
            input.entry,
          ],
          projectionCheckpoint: input.checkpoint,
        });
      })()
    : null;
  try {
    await persistOptimisticCommand(input);
    notifyProspectiveGameOutbox(input.entry);
    if (
      optimistic !== null &&
      ownsActiveProjection(get(activeSessionPointerAtom), input.entry.namespaceKey)
    ) {
      set(remoteProjectionAtom, optimistic);
      void readNamespaceState(input.entry.namespaceKey)
        .then((durable) => {
          if (ownsActiveProjection(get(activeSessionPointerAtom), durable.namespaceKey)) {
            set(remoteProjectionAtom, durable);
          }
        })
        .catch((error) => {
          console.error("idb: command committed but projection refresh failed", error);
        });
    }
  } catch (error) {
    set(
      syncLifecycleAtom,
      SyncLifecycleSchema.parse({
        state: "dead-letter",
        commandId: input.entry.command.commandId,
        reason: error instanceof Error ? error.message : "Local persistence failed",
      }),
    );
    throw error;
  }
});

export const reconcileDurableProjectionAtom = atom(null, (_get, set, rawState: unknown) => {
  const state = DurableNamespaceStateSchema.parse(rawState);
  set(remoteProjectionAtom, state);
  const rejected = state.outbox.find((entry) => entry.status === "rejected");
  const deadLetter = state.outbox.find((entry) => entry.status === "dead-letter");
  const sending = state.outbox.find((entry) => entry.status === "sending");
  if (rejected?.status === "rejected") {
    set(
      syncLifecycleAtom,
      SyncLifecycleSchema.parse({ state: "rejected", receipt: rejected.receipt }),
    );
  } else if (deadLetter?.status === "dead-letter") {
    set(
      syncLifecycleAtom,
      SyncLifecycleSchema.parse({
        state: "dead-letter",
        commandId: deadLetter.command.commandId,
        reason: deadLetter.lastError ?? "Command could not be delivered",
      }),
    );
  } else if (sending?.status === "sending") {
    set(
      syncLifecycleAtom,
      SyncLifecycleSchema.parse({
        state: "sending",
        commandId: sending.command.commandId,
      }),
    );
  } else {
    set(syncLifecycleAtom, SyncLifecycleSchema.parse({ state: "synced" }));
  }
});

export const syncSummaryAtom = atom((get) => {
  const projection = get(remoteProjectionAtom);
  return {
    namespaceKey: projection?.namespaceKey ?? null,
    queued: projection?.outbox.filter((entry) => entry.status === "queued").length ?? 0,
    sending: projection?.outbox.filter((entry) => entry.status === "sending").length ?? 0,
    rejected: projection?.outbox.filter((entry) => entry.status === "rejected").length ?? 0,
    deadLetter: projection?.outbox.filter((entry) => entry.status === "dead-letter").length ?? 0,
    lifecycle: get(syncLifecycleAtom),
  };
});

export const resetLocalProjectionAtom = atom(null, (_get, set) => {
  set(remoteProjectionAtom, null);
  set(activeSessionPointerAtom, null);
  set(syncLifecycleAtom, SyncLifecycleSchema.parse({ state: "local-ready" }));
});

let unsubscribeReplicaWrites: (() => void) | null = null;
if (typeof window !== "undefined") {
  unsubscribeReplicaWrites = subscribeReplicaWrites((message) => {
    void readInvalidatedState(message)
      .then((state) => {
        const currentPointer = appStore.get(activeSessionPointerAtom);
        const refreshedPointer = selectOwnedSessionPointerRefresh(
          currentPointer,
          state.activeSessionPointers,
        );
        if (refreshedPointer !== currentPointer) {
          appStore.set(activeSessionPointerAtom, refreshedPointer);
        }
        if (
          state.namespaceState !== null &&
          refreshedPointer?.namespaceKey === state.namespaceState.namespaceKey
        ) {
          appStore.set(reconcileDurableProjectionAtom, state.namespaceState);
        }
      })
      .catch((error) => {
        console.error("idb: failed to re-read committed replica invalidation", error);
      });
  });
}

export function stopReplicaProjectionBridge(): void {
  unsubscribeReplicaWrites?.();
  unsubscribeReplicaWrites = null;
}
