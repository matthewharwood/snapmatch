import {
  type Command,
  CURRENT_SCHEMA_VERSION,
  FirebaseAuthUidSchema,
  type Game,
  type OutboxEntry,
  type PlayerSession,
  PURGE_DELAY_MS,
  RecoveryRecordSchema,
  type ReplicaNamespace,
  ReplicaNamespaceSchema,
  type ResolvedTimestamp,
  ResolvedTimestampSchema,
  type SyncLifecycle,
  SyncLifecycleSchema,
} from "@snapmatch/schemas";

import {
  claimOutboxEntry,
  deadLetterOutboxEntry,
  listSendableOutbox,
  readInvalidatedState,
  readNamespaceState,
  recordRecovery,
  releaseOutboxEntry,
  subscribeReplicaWrites,
} from "../persist";
import {
  classifyOutboxSendability,
  type DurableNamespaceState,
  type OutboxSendability,
  type SendableOutboxContext,
} from "../storage-schema";
import {
  ensureAnonymousPrincipal,
  getFirestoreClient,
  signOutAnonymousPrincipal,
  subscribeFirebasePrincipal,
} from "./firebase-client";
import { decideRetry, isRetryableFirestoreError } from "./retry-policy";
import {
  bootstrapGame,
  bootstrapPlayerSession,
  processCommandEffects,
} from "./snapmatch-command-processor";
import { createRemoteCommand } from "./snapmatch-command-transport";
import {
  type NamespaceRepository,
  subscribeNamespaceRepository,
} from "./snapmatch-firestore-repository";

function nowResolved(): ResolvedTimestamp {
  return ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds: Date.now() });
}

function retainUntil(now: ResolvedTimestamp): ResolvedTimestamp {
  return ResolvedTimestampSchema.parse({
    state: "resolved",
    epochMilliseconds: now.epochMilliseconds + PURGE_DELAY_MS,
  });
}

function currentGameFromState(
  namespace: ReplicaNamespace,
  state: DurableNamespaceState,
): Game | null {
  if (namespace.gameId === null) return null;
  const record = state.replicaRecords.find(
    (candidate) => candidate.entityType === "game" && candidate.entityId === namespace.gameId,
  );
  return record?.entityType === "game" ? record.value : null;
}

function outboxContext(
  namespace: ReplicaNamespace,
  state: DurableNamespaceState,
  now: ResolvedTimestamp,
): SendableOutboxContext {
  return {
    namespace,
    currentGame: currentGameFromState(namespace, state),
    nowEpochMilliseconds: now.epochMilliseconds,
  };
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}

type BlockedOutboxReason = Extract<OutboxSendability, { sendable: false }>["reason"];

export type ConfirmedGameEvidence = {
  hasConfirmedGameAbsence: boolean;
  hasConfirmedGameRevision: boolean;
};

export function confirmedGameEvidence(
  namespace: ReplicaNamespace,
  state: DurableNamespaceState,
): ConfirmedGameEvidence {
  const currentGame = currentGameFromState(namespace, state);
  return {
    hasConfirmedGameRevision:
      currentGame !== null && state.syncCheckpoint?.lastServerRevision === currentGame.revision,
    hasConfirmedGameAbsence:
      namespace.gameId !== null &&
      state.tombstones.some(
        (tombstone) => tombstone.entityType === "game" && tombstone.entityId === namespace.gameId,
      ),
  };
}

export function isTerminalOutboxBlock(
  reason: BlockedOutboxReason,
  evidence: ConfirmedGameEvidence,
): boolean {
  switch (reason) {
    case "namespace-mismatch":
    case "command-expired":
    case "game-expired":
      return true;
    case "missing-game":
      return evidence.hasConfirmedGameAbsence;
    case "stale-revision":
    case "wrong-status":
    case "wrong-phase":
    case "wrong-game":
      return evidence.hasConfirmedGameRevision;
    default:
      return false;
  }
}

export function shouldProcessCoordinatorCommand(
  command: Pick<Command, "actorSessionId" | "kind">,
  coordinatorSessionId: string,
): boolean {
  if (command.kind === "create-session" || command.kind === "create-game") return false;
  return (
    command.actorSessionId === coordinatorSessionId ||
    command.kind === "join-as-performer" ||
    command.kind === "join-as-audience"
  );
}

export type RemoteSyncCoordinatorOptions = {
  onLifecycle: (lifecycle: SyncLifecycle) => void;
  onState: (state: DurableNamespaceState) => void;
  onError: (error: Error) => void;
  onPlayerSessionConfirmed?: (
    namespace: ReplicaNamespace,
    player: PlayerSession,
  ) => void | Promise<void>;
};

export type RemoteSyncCoordinator = {
  start: (namespace: ReplicaNamespace) => Promise<void>;
  stop: () => Promise<void>;
  shutdown: (options?: { signOut?: boolean }) => Promise<void>;
  wake: () => void;
};

/**
 * Explicitly started browser coordinator. Importing this module performs no
 * Auth, Firestore, IDB, timer, or listener work, so the root render is network-independent.
 */
export function createRemoteSyncCoordinator(
  options: RemoteSyncCoordinatorOptions,
): RemoteSyncCoordinator {
  let namespace: ReplicaNamespace | null = null;
  let repository: NamespaceRepository | null = null;
  let authUnsubscribe: (() => void) | null = null;
  let replicaUnsubscribe: (() => void) | null = null;
  let generation = 0;
  let pumpPromise: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let active = false;
  let commandFeedUnsubscribe: (() => void) | null = null;
  let effectPromise = Promise.resolve();
  const processedCommandIds = new Set<string>();
  const receiptSubscriptions = new Map<string, () => void>();

  const publish = (rawLifecycle: unknown) => {
    options.onLifecycle(SyncLifecycleSchema.parse(rawLifecycle));
  };
  const reportError = (error: unknown) => {
    options.onError(error instanceof Error ? error : new Error(String(error)));
  };
  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const schedule = (delayMilliseconds = 0) => {
    if (!active) return;
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      void pump();
    }, delayMilliseconds);
  };

  const stopReceipt = (commandId: string) => {
    const unsubscribe = receiptSubscriptions.get(commandId);
    if (!unsubscribe) return;
    receiptSubscriptions.delete(commandId);
    unsubscribe();
  };

  const observeState = (state: DurableNamespaceState) => {
    options.onState(state);
    for (const entry of state.outbox) {
      if (entry.status === "acknowledged") {
        stopReceipt(entry.command.commandId);
        publish({ state: "synced" });
      } else if (entry.status === "rejected") {
        stopReceipt(entry.command.commandId);
        publish({ state: "rejected", receipt: entry.receipt });
      } else if (entry.status === "dead-letter") {
        stopReceipt(entry.command.commandId);
        publish({
          state: "dead-letter",
          commandId: entry.command.commandId,
          reason: entry.lastError ?? "Command deadline exhausted",
        });
      }
    }
    const activeNamespace = namespace;
    const game = activeNamespace ? currentGameFromState(activeNamespace, state) : null;
    const ownsCommandFeed =
      activeNamespace !== null &&
      repository !== null &&
      game?.coordinatorSessionId === activeNamespace.playerSessionId;
    if (!ownsCommandFeed && commandFeedUnsubscribe !== null) {
      commandFeedUnsubscribe();
      commandFeedUnsubscribe = null;
    }
    if (ownsCommandFeed && commandFeedUnsubscribe === null && repository !== null) {
      commandFeedUnsubscribe = repository.subscribeCoordinatorCommands((commands) => {
        for (const command of commands) {
          if (
            processedCommandIds.has(command.commandId) ||
            !shouldProcessCoordinatorCommand(command, activeNamespace.playerSessionId)
          ) {
            continue;
          }
          processedCommandIds.add(command.commandId);
          effectPromise = effectPromise
            .then(async () => {
              const firestore = getFirestoreClient();
              if (!firestore) throw new Error("Firestore stopped during command processing");
              await processCommandEffects(firestore, command);
            })
            .catch((error) => {
              processedCommandIds.delete(command.commandId);
              reportError(error);
            });
        }
      });
    }
    schedule();
  };

  const ensureReceiptSubscription = (entry: OutboxEntry) => {
    if (receiptSubscriptions.has(entry.command.commandId)) return;
    if (!repository) throw new Error("Cannot subscribe to a receipt before the repository starts");
    const unsubscribe = repository.subscribeReceipt(entry.command);
    receiptSubscriptions.set(entry.command.commandId, unsubscribe);
  };

  const deadLetter = async (
    activeNamespace: ReplicaNamespace,
    entry: OutboxEntry,
    message: string,
  ) => {
    const now = nowResolved();
    await deadLetterOutboxEntry(activeNamespace, entry.command.commandId, {
      deadLetteredAt: now,
      retainUntil: retainUntil(now),
      lastError: message,
    });
    await recordRecovery(
      RecoveryRecordSchema.parse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        ...activeNamespace,
        category:
          entry.command.notAfter.epochMilliseconds <= now.epochMilliseconds
            ? "expired"
            : "rejected",
        evidence: message,
        userAction: activeNamespace.gameId === null ? "retry" : "return-lobby",
        createdAt: now,
        retainUntil: retainUntil(now),
      }),
    );
  };

  const handleSendFailure = async (
    activeNamespace: ReplicaNamespace,
    context: SendableOutboxContext,
    entry: OutboxEntry,
    error: unknown,
  ) => {
    const message = errorMessage(error);
    const now = nowResolved();
    const decision = decideRetry({
      stableKey: entry.command.commandId,
      attemptCount: entry.attemptCount,
      nowEpochMilliseconds: now.epochMilliseconds,
      notAfterEpochMilliseconds: entry.command.notAfter.epochMilliseconds,
    });
    if (!isRetryableFirestoreError(error) || !decision.retry) {
      await deadLetter(activeNamespace, entry, message);
      return;
    }
    await releaseOutboxEntry(context, entry.command.commandId, {
      nextAttemptAt: ResolvedTimestampSchema.parse({
        state: "resolved",
        epochMilliseconds: decision.nextAttemptEpochMilliseconds,
      }),
      lastError: message,
    });
    publish({ state: "offline", since: now });
    schedule(decision.delayMilliseconds);
  };

  const sendEntry = async (
    activeNamespace: ReplicaNamespace,
    context: SendableOutboxContext,
    entry: OutboxEntry,
  ) => {
    const firestore = getFirestoreClient();
    if (!firestore) throw new Error("Firebase is disabled; remote commands cannot be sent");
    const claimed = await claimOutboxEntry(context, entry.command.commandId);
    if (claimed === null) return;
    publish({ state: "sending", commandId: claimed.command.commandId });
    try {
      if (claimed.command.kind === "create-session") {
        await bootstrapPlayerSession(firestore, activeNamespace.authUid, claimed.command);
        ensureReceiptSubscription(claimed);
      } else if (claimed.command.kind === "create-game") {
        await bootstrapGame(firestore, claimed.command);
        ensureReceiptSubscription(claimed);
      } else {
        ensureReceiptSubscription(claimed);
        await createRemoteCommand(firestore, claimed.command);
        if (
          claimed.command.kind !== "join-as-performer" &&
          claimed.command.kind !== "join-as-audience"
        ) {
          await processCommandEffects(firestore, claimed.command);
        }
      }
      // A committed command write is delivery evidence only. The exact,
      // server-confirmed receipt listener is the sole acknowledgement path.
      publish({ state: "reconciling" });
    } catch (error) {
      stopReceipt(claimed.command.commandId);
      await handleSendFailure(activeNamespace, context, claimed, error);
    }
  };

  const recoverInterruptedSends = async (
    activeNamespace: ReplicaNamespace,
    state: DurableNamespaceState,
  ) => {
    const now = nowResolved();
    const context = outboxContext(activeNamespace, state, now);
    for (const entry of state.outbox) {
      if (entry.status !== "sending") continue;
      if (entry.command.notAfter.epochMilliseconds <= now.epochMilliseconds) {
        await deadLetter(activeNamespace, entry, "Interrupted send exceeded command notAfter");
        continue;
      }
      await releaseOutboxEntry(context, entry.command.commandId, {
        nextAttemptAt: now,
        lastError: "Recovered an interrupted browser send",
      });
    }
  };

  async function runPump(): Promise<void> {
    const activeNamespace = namespace;
    if (!active || activeNamespace === null) return;
    const state = await readNamespaceState(activeNamespace.namespaceKey);
    const now = nowResolved();
    const context = outboxContext(activeNamespace, state, now);
    let nextRetryDelay: number | null = null;
    for (const queued of state.outbox) {
      if (queued.status !== "queued") continue;
      const classification = classifyOutboxSendability(queued, context);
      if (classification.sendable) continue;
      if (classification.reason === "retry-not-due" && queued.nextAttemptAt !== null) {
        const retryAt =
          queued.nextAttemptAt.state === "resolved"
            ? queued.nextAttemptAt.epochMilliseconds
            : queued.nextAttemptAt.localEstimateEpochMilliseconds;
        const delay = Math.max(1, retryAt - now.epochMilliseconds);
        nextRetryDelay = nextRetryDelay === null ? delay : Math.min(nextRetryDelay, delay);
        continue;
      }
      const terminal = isTerminalOutboxBlock(
        classification.reason,
        confirmedGameEvidence(activeNamespace, state),
      );
      if (terminal) {
        await deadLetter(
          activeNamespace,
          queued,
          `Command is no longer sendable: ${classification.reason}`,
        );
        schedule();
        return;
      }
      const deadlineDelay = Math.max(
        1,
        queued.command.notAfter.epochMilliseconds - now.epochMilliseconds,
      );
      nextRetryDelay =
        nextRetryDelay === null ? deadlineDelay : Math.min(nextRetryDelay, deadlineDelay);
    }
    const sendable = await listSendableOutbox(context);
    const [entry] = sendable;
    if (entry === undefined) {
      if (nextRetryDelay !== null) schedule(nextRetryDelay);
      return;
    }
    // Ordering is stable in IDB; one in flight command prevents local reordering.
    await sendEntry(activeNamespace, context, entry);
    if (active) schedule();
  }

  function pump(): Promise<void> {
    if (pumpPromise) return pumpPromise;
    pumpPromise = runPump()
      .catch(reportError)
      .finally(() => {
        pumpPromise = null;
      });
    return pumpPromise;
  }

  const stop = async () => {
    active = false;
    clearTimer();
    replicaUnsubscribe?.();
    replicaUnsubscribe = null;
    authUnsubscribe?.();
    authUnsubscribe = null;
    const stoppingRepository = repository;
    repository = null;
    commandFeedUnsubscribe?.();
    commandFeedUnsubscribe = null;
    if (stoppingRepository) await stoppingRepository.stop();
    for (const unsubscribe of receiptSubscriptions.values()) unsubscribe();
    receiptSubscriptions.clear();
    if (pumpPromise) await pumpPromise;
    await effectPromise;
    processedCommandIds.clear();
    namespace = null;
  };

  return {
    async start(rawNamespace) {
      // Listener/session teardown is a hard barrier before a namespace switch.
      await stop();
      publish({ state: "authenticating" });
      const parsedNamespace = ReplicaNamespaceSchema.parse(rawNamespace);
      const principal = await ensureAnonymousPrincipal();
      if (principal === null) throw new Error("Firebase is disabled; remote sync cannot start");
      const uid = FirebaseAuthUidSchema.parse(principal.uid);
      if (uid !== parsedNamespace.authUid) {
        throw new Error("Authenticated Firebase UID does not own the requested replica namespace");
      }
      const firestore = getFirestoreClient();
      if (!firestore) throw new Error("Firebase is disabled; remote sync cannot start");

      generation += 1;
      namespace = parsedNamespace;
      active = true;
      const initial = await readNamespaceState(parsedNamespace.namespaceKey);
      await recoverInterruptedSends(parsedNamespace, initial);
      options.onState(await readNamespaceState(parsedNamespace.namespaceKey));
      repository = subscribeNamespaceRepository({
        firestore,
        namespace: parsedNamespace,
        listenerGeneration: generation,
        onState: observeState,
        onError: reportError,
        ...(options.onPlayerSessionConfirmed
          ? {
              onPlayerSessionConfirmed: (player: PlayerSession) =>
                options.onPlayerSessionConfirmed?.(parsedNamespace, player),
            }
          : {}),
      });
      authUnsubscribe = subscribeFirebasePrincipal((nextPrincipal) => {
        if (active && (nextPrincipal === null || nextPrincipal.uid !== parsedNamespace.authUid)) {
          void stop()
            .then(() => publish({ state: "local-ready" }))
            .catch(reportError);
        }
      });
      replicaUnsubscribe = subscribeReplicaWrites((message) => {
        if (message.namespaceKey !== parsedNamespace.namespaceKey) return;
        void readInvalidatedState(message)
          .then((invalidated) => {
            if (invalidated.namespaceState) observeState(invalidated.namespaceState);
          })
          .catch(reportError);
      });
      publish({ state: "reconciling" });
      schedule();
    },
    stop,
    async shutdown(shutdownOptions) {
      await stop();
      if (shutdownOptions?.signOut) await signOutAnonymousPrincipal();
    },
    wake() {
      schedule();
    },
  };
}
