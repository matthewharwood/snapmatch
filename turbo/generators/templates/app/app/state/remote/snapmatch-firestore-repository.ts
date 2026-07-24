import {
  type Command,
  type CommandReceipt,
  CommandReceiptSchema,
  CommandSchema,
  type CommittedReplicaRecord,
  CURRENT_SCHEMA_VERSION,
  type Game,
  GameIdSchema,
  GameSchema,
  gamePath,
  MAX_GAME_PARTICIPANTS,
  MAX_MATCHMAKING_GAMES,
  ParticipantSchema,
  type PlayerSession,
  PlayerSessionSchema,
  type ProjectionCheckpoint,
  ProjectionCheckpointSchema,
  PURGE_DELAY_MS,
  playerSessionPath,
  type RemoteCommand,
  RemoteCommandSchema,
  type RemoteSnapshotEvent,
  RemoteSnapshotEventSchema,
  type ReplicaNamespace,
  ReplicaNamespaceSchema,
  type ResolvedTimestamp,
  ResolvedTimestampSchema,
  type Revision,
  RevisionSchema,
  SessionBindingSchema,
  SyncCheckpointSchema,
  sessionBindingPath,
  TombstoneRecordSchema,
  VoteSchema,
  WorldSchema,
  worldPath,
} from "@snapmatch/schemas";
import {
  collection,
  type DocumentData,
  doc,
  documentId,
  type Firestore,
  getDocFromServer,
  limit,
  onSnapshot,
  orderBy,
  type QueryDocumentSnapshot,
  query,
  startAfter,
  type Unsubscribe,
  where,
} from "firebase/firestore";

import { applyAuthoritativeState, quarantineRemotePayload, readNamespaceState } from "../persist";
import type { DurableNamespaceState } from "../storage-schema";
import { decodeFirestoreDocument } from "./firestore-document";
import {
  type SnapshotDiagnostics,
  stopListeners,
  subscribeConfirmedDocument,
  subscribeConfirmedQuery,
} from "./firestore-listener";
import { computeProjectionHash } from "./projection-hash";
import { hasSameReceiptIdentity, ownReceiptDocumentPath } from "./snapmatch-command-transport";

type ReplicaEntityType = CommittedReplicaRecord["entityType"];
type TombstoneEntityType = "session-binding" | "player-session" | "game" | "participant" | "vote";

export const COORDINATOR_COMMAND_PAGE_SIZE = 50;
export const PENDING_GAME_PAGE_SIZE = MAX_MATCHMAKING_GAMES;

/**
 * Owns a listener that must not exist until its prerequisite document has
 * been confirmed by the server. Starting and stopping are both idempotent,
 * and stopping before start permanently prevents a late subscription.
 */
export function createDeferredListener(subscribe: () => Unsubscribe) {
  let active = true;
  let unsubscribe: Unsubscribe | null = null;

  return {
    start() {
      if (!active || unsubscribe !== null) return;
      unsubscribe = subscribe();
    },
    stop() {
      if (!active) return;
      active = false;
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}

export type CoordinatorCommandPageEntry<Cursor> = {
  cursor: Cursor;
  documentId: string;
  command: RemoteCommand | null;
};

type CoordinatorCommandPageDrainOptions<Cursor> = {
  subscribePage: (
    after: Cursor | null,
    onPage: (entries: readonly CoordinatorCommandPageEntry<Cursor>[]) => void,
    onError: (error: Error) => void,
  ) => Unsubscribe;
  onCommands: (commands: readonly RemoteCommand[]) => void;
  onError: (error: Error) => void;
};

type CoordinatorCommandPageSlot<Cursor> = {
  generation: number;
  seenDocumentIds: Set<string>;
  unsubscribe: Unsubscribe | null;
  pendingAdvance: { cursor: Cursor } | null;
};

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function decodeCoordinatorCommandPage(
  documents: readonly QueryDocumentSnapshot<DocumentData>[],
  onInvalid: (invalid: { path: string; raw: unknown; error: Error }) => void,
): CoordinatorCommandPageEntry<QueryDocumentSnapshot<DocumentData>>[] {
  const entries: CoordinatorCommandPageEntry<QueryDocumentSnapshot<DocumentData>>[] = [];
  for (const document of documents) {
    const raw = document.data();
    try {
      entries.push({
        cursor: document,
        documentId: document.id,
        command: decodeFirestoreDocument(RemoteCommandSchema, raw),
      });
    } catch (error) {
      onInvalid({ path: document.ref.path, raw, error: asError(error) });
      entries.push({ cursor: document, documentId: document.id, command: null });
    }
  }
  return entries;
}

/**
 * Drains immutable commands one bounded page at a time, then leaves the final
 * short page live. Restart intentionally begins at the oldest page so the
 * command processor's exact immutable receipt remains the idempotence proof.
 */
export function subscribeCoordinatorCommandPageDrain<Cursor>(
  options: CoordinatorCommandPageDrainOptions<Cursor>,
): Unsubscribe {
  let active = true;
  let generation = 0;
  let currentSlot: CoordinatorCommandPageSlot<Cursor> | null = null;

  function advance(slot: CoordinatorCommandPageSlot<Cursor>, cursor: Cursor): void {
    if (!active || currentSlot !== slot || generation !== slot.generation) return;
    if (slot.unsubscribe === null) {
      slot.pendingAdvance = { cursor };
      return;
    }
    generation += 1;
    currentSlot = null;
    const unsubscribe = slot.unsubscribe;
    slot.unsubscribe = null;
    unsubscribe();
    installPage(cursor);
  }

  function installPage(after: Cursor | null): void {
    if (!active) return;
    generation += 1;
    const slot: CoordinatorCommandPageSlot<Cursor> = {
      generation,
      seenDocumentIds: new Set(),
      unsubscribe: null,
      pendingAdvance: null,
    };
    currentSlot = slot;
    try {
      const unsubscribe = options.subscribePage(
        after,
        (entries) => {
          if (!active || currentSlot !== slot || generation !== slot.generation) return;
          if (entries.length > COORDINATOR_COMMAND_PAGE_SIZE) {
            options.onError(
              new Error(
                `Coordinator command page exceeded ${COORDINATOR_COMMAND_PAGE_SIZE} documents`,
              ),
            );
            return;
          }
          const nextDocumentIds = new Set<string>();
          const commands: RemoteCommand[] = [];
          for (const entry of entries) {
            if (nextDocumentIds.has(entry.documentId)) {
              options.onError(
                new Error(`Coordinator command page repeated document ${entry.documentId}`),
              );
              return;
            }
            nextDocumentIds.add(entry.documentId);
            if (!slot.seenDocumentIds.has(entry.documentId) && entry.command !== null) {
              commands.push(entry.command);
            }
          }
          slot.seenDocumentIds = nextDocumentIds;
          if (commands.length > 0) options.onCommands(commands);
          if (entries.length === COORDINATOR_COMMAND_PAGE_SIZE) {
            const last = entries.at(-1);
            if (last !== undefined) advance(slot, last.cursor);
          }
        },
        (error) => {
          if (active && currentSlot === slot && generation === slot.generation) {
            options.onError(error);
          }
        },
      );
      slot.unsubscribe = unsubscribe;
      if (!active || currentSlot !== slot || generation !== slot.generation) {
        unsubscribe();
        return;
      }
      if (slot.pendingAdvance !== null) advance(slot, slot.pendingAdvance.cursor);
    } catch (error) {
      if (currentSlot === slot) currentSlot = null;
      options.onError(asError(error));
    }
  }

  installPage(null);
  return () => {
    if (!active) return;
    active = false;
    generation += 1;
    const slot = currentSlot;
    currentSlot = null;
    const unsubscribe = slot?.unsubscribe;
    if (slot !== null) slot.unsubscribe = null;
    unsubscribe?.();
  };
}

function nowResolved(): ResolvedTimestamp {
  return ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds: Date.now() });
}

export async function reconcileProjectionCheckpoint(
  currentProjection: ProjectionCheckpoint | null,
  receipt: CommandReceipt | null,
  observedAt: ResolvedTimestamp,
): Promise<ProjectionCheckpoint | null> {
  if (receipt === null || currentProjection === null) return null;
  const committedRevision = receipt.acceptedRevision ?? currentProjection.committedRevision;
  const pendingCommandIds = currentProjection.pendingCommandIds.filter(
    (commandId) => commandId !== receipt.commandId,
  );
  return ProjectionCheckpointSchema.parse({
    ...currentProjection,
    committedRevision,
    pendingCommandIds,
    projectionHash: await computeProjectionHash({
      namespaceKey: currentProjection.namespaceKey,
      committedRevision,
      pendingCommandIds,
    }),
    updatedAt: observedAt,
  });
}

function entityFields(entityType: ReplicaEntityType, rawValue: unknown) {
  switch (entityType) {
    case "world": {
      const value = WorldSchema.parse(rawValue);
      return {
        entityId: value.id,
        committedRevision: null,
        committedAt: value.updatedAt,
        expiresAt: null,
        value,
      };
    }
    case "session-binding": {
      const value = SessionBindingSchema.parse(rawValue);
      return {
        entityId: value.playerSessionId,
        committedRevision: null,
        committedAt: value.createdAt,
        expiresAt: value.expiresAt,
        value,
      };
    }
    case "player-session": {
      const value = PlayerSessionSchema.parse(rawValue);
      return {
        entityId: value.id,
        committedRevision: value.revision,
        committedAt: value.updatedAt,
        expiresAt: value.expiresAt,
        value,
      };
    }
    case "game": {
      const value = GameSchema.parse(rawValue);
      return {
        entityId: value.id,
        committedRevision: value.revision,
        committedAt: value.updatedAt,
        expiresAt: value.expiresAt,
        value,
      };
    }
    case "participant": {
      const value = ParticipantSchema.parse(rawValue);
      return {
        entityId: value.playerSessionId,
        committedRevision: value.rosterRevision,
        committedAt: value.disconnectedAt ?? value.readyAt ?? value.joinedAt,
        expiresAt: value.expiresAt,
        value,
      };
    }
    case "vote": {
      const value = VoteSchema.parse(rawValue);
      return {
        entityId: value.playerSessionId,
        committedRevision: value.expectedGameRevision,
        committedAt: value.updatedAt,
        expiresAt: value.expiresAt,
        value,
      };
    }
    default:
      throw new Error(`Unsupported live replica entity: ${entityType}`);
  }
}

export function toReplicaUpsert(
  rawNamespace: unknown,
  recordKey: string,
  entityType: ReplicaEntityType,
  rawValue: unknown,
): RemoteSnapshotEvent {
  const namespace = ReplicaNamespaceSchema.parse(rawNamespace);
  const fields = entityFields(entityType, rawValue);
  return RemoteSnapshotEventSchema.parse({
    kind: "upsert",
    record: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      ...namespace,
      recordKey,
      entityType,
      ...fields,
    },
  });
}

function toReplicaDelete(
  namespace: ReplicaNamespace,
  recordKey: string,
  entityType: TombstoneEntityType,
  state: DurableNamespaceState,
  deletedAt: ResolvedTimestamp,
): RemoteSnapshotEvent | null {
  const existing = state.replicaRecords.find((record) => record.recordKey === recordKey);
  if (existing === undefined) return null;
  const revision = existing.committedRevision ?? 0;
  return RemoteSnapshotEventSchema.parse({
    kind: "delete",
    tombstone: TombstoneRecordSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      ...namespace,
      recordKey,
      entityType,
      entityId: existing.entityId,
      revision,
      deletedAt,
      retainUntil: ResolvedTimestampSchema.parse({
        state: "resolved",
        epochMilliseconds: deletedAt.epochMilliseconds + PURGE_DELAY_MS,
      }),
    }),
  });
}

function highestRevision(events: readonly RemoteSnapshotEvent[]): Revision | null {
  let highest: Revision | null = null;
  for (const event of events) {
    const revision =
      event.kind === "upsert" ? event.record.committedRevision : event.tombstone.revision;
    if (revision !== null && (highest === null || revision > highest)) highest = revision;
  }
  return highest;
}

export type NamespaceRepositoryOptions = {
  firestore: Firestore;
  namespace: ReplicaNamespace;
  listenerGeneration: number;
  onState: (state: DurableNamespaceState) => void;
  onDiagnostics?: (metadata: SnapshotDiagnostics) => void;
  onError: (error: Error) => void;
  onPlayerSessionConfirmed?: (player: PlayerSession) => void | Promise<void>;
};

export type NamespaceRepository = {
  stop: () => Promise<void>;
  subscribeReceipt: (command: Command) => Unsubscribe;
  subscribeCoordinatorCommands: (
    onCommands: (commands: readonly RemoteCommand[]) => void,
  ) => Unsubscribe;
};

export type PendingGameDiscovery = {
  game: Game;
  state: DurableNamespaceState;
};

/**
 * Resolves a deep-linked pending Game by its exact ID. The server document is
 * validated and committed to the lobby replica before the caller may publish
 * it into Jotai or enqueue a join command.
 */
export async function discoverPendingGame(
  firestore: Firestore,
  rawNamespace: unknown,
  rawGameId: unknown,
): Promise<PendingGameDiscovery | null> {
  const namespace = ReplicaNamespaceSchema.parse(rawNamespace);
  if (namespace.gameId !== null) {
    throw new Error("Invite discovery requires the active lobby namespace");
  }
  const gameId = GameIdSchema.parse(rawGameId);
  const path = gamePath(namespace.worldId, gameId);
  const snapshot = await getDocFromServer(doc(firestore, path));
  if (!snapshot.exists()) return null;

  const observedAt = nowResolved();
  let game: Game;
  try {
    game = decodeFirestoreDocument(GameSchema, snapshot.data());
  } catch (error) {
    await quarantineRemotePayload({
      namespace,
      sourceStore: "firestore-invite",
      sourceKey: path,
      raw: snapshot.data(),
      evidence: asError(error).message.slice(0, 2_000),
      observedAt,
    });
    throw error;
  }
  if (
    game.id !== gameId ||
    game.worldId !== namespace.worldId ||
    game.status !== "pending" ||
    game.endedAt !== null ||
    game.pendingEndsAt.epochMilliseconds <= observedAt.epochMilliseconds
  ) {
    return null;
  }

  const currentState = await readNamespaceState(namespace.namespaceKey);
  const priorRevision = currentState.syncCheckpoint?.lastServerRevision ?? null;
  const lastServerRevision = RevisionSchema.parse(
    priorRevision === null ? game.revision : Math.max(priorRevision, game.revision),
  );
  await applyAuthoritativeState({
    namespace,
    events: [toReplicaUpsert(namespace, path, "game", game)],
    receipt: null,
    projectionCheckpoint: currentState.projectionCheckpoint,
    syncCheckpoint: SyncCheckpointSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      ...namespace,
      listenerGeneration: currentState.syncCheckpoint?.listenerGeneration ?? 0,
      lastServerRevision,
      lastReceiptId: currentState.syncCheckpoint?.lastReceiptId ?? null,
      lastSuccessfulSyncAt: observedAt,
      retryCount: 0,
      nextRetryAt: null,
    }),
    observedAt,
  });
  return { game, state: await readNamespaceState(namespace.namespaceKey) };
}

/**
 * Starts the bounded, generation-scoped Firestore listener set for one Auth /
 * session / current-Game namespace. Call stop and await it before switching.
 */
export function subscribeNamespaceRepository(
  options: NamespaceRepositoryOptions,
): NamespaceRepository {
  const namespace = ReplicaNamespaceSchema.parse(options.namespace);
  const listeners = new Set<Unsubscribe>();
  let active = true;
  let serial = Promise.resolve();
  let bindingListener: ReturnType<typeof createDeferredListener> | null = null;

  const reportError = (error: unknown) => {
    options.onError(error instanceof Error ? error : new Error(String(error)));
  };
  const enqueue = (operation: () => Promise<void>) => {
    serial = serial
      .then(async () => {
        if (active) await operation();
      })
      .catch(reportError);
  };
  const onInvalid = (invalid: { path: string; raw: unknown; error: Error }) => {
    enqueue(async () => {
      await quarantineRemotePayload({
        namespace,
        sourceStore: "firestore-listener",
        sourceKey: invalid.path,
        raw: invalid.raw,
        evidence: invalid.error.message.slice(0, 2_000),
        observedAt: nowResolved(),
      });
    });
  };

  const applyBatch = async (
    events: readonly RemoteSnapshotEvent[],
    receipt: CommandReceipt | null,
  ) => {
    const observedAt = nowResolved();
    const currentState = await readNamespaceState(namespace.namespaceKey);
    const observedRevision = highestRevision(events);
    const checkpointRevision = currentState.syncCheckpoint?.lastServerRevision ?? null;
    let lastServerRevision = checkpointRevision;
    if (observedRevision !== null) {
      lastServerRevision =
        checkpointRevision === null
          ? observedRevision
          : RevisionSchema.parse(Math.max(observedRevision, checkpointRevision));
    }
    const projectionCheckpoint = await reconcileProjectionCheckpoint(
      currentState.projectionCheckpoint,
      receipt,
      observedAt,
    );
    await applyAuthoritativeState({
      namespace,
      events,
      receipt,
      projectionCheckpoint,
      syncCheckpoint: SyncCheckpointSchema.parse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        ...namespace,
        listenerGeneration: options.listenerGeneration,
        lastServerRevision,
        lastReceiptId: receipt?.commandId ?? currentState.syncCheckpoint?.lastReceiptId ?? null,
        lastSuccessfulSyncAt: observedAt,
        retryCount: 0,
        nextRetryAt: null,
      }),
      observedAt,
    });
    options.onState(await readNamespaceState(namespace.namespaceKey));
  };
  const apply = (events: readonly RemoteSnapshotEvent[], receipt: CommandReceipt | null) => {
    enqueue(() => applyBatch(events, receipt));
  };

  const handleEvent = (
    event: { kind: "upsert"; path: string; value: unknown } | { kind: "delete"; path: string },
    entityType: ReplicaEntityType,
  ) => {
    if (event.kind === "upsert") {
      apply([toReplicaUpsert(namespace, event.path, entityType, event.value)], null);
      return;
    }
    if (
      entityType === "world" ||
      entityType === "avatar" ||
      entityType === "stage" ||
      entityType === "prompt"
    ) {
      reportError(new Error(`Required immutable Firestore document disappeared: ${event.path}`));
      return;
    }
    enqueue(async () => {
      const observedAt = nowResolved();
      const state = await readNamespaceState(namespace.namespaceKey);
      const deletion = toReplicaDelete(namespace, event.path, entityType, state, observedAt);
      if (deletion !== null) await applyBatch([deletion], null);
    });
  };

  const handleCollectionEvents = (
    changes: readonly (
      | { kind: "upsert"; path: string; value: unknown }
      | { kind: "delete"; path: string }
    )[],
    entityType: TombstoneEntityType,
  ) => {
    enqueue(async () => {
      const observedAt = nowResolved();
      const state = await readNamespaceState(namespace.namespaceKey);
      const events: RemoteSnapshotEvent[] = [];
      for (const change of changes) {
        if (change.kind === "upsert") {
          events.push(toReplicaUpsert(namespace, change.path, entityType, change.value));
          continue;
        }
        const deletion = toReplicaDelete(namespace, change.path, entityType, state, observedAt);
        if (deletion !== null) events.push(deletion);
      }
      if (events.length > 0) await applyBatch(events, null);
    });
  };

  const handlePlayerSessionEvent = (
    event:
      | { kind: "upsert"; path: string; value: PlayerSession }
      | { kind: "delete"; path: string },
  ) => {
    if (event.kind === "delete") {
      handleEvent(event, "player-session");
      return;
    }
    const player = PlayerSessionSchema.parse(event.value);
    enqueue(async () => {
      await applyBatch([toReplicaUpsert(namespace, event.path, "player-session", player)], null);
      bindingListener?.start();
      await options.onPlayerSessionConfirmed?.(player);
    });
  };

  const common = {
    ...(options.onDiagnostics ? { onDiagnostics: options.onDiagnostics } : {}),
    onInvalid,
    onError: reportError,
  };

  listeners.add(
    subscribeConfirmedDocument(doc(options.firestore, worldPath(namespace.worldId)), WorldSchema, {
      ...common,
      onConfirmed: (event) => handleEvent(event, "world"),
    }),
  );
  bindingListener = createDeferredListener(() =>
    subscribeConfirmedDocument(
      doc(options.firestore, sessionBindingPath(namespace.worldId, namespace.playerSessionId)),
      SessionBindingSchema,
      { ...common, onConfirmed: (event) => handleEvent(event, "session-binding") },
    ),
  );
  listeners.add(
    subscribeConfirmedDocument(
      doc(options.firestore, playerSessionPath(namespace.worldId, namespace.playerSessionId)),
      PlayerSessionSchema,
      { ...common, onConfirmed: handlePlayerSessionEvent },
    ),
  );

  if (namespace.gameId !== null) {
    const currentGamePath = gamePath(namespace.worldId, namespace.gameId);
    listeners.add(
      subscribeConfirmedDocument(doc(options.firestore, currentGamePath), GameSchema, {
        ...common,
        onConfirmed: (event) => handleEvent(event, "game"),
      }),
    );
    listeners.add(
      subscribeConfirmedQuery(
        query(
          collection(options.firestore, `${currentGamePath}/participants`),
          where("expiresAt", "==", null),
          limit(MAX_GAME_PARTICIPANTS),
        ),
        ParticipantSchema,
        {
          ...common,
          onConfirmed: ({ changes }) => handleCollectionEvents(changes, "participant"),
        },
      ),
    );
    listeners.add(
      subscribeConfirmedDocument(
        doc(options.firestore, `${currentGamePath}/votes/${namespace.playerSessionId}`),
        VoteSchema,
        { ...common, onConfirmed: (event) => handleEvent(event, "vote") },
      ),
    );
  } else {
    listeners.add(
      subscribeConfirmedQuery(
        query(
          collection(options.firestore, `${worldPath(namespace.worldId)}/games`),
          where("status", "==", "pending"),
          where("endedAt", "==", null),
          orderBy("pendingEndsAt", "desc"),
          limit(PENDING_GAME_PAGE_SIZE),
        ),
        GameSchema,
        {
          ...common,
          onConfirmed: ({ changes }) => handleCollectionEvents(changes, "game"),
        },
      ),
    );
  }

  return {
    async stop() {
      active = false;
      bindingListener?.stop();
      stopListeners(listeners);
      listeners.clear();
      await serial;
    },
    subscribeReceipt(rawCommand) {
      const command = CommandSchema.parse(rawCommand);
      const path = ownReceiptDocumentPath(command);
      const unsubscribe = subscribeConfirmedDocument(
        doc(options.firestore, path),
        CommandReceiptSchema,
        {
          ...common,
          onConfirmed: (event) => {
            if (event.kind === "delete") return;
            if (!hasSameReceiptIdentity(command, event.value)) {
              onInvalid({
                path,
                raw: event.value,
                error: new Error("Receipt identity does not match the immutable command"),
              });
              return;
            }
            apply([], event.value);
          },
        },
      );
      listeners.add(unsubscribe);
      return () => {
        listeners.delete(unsubscribe);
        unsubscribe();
      };
    },
    subscribeCoordinatorCommands(onCommands) {
      if (namespace.gameId === null) throw new Error("A lobby namespace has no Game command feed");
      type CommandCursor = QueryDocumentSnapshot<DocumentData>;
      const commandCollection = collection(
        options.firestore,
        `${gamePath(namespace.worldId, namespace.gameId)}/commands`,
      );
      const unsubscribe = subscribeCoordinatorCommandPageDrain<CommandCursor>({
        subscribePage(after, onPage, onError) {
          const pageQuery =
            after === null
              ? query(
                  commandCollection,
                  orderBy("submittedAt", "asc"),
                  orderBy(documentId(), "asc"),
                  limit(COORDINATOR_COMMAND_PAGE_SIZE),
                )
              : query(
                  commandCollection,
                  orderBy("submittedAt", "asc"),
                  orderBy(documentId(), "asc"),
                  startAfter(after),
                  limit(COORDINATOR_COMMAND_PAGE_SIZE),
                );
          return onSnapshot(
            pageQuery,
            { includeMetadataChanges: true },
            (snapshot) => {
              const metadata = {
                fromCache: snapshot.metadata.fromCache,
                hasPendingWrites: snapshot.metadata.hasPendingWrites,
              };
              options.onDiagnostics?.(metadata);
              if (metadata.fromCache || metadata.hasPendingWrites) return;
              onPage(decodeCoordinatorCommandPage(snapshot.docs, onInvalid));
            },
            onError,
          );
        },
        onCommands,
        onError: reportError,
      });
      listeners.add(unsubscribe);
      return () => {
        listeners.delete(unsubscribe);
        unsubscribe();
      };
    },
  };
}
