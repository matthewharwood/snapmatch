import {
  type ActiveSessionPointer,
  ActiveSessionPointerSchema,
  buildReplicaNamespaceKey,
  type Command,
  CommandIdSchema,
  CommandSchema,
  ContentHashSchema,
  CURRENT_SCHEMA_VERSION,
  GameIdSchema,
  type OutboxEntry,
  OutboxEntrySchema,
  ProjectionCheckpointSchema,
  PURGE_DELAY_MS,
  type ReplicaNamespace,
  ReplicaNamespaceSchema,
  ResolvedTimestampSchema,
  RevisionSchema,
} from "@snapmatch/schemas";
import * as z from "zod";

import {
  type PersistOptimisticCommandInput,
  PersistOptimisticCommandInputSchema,
  readNamespaceState,
} from "../persist";
import { computeProjectionHash } from "./projection-hash";

const GAME_COMMAND_DEADLINE_MS = 60_000;

export const GameCommandIntentSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("create-game"),
    gameId: GameIdSchema.optional(),
    catalogVersion: z.int().min(1),
  }),
  z.strictObject({
    kind: z.literal("join-as-performer"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
  }),
  z.strictObject({
    kind: z.literal("join-as-audience"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    audienceOfferCommandId: CommandIdSchema,
  }),
  z.strictObject({
    kind: z.literal("leave-game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
  }),
]);
export type GameCommandIntent = z.infer<typeof GameCommandIntentSchema>;

type GameCommandCrypto = {
  randomUUID: () => string;
  sha256Hex: (value: string) => Promise<string>;
};

type GameCommandDependencies = {
  crypto: GameCommandCrypto;
  nowEpochMilliseconds: () => number;
  readState: typeof readNamespaceState;
};

type GameCommandSettlementDependencies = {
  nowEpochMilliseconds: () => number;
  readState: typeof readNamespaceState;
  wait: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
};

export type GameCommandSettlementOptions = {
  signal?: AbortSignal;
};

export type PreparedGameCommand = {
  command: Command;
  namespace: ReplicaNamespace;
  persistence: PersistOptimisticCommandInput;
};

function browserCrypto(): GameCommandCrypto {
  if (typeof window === "undefined") throw new Error("Game commands require a browser runtime");
  return {
    randomUUID: () => window.crypto.randomUUID(),
    async sha256Hex(value) {
      const bytes = new TextEncoder().encode(value);
      const digest = await window.crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
        "",
      );
    },
  };
}

function resolvedAt(epochMilliseconds: number) {
  return ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });
}

function abortError(): Error {
  const error = new Error("Game command settlement was cancelled");
  error.name = "AbortError";
  return error;
}

function waitForDelay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    const abort = () => {
      globalThis.clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function gameNamespace(pointer: ActiveSessionPointer, gameId: z.infer<typeof GameIdSchema>) {
  const identity = {
    authUid: pointer.authUid,
    worldId: pointer.worldId,
    playerSessionId: pointer.playerSessionId,
    gameId,
  };
  return ReplicaNamespaceSchema.parse({
    ...identity,
    namespaceKey: buildReplicaNamespaceKey(identity),
  });
}

function commandPayload(intent: GameCommandIntent): Record<string, unknown> {
  switch (intent.kind) {
    case "create-game":
      return { catalogVersion: intent.catalogVersion };
    case "join-as-audience":
      return { audienceOfferCommandId: intent.audienceOfferCommandId };
    default:
      return {};
  }
}

function expectedRevision(intent: GameCommandIntent): number | null {
  return intent.kind === "create-game" ? null : intent.expectedGameRevision;
}

export async function prepareGameCommand(
  rawPointer: unknown,
  rawIntent: unknown,
  dependencyOverrides: Partial<GameCommandDependencies> = {},
): Promise<PreparedGameCommand> {
  const pointer = ActiveSessionPointerSchema.parse(rawPointer);
  const intent = GameCommandIntentSchema.parse(rawIntent);
  const crypto = dependencyOverrides.crypto ?? browserCrypto();
  const nowEpochMilliseconds = dependencyOverrides.nowEpochMilliseconds ?? Date.now;
  const readState = dependencyOverrides.readState ?? readNamespaceState;
  const gameId =
    intent.kind === "create-game"
      ? (intent.gameId ?? GameIdSchema.parse(crypto.randomUUID()))
      : intent.gameId;
  const enteringGame = intent.kind !== "leave-game";
  if (enteringGame && pointer.gameId !== null) {
    throw new Error("An active Game must be left before creating or joining another Game");
  }
  if (!enteringGame && pointer.gameId !== gameId) {
    throw new Error("Leave commands must target the confirmed active Game");
  }

  const namespace = gameNamespace(pointer, gameId);
  const now = nowEpochMilliseconds();
  const deadline = now + GAME_COMMAND_DEADLINE_MS;
  const payload = commandPayload(intent);
  const commandId = CommandIdSchema.parse(crypto.randomUUID());
  const payloadHash = ContentHashSchema.parse(
    await crypto.sha256Hex(JSON.stringify({ kind: intent.kind, payload })),
  );
  const command = CommandSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId,
    actorSessionId: pointer.playerSessionId,
    worldId: pointer.worldId,
    targetType: "game",
    targetId: gameId,
    gameId,
    expectedGameRevision: expectedRevision(intent),
    expectedGameStatus: intent.kind === "create-game" ? null : "pending",
    expectedGamePhase: null,
    payloadHash,
    clientCreatedAt: resolvedAt(now),
    submittedAt: { state: "pending", localEstimateEpochMilliseconds: now },
    notAfter: resolvedAt(deadline),
    expiresAt: resolvedAt(deadline),
    purgeAt: resolvedAt(deadline + PURGE_DELAY_MS),
    kind: intent.kind,
    payload,
  });

  const state = await readState(namespace.namespaceKey);
  const pendingCommandIdSet = new Set<typeof command.commandId>();
  for (const entry of state.outbox) {
    if (entry.status === "queued" || entry.status === "sending") {
      pendingCommandIdSet.add(entry.command.commandId);
    }
  }
  pendingCommandIdSet.add(command.commandId);
  const pendingCommandIds = [...pendingCommandIdSet];
  const committedRevision =
    state.projectionCheckpoint?.committedRevision ?? expectedRevision(intent) ?? 0;
  const checkpoint = ProjectionCheckpointSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ...namespace,
    committedRevision,
    pendingCommandIds,
    projectionHash: await computeProjectionHash({
      namespaceKey: namespace.namespaceKey,
      committedRevision,
      pendingCommandIds,
    }),
    updatedAt: resolvedAt(now),
  });
  const entry: OutboxEntry = OutboxEntrySchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ...namespace,
    command,
    orderingEpochMilliseconds: now,
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    status: "queued",
    receipt: null,
  });
  return {
    command,
    namespace,
    persistence: PersistOptimisticCommandInputSchema.parse({ entry, checkpoint }),
  };
}

/**
 * Waits on the durable prospective outbox entry, never on an optimistic UI flag.
 * Exact receipts settle the command before a route chooses its next action.
 */
export async function waitForGameCommandSettlement(
  rawPointer: unknown,
  rawCommand: unknown,
  options: GameCommandSettlementOptions = {},
  dependencyOverrides: Partial<GameCommandSettlementDependencies> = {},
): Promise<OutboxEntry> {
  const pointer = ActiveSessionPointerSchema.parse(rawPointer);
  const command = CommandSchema.parse(rawCommand);
  if (
    command.targetType !== "game" ||
    command.gameId === null ||
    command.actorSessionId !== pointer.playerSessionId ||
    command.worldId !== pointer.worldId
  ) {
    throw new Error("Game command settlement must use its owning Player session");
  }
  const namespace = gameNamespace(pointer, command.gameId);
  const nowEpochMilliseconds = dependencyOverrides.nowEpochMilliseconds ?? Date.now;
  const readState = dependencyOverrides.readState ?? readNamespaceState;
  const wait = dependencyOverrides.wait ?? waitForDelay;

  while (true) {
    if (options.signal?.aborted) throw abortError();
    const state = await readState(namespace.namespaceKey);
    const entry = state.outbox.find(
      (candidate) => candidate.command.commandId === command.commandId,
    );
    if (
      entry?.status === "acknowledged" ||
      entry?.status === "rejected" ||
      entry?.status === "quarantined" ||
      entry?.status === "dead-letter"
    ) {
      return entry;
    }
    const remaining = command.notAfter.epochMilliseconds - nowEpochMilliseconds();
    if (remaining <= 0) throw new Error("Game command did not settle before its deadline");
    await wait(Math.min(100, remaining), options.signal);
  }
}
