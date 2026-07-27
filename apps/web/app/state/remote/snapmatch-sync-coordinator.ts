import {
  type Command,
  type CommandReceipt,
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

export function isActiveCoordinatorGame(
  game: Pick<
    Game,
    "coordinatorSessionId" | "endedAt" | "returnToLobbyAt" | "expiresAt" | "endReason"
  > | null,
  playerSessionId: string,
): boolean {
  return (
    game !== null &&
    game.coordinatorSessionId === playerSessionId &&
    game.endedAt === null &&
    game.returnToLobbyAt === null &&
    game.expiresAt === null &&
    game.endReason === null
  );
}

export function shouldReleaseCommandFeedForCreatorLeave(
  command: Pick<
    Command,
    | "actorSessionId"
    | "kind"
    | "gameId"
    | "expectedGameRevision"
    | "expectedGameStatus"
    | "expectedGamePhase"
    | "notAfter"
  >,
  game: Pick<Game, "id" | "revision" | "status" | "phase" | "leftPerformerSessionId"> | null,
  nowEpochMilliseconds: number,
): boolean {
  return (
    game !== null &&
    command.kind === "leave-game" &&
    command.gameId === game.id &&
    command.actorSessionId === game.leftPerformerSessionId &&
    command.expectedGameRevision === game.revision &&
    command.expectedGameStatus === game.status &&
    command.expectedGamePhase === game.phase &&
    command.notAfter.epochMilliseconds > nowEpochMilliseconds &&
    game.status === "pending"
  );
}

type CoordinatorEffectCommand = Pick<
  Command,
  | "commandId"
  | "actorSessionId"
  | "kind"
  | "gameId"
  | "expectedGameRevision"
  | "expectedGameStatus"
  | "expectedGamePhase"
  | "notAfter"
>;

export function selectCoordinatorCommandEffects<EffectCommand extends CoordinatorEffectCommand>(
  commands: readonly EffectCommand[],
  coordinatorSessionId: string,
  game: Pick<Game, "id" | "revision" | "status" | "phase" | "leftPerformerSessionId"> | null,
  nowEpochMilliseconds: number,
  rejectedCreatorLeaveCommandIds?: ReadonlySet<string>,
): Array<{ command: EffectCommand; releasesCommandFeed: boolean }> {
  const selected: Array<{ command: EffectCommand; releasesCommandFeed: boolean }> = [];
  for (const command of commands) {
    if (!shouldProcessCoordinatorCommand(command, coordinatorSessionId)) continue;
    const releasesCommandFeed =
      !rejectedCreatorLeaveCommandIds?.has(command.commandId) &&
      shouldReleaseCommandFeedForCreatorLeave(command, game, nowEpochMilliseconds);
    selected.push({ command, releasesCommandFeed });
    if (releasesCommandFeed) break;
  }
  return selected;
}

export function shouldResumeCommandFeedAfterCreatorLeave(
  receipt: Pick<CommandReceipt, "outcome">,
): boolean {
  return receipt.outcome !== "accepted";
}

type CommandEffectGate<EffectCommand extends { commandId: string }, EffectResult> = {
  run: (command: EffectCommand, beforeEffect?: () => Promise<unknown>) => Promise<EffectResult>;
  drain: () => Promise<void>;
  clear: () => void;
};

/**
 * Serializes reducer effects and shares one in-flight promise per immutable
 * command. The outbox sender reserves its command before publishing it, so the
 * confirmed coordinator feed cannot concurrently reduce the same receipt.
 */
export function createCommandEffectGate<EffectCommand extends { commandId: string }, EffectResult>(
  processEffect: (command: EffectCommand) => Promise<EffectResult>,
): CommandEffectGate<EffectCommand, EffectResult> {
  const completedEffects = new Map<string, EffectResult>();
  const inFlightEffects = new Map<string, Promise<EffectResult>>();
  let effectTail: Promise<void> = Promise.resolve();

  return {
    run(command, beforeEffect) {
      if (completedEffects.has(command.commandId)) {
        return Promise.resolve(completedEffects.get(command.commandId) as EffectResult);
      }
      const existing = inFlightEffects.get(command.commandId);
      if (existing !== undefined) return existing;

      const effect = effectTail.then(async () => {
        await beforeEffect?.();
        const result = await processEffect(command);
        completedEffects.set(command.commandId, result);
        return result;
      });
      inFlightEffects.set(command.commandId, effect);
      effectTail = effect.then(
        () => undefined,
        () => undefined,
      );
      const clearInFlight = () => {
        if (inFlightEffects.get(command.commandId) === effect) {
          inFlightEffects.delete(command.commandId);
        }
      };
      void effect.then(clearInFlight, clearInFlight);
      return effect;
    },
    drain() {
      return effectTail;
    },
    clear() {
      completedEffects.clear();
      inFlightEffects.clear();
      effectTail = Promise.resolve();
    },
  };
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
  let commandFeedSubscriptionVersion = 0;
  let commandFeedSuspendedForCreatorLeave = false;
  let commandFeedSuspensionVersion = 0;
  let latestObservedState: DurableNamespaceState | null = null;
  let latestObservedStateVersion = 0;
  const rejectedCreatorLeaveCommandIds = new Set<string>();
  const receiptSubscriptions = new Map<string, () => void>();
  const commandEffects = createCommandEffectGate<Command, CommandReceipt>(async (command) => {
    const firestore = getFirestoreClient();
    if (!firestore) throw new Error("Firestore stopped during command processing");
    return processCommandEffects(firestore, command);
  });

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
  const stopCommandFeed = () => {
    commandFeedSubscriptionVersion += 1;
    const unsubscribe = commandFeedUnsubscribe;
    if (unsubscribe === null) return;
    commandFeedUnsubscribe = null;
    unsubscribe();
  };
  const suspendCommandFeedForCreatorLeave = () => {
    commandFeedSuspendedForCreatorLeave = true;
    commandFeedSuspensionVersion += 1;
    stopCommandFeed();
    return commandFeedSuspensionVersion;
  };

  const stopReceipt = (commandId: string) => {
    const unsubscribe = receiptSubscriptions.get(commandId);
    if (!unsubscribe) return;
    receiptSubscriptions.delete(commandId);
    unsubscribe();
  };

  function reconcileCommandFeed(): void {
    const activeNamespace = namespace;
    const observedState =
      activeNamespace !== null && latestObservedState?.namespaceKey === activeNamespace.namespaceKey
        ? latestObservedState
        : null;
    const game =
      activeNamespace !== null && observedState !== null
        ? currentGameFromState(activeNamespace, observedState)
        : null;
    const ownsCommandFeed =
      activeNamespace !== null &&
      repository !== null &&
      !commandFeedSuspendedForCreatorLeave &&
      isActiveCoordinatorGame(game, activeNamespace.playerSessionId);
    if (!ownsCommandFeed) stopCommandFeed();
    if (ownsCommandFeed && commandFeedUnsubscribe === null && repository !== null) {
      const feedGeneration = generation;
      commandFeedSubscriptionVersion += 1;
      const feedSubscriptionVersion = commandFeedSubscriptionVersion;
      const unsubscribe = repository.subscribeCoordinatorCommands((commands) => {
        if (
          !active ||
          generation !== feedGeneration ||
          namespace?.namespaceKey !== activeNamespace.namespaceKey ||
          commandFeedSubscriptionVersion !== feedSubscriptionVersion
        ) {
          return;
        }
        const currentState =
          latestObservedState?.namespaceKey === activeNamespace.namespaceKey
            ? latestObservedState
            : null;
        const currentGame =
          currentState === null ? null : currentGameFromState(activeNamespace, currentState);
        const effects = selectCoordinatorCommandEffects(
          commands,
          activeNamespace.playerSessionId,
          currentGame,
          Date.now(),
          rejectedCreatorLeaveCommandIds,
        );
        for (const { command, releasesCommandFeed } of effects) {
          const suspensionVersion = releasesCommandFeed
            ? suspendCommandFeedForCreatorLeave()
            : null;
          void commandEffects.run(command).then(
            (receipt) => {
              if (suspensionVersion !== null && shouldResumeCommandFeedAfterCreatorLeave(receipt)) {
                rejectedCreatorLeaveCommandIds.add(command.commandId);
                void resumeCommandFeedAfterCreatorLeave(
                  activeNamespace,
                  feedGeneration,
                  suspensionVersion,
                ).catch(reportError);
              }
            },
            (error) => {
              if (suspensionVersion !== null) {
                void resumeCommandFeedAfterCreatorLeave(
                  activeNamespace,
                  feedGeneration,
                  suspensionVersion,
                ).catch(reportError);
              }
              reportError(error);
            },
          );
        }
      });
      if (
        active &&
        generation === feedGeneration &&
        namespace?.namespaceKey === activeNamespace.namespaceKey &&
        commandFeedSubscriptionVersion === feedSubscriptionVersion
      ) {
        commandFeedUnsubscribe = unsubscribe;
      } else {
        unsubscribe();
      }
    }
  }

  function observeState(state: DurableNamespaceState): void {
    const activeNamespace = namespace;
    if (
      !active ||
      activeNamespace === null ||
      state.namespaceKey !== activeNamespace.namespaceKey
    ) {
      return;
    }
    latestObservedState = state;
    latestObservedStateVersion += 1;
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
    reconcileCommandFeed();
    schedule();
  }

  async function resumeCommandFeedAfterCreatorLeave(
    activeNamespace: ReplicaNamespace,
    activeGeneration: number,
    suspensionVersion: number,
  ): Promise<void> {
    const stillOwnsSuspension = () =>
      active &&
      generation === activeGeneration &&
      namespace?.namespaceKey === activeNamespace.namespaceKey &&
      commandFeedSuspendedForCreatorLeave &&
      commandFeedSuspensionVersion === suspensionVersion;
    if (!stillOwnsSuspension()) return;

    const observedVersionBeforeRead = latestObservedStateVersion;
    let freshState: DurableNamespaceState;
    try {
      freshState = await readNamespaceState(activeNamespace.namespaceKey);
    } catch (error) {
      if (stillOwnsSuspension()) {
        commandFeedSuspendedForCreatorLeave = false;
        reconcileCommandFeed();
        schedule();
      }
      throw error;
    }
    if (!stillOwnsSuspension()) return;
    commandFeedSuspendedForCreatorLeave = false;
    if (latestObservedStateVersion === observedVersionBeforeRead) {
      observeState(freshState);
    } else {
      reconcileCommandFeed();
      schedule();
    }
  }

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
    const sendGeneration = generation;
    let creatorFeedSuspensionVersion: number | null = null;
    try {
      if (claimed.command.kind === "create-session") {
        await bootstrapPlayerSession(firestore, activeNamespace.authUid, claimed.command);
        ensureReceiptSubscription(claimed);
      } else if (claimed.command.kind === "create-game") {
        await bootstrapGame(firestore, claimed.command);
        ensureReceiptSubscription(claimed);
      } else {
        ensureReceiptSubscription(claimed);
        if (
          claimed.command.kind === "join-as-performer" ||
          claimed.command.kind === "join-as-audience"
        ) {
          await createRemoteCommand(firestore, claimed.command);
        } else {
          if (
            shouldReleaseCommandFeedForCreatorLeave(
              claimed.command,
              context.currentGame,
              Date.now(),
            )
          ) {
            creatorFeedSuspensionVersion = suspendCommandFeedForCreatorLeave();
          }
          const receipt = await commandEffects.run(claimed.command, () =>
            createRemoteCommand(firestore, claimed.command),
          );
          if (
            creatorFeedSuspensionVersion !== null &&
            shouldResumeCommandFeedAfterCreatorLeave(receipt)
          ) {
            rejectedCreatorLeaveCommandIds.add(claimed.command.commandId);
            await resumeCommandFeedAfterCreatorLeave(
              activeNamespace,
              sendGeneration,
              creatorFeedSuspensionVersion,
            ).catch(reportError);
          }
        }
      }
      // A committed command write is delivery evidence only. The exact,
      // server-confirmed receipt listener is the sole acknowledgement path.
      publish({ state: "reconciling" });
    } catch (error) {
      stopReceipt(claimed.command.commandId);
      try {
        await handleSendFailure(activeNamespace, context, claimed, error);
      } finally {
        if (creatorFeedSuspensionVersion !== null) {
          await resumeCommandFeedAfterCreatorLeave(
            activeNamespace,
            sendGeneration,
            creatorFeedSuspensionVersion,
          ).catch(reportError);
        }
      }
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
    stopCommandFeed();
    if (stoppingRepository) await stoppingRepository.stop();
    for (const unsubscribe of receiptSubscriptions.values()) unsubscribe();
    receiptSubscriptions.clear();
    if (pumpPromise) await pumpPromise;
    await commandEffects.drain();
    commandEffects.clear();
    rejectedCreatorLeaveCommandIds.clear();
    commandFeedSuspendedForCreatorLeave = false;
    commandFeedSuspensionVersion += 1;
    latestObservedState = null;
    latestObservedStateVersion += 1;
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
