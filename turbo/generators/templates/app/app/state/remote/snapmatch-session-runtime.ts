import {
  type ActiveSessionPointer,
  ActiveSessionPointerSchema,
  buildReplicaNamespaceKey,
  type Command,
  type CommandId,
  CommandIdSchema,
  CommandSchema,
  ContentHashSchema,
  CURRENT_SCHEMA_VERSION,
  DisplayNameSchema,
  EpochMillisSchema,
  FirebaseAuthUidSchema,
  type OutboxEntry,
  OutboxEntrySchema,
  PlayerSessionIdSchema,
  ProjectionCheckpointSchema,
  PURGE_DELAY_MS,
  type RecoveryRecord,
  RecoveryRecordSchema,
  type ReplicaNamespace,
  ReplicaNamespaceSchema,
  ResolvedTimestampSchema,
  TabClaimIdHashSchema,
  WorldIdSchema,
} from "@snapmatch/schemas";
import * as z from "zod";

import { getDB } from "../db";
import {
  clearReplicaNamespace,
  completeRetirementIntent,
  listOwnedReplicaNamespaces,
  listRetirementIntents,
  persistOptimisticCommand,
  readNamespaceState,
  retireReplicaNamespace,
  setActiveSessionPointer,
  stageRetirementIntent,
} from "../persist";
import {
  type ReplicaNamespaceOwner,
  type RetirementIntent,
  RetirementIntentSchema,
  SESSION_CLAIM_STORAGE_KEY,
  StoredRetirementMarkerSchema,
} from "../storage-schema";
import { computeProjectionHash } from "./projection-hash";

export { SESSION_CLAIM_STORAGE_KEY, StoredRetirementMarkerSchema } from "../storage-schema";
export const SESSION_CLAIM_CHANNEL_NAME = "@snapmatch/{{name}}:session-claim";
export const HEARTBEAT_INTERVAL_MS = 30_000;
export const REMOTE_LEASE_MS = 90_000;
export const BINDING_LIFETIME_MS = 24 * 60 * 60 * 1_000;
export const CLAIM_HANDSHAKE_MS = 40;

const CREATE_SESSION_DEADLINE_MS = 5 * 60 * 1_000;
const HEARTBEAT_DEADLINE_MS = 60_000;
const ABANDON_SESSION_DEADLINE_MS = 5 * 60 * 1_000;
const RAW_TAB_CLAIM_BYTES = 32;

export function defaultPlayerDisplayName(playerSessionId: string): string {
  const suffix = playerSessionId.replaceAll("-", "").slice(-5).toUpperCase();
  return DisplayNameSchema.parse(`PLAYER.${suffix}`);
}

const PrincipalSchema = z.object({ uid: FirebaseAuthUidSchema }).strict();
const RawTabClaimSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const StoredSessionClaimSchema = z
  .object({
    schemaVersion: z.literal(1),
    authUid: FirebaseAuthUidSchema,
    playerSessionId: PlayerSessionIdSchema,
    displayName: DisplayNameSchema,
    rawTabClaim: RawTabClaimSchema,
    tabClaimIdHash: TabClaimIdHashSchema,
    claimedAtEpochMilliseconds: EpochMillisSchema,
    bindingExpiresAtEpochMilliseconds: EpochMillisSchema,
  })
  .strict()
  .refine(
    (claim) =>
      claim.bindingExpiresAtEpochMilliseconds - claim.claimedAtEpochMilliseconds ===
      BINDING_LIFETIME_MS,
    { error: "A tab claim has one immutable 24-hour binding lifetime" },
  );
export type StoredSessionClaim = z.infer<typeof StoredSessionClaimSchema>;

export type { StoredRetirementMarker } from "../storage-schema";

export const PublicSessionSchema = z
  .object({
    pointer: ActiveSessionPointerSchema,
    sessionNamespace: ReplicaNamespaceSchema,
    displayName: DisplayNameSchema,
    bindingExpiresAtEpochMilliseconds: EpochMillisSchema,
    resumed: z.boolean(),
  })
  .strict();
export type PublicSession = z.infer<typeof PublicSessionSchema>;

const RotationReasonSchema = z.enum(["abandoned", "binding-expired", "principal-lost"]);
export type RotationReason = z.infer<typeof RotationReasonSchema>;

function retirementDetails(reason: RotationReason | "invalid-session") {
  switch (reason) {
    case "abandoned":
      return {
        category: "abandoned-intent" as const,
        evidence: "The exact accepted abandon receipt retired this local session namespace",
        userAction: "dismiss" as const,
      };
    case "binding-expired":
      return {
        category: "expired" as const,
        evidence: "The immutable session binding expired and its local namespace was retired",
        userAction: "rotate-session" as const,
      };
    case "principal-lost":
      return {
        category: "rejected" as const,
        evidence: "The Firebase principal no longer owns this local session namespace",
        userAction: "rotate-session" as const,
      };
    default:
      return {
        category: "rejected" as const,
        evidence: "Stored session identity could not be safely resumed",
        userAction: "rotate-session" as const,
      };
  }
}

export const SessionRuntimeSnapshotSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("idle") }).strict(),
  z.object({ state: z.literal("starting") }).strict(),
  z.object({ state: z.literal("active"), session: PublicSessionSchema }).strict(),
  z
    .object({
      state: z.literal("abandoning"),
      session: PublicSessionSchema,
      commandId: CommandIdSchema,
    })
    .strict(),
  z
    .object({
      state: z.literal("recovery-required"),
      session: PublicSessionSchema,
      commandId: CommandIdSchema.nullable(),
      evidence: z.string().min(1).max(500),
    })
    .strict(),
  z.object({ state: z.literal("rotation-required"), reason: RotationReasonSchema }).strict(),
]);
export type SessionRuntimeSnapshot = z.infer<typeof SessionRuntimeSnapshotSchema>;

const ClaimProbeSchema = z
  .object({
    type: z.literal("claim-probe"),
    probeId: z.uuid(),
    instanceId: z.uuid(),
    instanceStartedAtEpochMilliseconds: EpochMillisSchema,
    tabClaimIdHash: TabClaimIdHashSchema,
  })
  .strict();
const ClaimOwnedSchema = z
  .object({
    type: z.literal("claim-owned"),
    probeId: z.uuid(),
    targetInstanceId: z.uuid(),
    ownerInstanceId: z.uuid(),
    ownerStartedAtEpochMilliseconds: EpochMillisSchema,
    tabClaimIdHash: TabClaimIdHashSchema,
  })
  .strict();
const ClaimReleasedSchema = z
  .object({
    type: z.literal("claim-released"),
    instanceId: z.uuid(),
    tabClaimIdHash: TabClaimIdHashSchema,
  })
  .strict();
const ClaimChannelMessageSchema = z.discriminatedUnion("type", [
  ClaimProbeSchema,
  ClaimOwnedSchema,
  ClaimReleasedSchema,
]);

const SessionCommandSubmissionSchema = z
  .object({
    namespace: ReplicaNamespaceSchema,
    command: CommandSchema,
  })
  .strict()
  .superRefine((submission, context) => {
    if (
      submission.namespace.gameId !== null ||
      submission.command.targetType !== "session" ||
      submission.command.gameId !== null ||
      submission.namespace.playerSessionId !== submission.command.actorSessionId
    ) {
      context.addIssue({
        code: "custom",
        message: "Presence commands must use the canonical lobby session namespace",
        path: ["namespace"],
      });
    }
  });
export type SessionCommandSubmission = z.infer<typeof SessionCommandSubmissionSchema>;

export type SessionStoragePort = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type ClaimChannelPort = {
  postMessage: (message: unknown) => void;
  addEventListener: (type: "message", listener: (event: { data: unknown }) => void) => void;
  removeEventListener: (type: "message", listener: (event: { data: unknown }) => void) => void;
  close: () => void;
};

export type SessionClockPort = {
  nowEpochMilliseconds: () => number;
  setTimeout: (callback: () => void, delayMilliseconds: number) => number;
  clearTimeout: (handle: number) => void;
};

export type SessionCryptoPort = {
  randomUUID: () => string;
  randomBytes: (length: number) => Uint8Array;
  sha256Hex: (value: string) => Promise<string>;
};

export type SessionLifecyclePort = {
  isForeground: () => boolean;
  isOnline: () => boolean;
  subscribeVisibility: (listener: () => void) => () => void;
  subscribeNetwork: (listener: () => void) => () => void;
};

export type AnonymousAuthPort = {
  ensureAnonymousPrincipal: () => Promise<unknown>;
  rotateAnonymousPrincipal: () => Promise<unknown>;
  subscribePrincipal: (listener: (principal: unknown) => void) => () => void;
};

export type SessionPersistencePort = {
  loadActiveSessionPointer: (tabClaimIdHash: string) => Promise<ActiveSessionPointer | null>;
  listOwnedNamespaces: (owner: ReplicaNamespaceOwner) => Promise<ReplicaNamespace[]>;
  listRetirementIntents: () => Promise<RetirementIntent[]>;
  stageRetirementIntent: (intent: RetirementIntent) => Promise<void>;
  completeRetirementIntent: (tabClaimIdHash: string) => Promise<void>;
  persistActiveSessionPointer: (pointer: ActiveSessionPointer) => Promise<void>;
  clearNamespace: (namespace: ReplicaNamespace) => Promise<void>;
  retireNamespace: (recovery: RecoveryRecord) => Promise<void>;
};

export type SessionCommandTransport = {
  submit: (submission: SessionCommandSubmission) => Promise<void>;
};

/** Structurally compatible with the session lane owned by RemoteSyncCoordinator. */
export type RemoteSyncPort = {
  start: (namespace: ReplicaNamespace) => Promise<void>;
  wake: () => void;
  stop: () => Promise<void>;
};

export type SessionRuntimeDependencies = {
  auth: AnonymousAuthPort;
  storage: SessionStoragePort;
  channel: ClaimChannelPort | null;
  clock: SessionClockPort;
  crypto: SessionCryptoPort;
  lifecycle: SessionLifecyclePort;
  persistence: SessionPersistencePort;
  commandTransport: SessionCommandTransport;
  sync: RemoteSyncPort;
  waitForClaimResponses: (delayMilliseconds: number) => Promise<void>;
};

export type SessionRuntimeOptions = {
  dependencies: SessionRuntimeDependencies;
  onSnapshot?: (snapshot: SessionRuntimeSnapshot) => void;
  onError?: (error: Error) => void;
};

export type SnapmatchSessionRuntime = {
  start: (displayName?: unknown) => Promise<PublicSession>;
  drainRetirements: () => Promise<void>;
  heartbeat: () => Promise<CommandId | null>;
  abandon: (reason?: "user-request" | "session-rotation") => Promise<CommandId>;
  observeOutboxEntry: (entry: unknown) => Promise<void>;
  stop: () => Promise<void>;
  dispose: () => Promise<void>;
  getSnapshot: () => SessionRuntimeSnapshot;
};

type CandidateHandshake = {
  probeId: string;
  tabClaimIdHash: string;
  duplicate: boolean;
};

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function resolvedAt(epochMilliseconds: number) {
  return ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });
}

function pendingAt(epochMilliseconds: number) {
  return {
    state: "pending" as const,
    localEstimateEpochMilliseconds: EpochMillisSchema.parse(epochMilliseconds),
  };
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function canonicalSessionNamespace(authUid: string, playerSessionId: string): ReplicaNamespace {
  return ReplicaNamespaceSchema.parse({
    namespaceKey: buildReplicaNamespaceKey({
      authUid: FirebaseAuthUidSchema.parse(authUid),
      worldId: WorldIdSchema.parse("main"),
      playerSessionId: PlayerSessionIdSchema.parse(playerSessionId),
      gameId: null,
    }),
    authUid,
    worldId: "main",
    playerSessionId,
    gameId: null,
  });
}

function namespaceOwner(namespace: ReplicaNamespace): ReplicaNamespaceOwner {
  return {
    authUid: namespace.authUid,
    worldId: namespace.worldId,
    playerSessionId: namespace.playerSessionId,
  };
}

function sameSessionIdentity(pointer: ActiveSessionPointer, claim: StoredSessionClaim): boolean {
  return (
    pointer.authUid === claim.authUid &&
    pointer.worldId === "main" &&
    pointer.playerSessionId === claim.playerSessionId &&
    pointer.tabClaimIdHash === claim.tabClaimIdHash
  );
}

function isOlderInstance(
  ownerStartedAt: number,
  ownerId: string,
  candidateStartedAt: number,
  candidateId: string,
): boolean {
  return (
    ownerStartedAt < candidateStartedAt ||
    (ownerStartedAt === candidateStartedAt && ownerId < candidateId)
  );
}

async function hashPayload(
  cryptoPort: SessionCryptoPort,
  kind: string,
  payload: unknown,
): Promise<string> {
  return ContentHashSchema.parse(await cryptoPort.sha256Hex(JSON.stringify({ kind, payload })));
}

async function buildSessionCommand(input: {
  crypto: SessionCryptoPort;
  namespace: ReplicaNamespace;
  kind: "create-session" | "heartbeat" | "abandon-session";
  payload: unknown;
  nowEpochMilliseconds: number;
  deadlineMilliseconds: number;
}): Promise<Command> {
  const commandId = CommandIdSchema.parse(input.crypto.randomUUID());
  const notAfterEpochMilliseconds = input.nowEpochMilliseconds + input.deadlineMilliseconds;
  return CommandSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId,
    actorSessionId: input.namespace.playerSessionId,
    worldId: input.namespace.worldId,
    targetType: "session",
    targetId: input.namespace.playerSessionId,
    gameId: null,
    expectedGameRevision: null,
    expectedGameStatus: null,
    expectedGamePhase: null,
    payloadHash: await hashPayload(input.crypto, input.kind, input.payload),
    clientCreatedAt: resolvedAt(input.nowEpochMilliseconds),
    submittedAt: pendingAt(input.nowEpochMilliseconds),
    notAfter: resolvedAt(notAfterEpochMilliseconds),
    expiresAt: resolvedAt(notAfterEpochMilliseconds),
    purgeAt: resolvedAt(notAfterEpochMilliseconds + PURGE_DELAY_MS),
    kind: input.kind,
    payload: input.payload,
  });
}

export function createIndexedDbSessionPersistencePort(): SessionPersistencePort {
  return {
    async loadActiveSessionPointer(rawTabClaimIdHash) {
      const tabClaimIdHash = TabClaimIdHashSchema.parse(rawTabClaimIdHash);
      const database = await getDB();
      const raw = await database.get("activeSessionPointers", tabClaimIdHash);
      if (raw === undefined) return null;
      return ActiveSessionPointerSchema.parse(raw);
    },
    listOwnedNamespaces: listOwnedReplicaNamespaces,
    listRetirementIntents,
    stageRetirementIntent,
    completeRetirementIntent,
    persistActiveSessionPointer: setActiveSessionPointer,
    clearNamespace: clearReplicaNamespace,
    retireNamespace: retireReplicaNamespace,
  };
}

export function createDurableSessionCommandTransport(
  input: { nowEpochMilliseconds?: () => number } = {},
): SessionCommandTransport {
  const nowEpochMilliseconds = input.nowEpochMilliseconds ?? Date.now;
  return {
    async submit(rawSubmission) {
      const submission = SessionCommandSubmissionSchema.parse(rawSubmission);
      const state = await readNamespaceState(submission.namespace.namespaceKey);
      const activePendingIds = state.outbox
        .filter((entry) => entry.status === "queued" || entry.status === "sending")
        .map((entry) => entry.command.commandId);
      const pendingCommandIds = [...new Set([...activePendingIds, submission.command.commandId])];
      const committedRevision = state.projectionCheckpoint?.committedRevision ?? 0;
      const updatedAtEpochMilliseconds = EpochMillisSchema.parse(nowEpochMilliseconds());
      const projectionHash = await computeProjectionHash({
        namespaceKey: submission.namespace.namespaceKey,
        committedRevision,
        pendingCommandIds,
      });
      const entry = OutboxEntrySchema.parse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        ...submission.namespace,
        command: submission.command,
        orderingEpochMilliseconds: submission.command.clientCreatedAt.epochMilliseconds,
        attemptCount: 0,
        nextAttemptAt: null,
        lastError: null,
        status: "queued",
        receipt: null,
      });
      const checkpoint = ProjectionCheckpointSchema.parse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        ...submission.namespace,
        committedRevision,
        pendingCommandIds,
        projectionHash,
        updatedAt: resolvedAt(updatedAtEpochMilliseconds),
      });
      await persistOptimisticCommand({ entry, checkpoint });
    },
  };
}

export function createBrowserSessionPlatform(): Pick<
  SessionRuntimeDependencies,
  "storage" | "channel" | "clock" | "crypto" | "lifecycle" | "waitForClaimResponses"
> | null {
  if (typeof window === "undefined" || typeof document === "undefined") return null;
  const browserChannel =
    "BroadcastChannel" in window
      ? (new BroadcastChannel(SESSION_CLAIM_CHANNEL_NAME) as ClaimChannelPort)
      : null;
  const cryptoPort: SessionCryptoPort = {
    randomUUID() {
      return window.crypto.randomUUID();
    },
    randomBytes(length) {
      return window.crypto.getRandomValues(new Uint8Array(length));
    },
    async sha256Hex(value) {
      const bytes = new TextEncoder().encode(value);
      return bytesToHex(new Uint8Array(await window.crypto.subtle.digest("SHA-256", bytes)));
    },
  };
  return {
    storage: window.sessionStorage,
    channel: browserChannel,
    clock: {
      nowEpochMilliseconds: Date.now,
      setTimeout: window.setTimeout.bind(window),
      clearTimeout: window.clearTimeout.bind(window),
    },
    crypto: cryptoPort,
    lifecycle: {
      isForeground: () => document.visibilityState === "visible",
      isOnline: () => window.navigator.onLine,
      subscribeVisibility(listener) {
        document.addEventListener("visibilitychange", listener);
        return () => document.removeEventListener("visibilitychange", listener);
      },
      subscribeNetwork(listener) {
        window.addEventListener("online", listener);
        window.addEventListener("offline", listener);
        return () => {
          window.removeEventListener("online", listener);
          window.removeEventListener("offline", listener);
        };
      },
    },
    waitForClaimResponses: (delayMilliseconds) =>
      new Promise((resolve) => window.setTimeout(resolve, delayMilliseconds)),
  };
}

export function createSnapmatchSessionRuntime(
  options: SessionRuntimeOptions,
): SnapmatchSessionRuntime {
  const dependencies = options.dependencies;
  const instanceId = z.uuid().parse(dependencies.crypto.randomUUID());
  const instanceStartedAtEpochMilliseconds = EpochMillisSchema.parse(
    dependencies.clock.nowEpochMilliseconds(),
  );
  let snapshot: SessionRuntimeSnapshot = { state: "idle" };
  let activeSession: PublicSession | null = null;
  let activeClaimHash: string | null = null;
  let candidateHandshake: CandidateHandshake | null = null;
  const pendingRetirements = new Map<string, RetirementIntent>();
  let pendingAbandonCommandId: CommandId | null = null;
  let heartbeatTimer: number | null = null;
  let bindingTimer: number | null = null;
  let unsubscribeVisibility: (() => void) | null = null;
  let unsubscribeNetwork: (() => void) | null = null;
  let unsubscribePrincipal: (() => void) | null = null;
  let lastForeground = dependencies.lifecycle.isForeground();
  let lastOnline = dependencies.lifecycle.isOnline();
  let lastHeartbeatAtEpochMilliseconds: number | null = null;
  let disposed = false;
  let operation = Promise.resolve();

  const publish = (rawSnapshot: SessionRuntimeSnapshot) => {
    snapshot = SessionRuntimeSnapshotSchema.parse(rawSnapshot);
    options.onSnapshot?.(snapshot);
  };
  const reportError = (error: unknown) => options.onError?.(asError(error));
  const exclusive = <T>(run: () => Promise<T>): Promise<T> => {
    const next = operation.then(run, run);
    operation = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const clearHeartbeatTimer = () => {
    if (heartbeatTimer !== null) dependencies.clock.clearTimeout(heartbeatTimer);
    heartbeatTimer = null;
  };
  const clearBindingTimer = () => {
    if (bindingTimer !== null) dependencies.clock.clearTimeout(bindingTimer);
    bindingTimer = null;
  };
  const removeLifecycleSubscriptions = () => {
    unsubscribeVisibility?.();
    unsubscribeNetwork?.();
    unsubscribePrincipal?.();
    unsubscribeVisibility = null;
    unsubscribeNetwork = null;
    unsubscribePrincipal = null;
  };
  const removeStoredClaim = () => {
    dependencies.storage.removeItem(SESSION_CLAIM_STORAGE_KEY);
  };
  const storeClaim = (claim: StoredSessionClaim) => {
    dependencies.storage.setItem(
      SESSION_CLAIM_STORAGE_KEY,
      JSON.stringify(StoredSessionClaimSchema.parse(claim)),
    );
  };
  const storeRetirementMarker = (retirement: RetirementIntent) => {
    dependencies.storage.setItem(
      SESSION_CLAIM_STORAGE_KEY,
      JSON.stringify(
        StoredRetirementMarkerSchema.parse({
          schemaVersion: 1,
          state: "retirement-pending",
          retirement,
        }),
      ),
    );
  };
  const removeStoredRetirementMarker = (retirement: RetirementIntent) => {
    const encoded = dependencies.storage.getItem(SESSION_CLAIM_STORAGE_KEY);
    if (encoded === null) return;
    try {
      const marker = StoredRetirementMarkerSchema.safeParse(JSON.parse(encoded));
      if (marker.success && marker.data.retirement.tabClaimIdHash === retirement.tabClaimIdHash) {
        removeStoredClaim();
      }
    } catch {
      // A newer or malformed value is left for the normal startup parser.
    }
  };
  const readStoredIdentity = async (): Promise<
    | { state: "claim"; claim: StoredSessionClaim }
    | { state: "retirement-pending"; retirement: RetirementIntent }
    | null
  > => {
    const encoded = dependencies.storage.getItem(SESSION_CLAIM_STORAGE_KEY);
    if (encoded === null) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(encoded);
    } catch {
      removeStoredClaim();
      return null;
    }
    const marker = StoredRetirementMarkerSchema.safeParse(raw);
    if (marker.success) {
      return { state: "retirement-pending", retirement: marker.data.retirement };
    }
    const parsed = StoredSessionClaimSchema.safeParse(raw);
    if (!parsed.success) {
      removeStoredClaim();
      return null;
    }
    const actualHash = TabClaimIdHashSchema.parse(
      await dependencies.crypto.sha256Hex(parsed.data.rawTabClaim),
    );
    if (actualHash !== parsed.data.tabClaimIdHash) {
      removeStoredClaim();
      return null;
    }
    return { state: "claim", claim: parsed.data };
  };

  const channelListener = (event: { data: unknown }) => {
    const result = ClaimChannelMessageSchema.safeParse(event.data);
    if (!result.success) return;
    const message = result.data;
    if (message.type === "claim-released") return;
    if (message.type === "claim-owned") {
      if (
        candidateHandshake !== null &&
        message.targetInstanceId === instanceId &&
        message.probeId === candidateHandshake.probeId &&
        message.tabClaimIdHash === candidateHandshake.tabClaimIdHash &&
        isOlderInstance(
          message.ownerStartedAtEpochMilliseconds,
          message.ownerInstanceId,
          instanceStartedAtEpochMilliseconds,
          instanceId,
        )
      ) {
        candidateHandshake.duplicate = true;
      }
      return;
    }
    if (message.instanceId === instanceId) return;
    const ownsHash =
      activeClaimHash === message.tabClaimIdHash ||
      candidateHandshake?.tabClaimIdHash === message.tabClaimIdHash;
    if (!ownsHash) return;
    const selfPrecedesSender = isOlderInstance(
      instanceStartedAtEpochMilliseconds,
      instanceId,
      message.instanceStartedAtEpochMilliseconds,
      message.instanceId,
    );
    if (!selfPrecedesSender) return;
    dependencies.channel?.postMessage(
      ClaimOwnedSchema.parse({
        type: "claim-owned",
        probeId: message.probeId,
        targetInstanceId: message.instanceId,
        ownerInstanceId: instanceId,
        ownerStartedAtEpochMilliseconds: instanceStartedAtEpochMilliseconds,
        tabClaimIdHash: message.tabClaimIdHash,
      }),
    );
  };
  dependencies.channel?.addEventListener("message", channelListener);

  const claimIsDuplicated = async (tabClaimIdHash: string): Promise<boolean> => {
    if (dependencies.channel === null) return true;
    const probeId = z.uuid().parse(dependencies.crypto.randomUUID());
    candidateHandshake = { probeId, tabClaimIdHash, duplicate: false };
    dependencies.channel.postMessage(
      ClaimProbeSchema.parse({
        type: "claim-probe",
        probeId,
        instanceId,
        instanceStartedAtEpochMilliseconds,
        tabClaimIdHash,
      }),
    );
    await dependencies.waitForClaimResponses(CLAIM_HANDSHAKE_MS);
    const duplicate = candidateHandshake?.duplicate ?? true;
    candidateHandshake = null;
    return duplicate;
  };

  const retireNamespaces = async (
    namespaces: readonly ReplicaNamespace[],
    reason: RotationReason | "invalid-session",
  ) => {
    const createdAt = resolvedAt(dependencies.clock.nowEpochMilliseconds());
    const retainUntil = resolvedAt(createdAt.epochMilliseconds + PURGE_DELAY_MS);
    const details = retirementDetails(reason);
    const unique = new Map(namespaces.map((namespace) => [namespace.namespaceKey, namespace]));
    const failures: unknown[] = [];
    for (const namespace of unique.values()) {
      try {
        await dependencies.persistence.retireNamespace(
          RecoveryRecordSchema.parse({
            schemaVersion: CURRENT_SCHEMA_VERSION,
            ...namespace,
            ...details,
            createdAt,
            retainUntil,
          }),
        );
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw asError(failures[0]);
  };

  const retireIdentityNamespaces = async (retirement: RetirementIntent) => {
    const sessionNamespace = ReplicaNamespaceSchema.parse({
      namespaceKey: retirement.namespaceKey,
      authUid: retirement.authUid,
      worldId: retirement.worldId,
      playerSessionId: retirement.playerSessionId,
      gameId: retirement.gameId,
    });
    const ownedNamespaces = await dependencies.persistence.listOwnedNamespaces(
      namespaceOwner(sessionNamespace),
    );
    const currentPointer = await dependencies.persistence.loadActiveSessionPointer(
      retirement.tabClaimIdHash,
    );
    const namespaces = [sessionNamespace, ...ownedNamespaces];
    if (currentPointer !== null) {
      namespaces.push(
        ReplicaNamespaceSchema.parse({
          namespaceKey: currentPointer.namespaceKey,
          authUid: currentPointer.authUid,
          worldId: currentPointer.worldId,
          playerSessionId: currentPointer.playerSessionId,
          gameId: currentPointer.gameId,
        }),
      );
    }
    await retireNamespaces(namespaces, retirement.reason);
  };

  const stageRetirement = (retirement: RetirementIntent): Promise<void> => {
    pendingRetirements.set(retirement.tabClaimIdHash, retirement);
    return dependencies.persistence.stageRetirementIntent(retirement);
  };

  const flushRetirement = async (
    retirement: RetirementIntent,
    staged = stageRetirement(retirement),
  ) => {
    await staged;
    await retireIdentityNamespaces(retirement);
    await dependencies.persistence.completeRetirementIntent(retirement.tabClaimIdHash);
    pendingRetirements.delete(retirement.tabClaimIdHash);
    removeStoredRetirementMarker(retirement);
  };

  const flushPendingRetirements = async () => {
    const persisted = await dependencies.persistence.listRetirementIntents();
    for (const retirement of persisted) {
      pendingRetirements.set(retirement.tabClaimIdHash, retirement);
    }
    const failures: unknown[] = [];
    for (const retirement of pendingRetirements.values()) {
      try {
        await flushRetirement(retirement);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw asError(failures[0]);
  };

  const drainRetirements = async () => {
    const storedIdentity = await readStoredIdentity();
    if (storedIdentity?.state === "retirement-pending") {
      await flushRetirement(storedIdentity.retirement);
    }
    await flushPendingRetirements();
    return storedIdentity;
  };

  const stopActiveWork = async () => {
    clearHeartbeatTimer();
    clearBindingTimer();
    removeLifecycleSubscriptions();
    await dependencies.sync.stop();
  };

  const hardTeardown = async (reason: RotationReason) => {
    const session = activeSession;
    const retirement =
      session === null
        ? null
        : RetirementIntentSchema.parse({
            schemaVersion: 1,
            ...session.sessionNamespace,
            tabClaimIdHash: session.pointer.tabClaimIdHash,
            reason,
            stagedAt: resolvedAt(dependencies.clock.nowEpochMilliseconds()),
          });
    let staging: Promise<void> | null = null;
    if (retirement !== null) {
      storeRetirementMarker(retirement);
      staging = stageRetirement(retirement);
    }
    // Attach a handler immediately while sync shutdown completes; the original
    // promise is still awaited below so staging failures remain fail-closed.
    void staging?.catch(() => undefined);
    // Start the hard barrier first, but never let slow listener shutdown keep a
    // stale identity rendered. The sync port becomes inactive synchronously.
    const stopping = stopActiveWork();
    if (activeClaimHash !== null) {
      dependencies.channel?.postMessage(
        ClaimReleasedSchema.parse({
          type: "claim-released",
          instanceId,
          tabClaimIdHash: activeClaimHash,
        }),
      );
    }
    activeSession = null;
    activeClaimHash = null;
    pendingAbandonCommandId = null;
    publish({ state: "rotation-required", reason });
    await stopping.catch(reportError);
    if (retirement !== null && staging !== null) {
      await flushRetirement(retirement, staging).catch(reportError);
    }
  };

  const sendHeartbeat = async (): Promise<CommandId | null> => {
    const session = activeSession;
    if (session === null || pendingAbandonCommandId !== null) return null;
    const now = dependencies.clock.nowEpochMilliseconds();
    if (now >= session.bindingExpiresAtEpochMilliseconds) {
      await hardTeardown("binding-expired");
      return null;
    }
    if (!dependencies.lifecycle.isForeground() || !dependencies.lifecycle.isOnline()) return null;
    if (
      lastHeartbeatAtEpochMilliseconds !== null &&
      now - lastHeartbeatAtEpochMilliseconds < 1_000
    ) {
      return null;
    }
    const payload = { leaseExpiresAt: resolvedAt(now + REMOTE_LEASE_MS) };
    const command = await buildSessionCommand({
      crypto: dependencies.crypto,
      namespace: session.sessionNamespace,
      kind: "heartbeat",
      payload,
      nowEpochMilliseconds: now,
      deadlineMilliseconds: HEARTBEAT_DEADLINE_MS,
    });
    await dependencies.commandTransport.submit({
      namespace: session.sessionNamespace,
      command,
    });
    lastHeartbeatAtEpochMilliseconds = now;
    dependencies.sync.wake();
    return command.commandId;
  };

  const scheduleHeartbeat = () => {
    clearHeartbeatTimer();
    if (
      activeSession === null ||
      pendingAbandonCommandId !== null ||
      !dependencies.lifecycle.isForeground() ||
      !dependencies.lifecycle.isOnline()
    ) {
      return;
    }
    heartbeatTimer = dependencies.clock.setTimeout(() => {
      heartbeatTimer = null;
      void exclusive(() => sendHeartbeat())
        .catch(reportError)
        .finally(scheduleHeartbeat);
    }, HEARTBEAT_INTERVAL_MS);
  };

  const installActiveLifecycle = (session: PublicSession) => {
    lastForeground = dependencies.lifecycle.isForeground();
    lastOnline = dependencies.lifecycle.isOnline();
    unsubscribeVisibility = dependencies.lifecycle.subscribeVisibility(() => {
      const foreground = dependencies.lifecycle.isForeground();
      const restored = !lastForeground && foreground;
      lastForeground = foreground;
      if (!foreground) clearHeartbeatTimer();
      if (restored && dependencies.lifecycle.isOnline()) {
        void exclusive(() => sendHeartbeat())
          .catch(reportError)
          .finally(scheduleHeartbeat);
      } else {
        scheduleHeartbeat();
      }
    });
    unsubscribeNetwork = dependencies.lifecycle.subscribeNetwork(() => {
      const online = dependencies.lifecycle.isOnline();
      const restored = !lastOnline && online;
      lastOnline = online;
      if (!online) clearHeartbeatTimer();
      if (restored && dependencies.lifecycle.isForeground()) {
        void exclusive(() => sendHeartbeat())
          .catch(reportError)
          .finally(scheduleHeartbeat);
      } else {
        scheduleHeartbeat();
      }
    });
    unsubscribePrincipal = dependencies.auth.subscribePrincipal((rawPrincipal) => {
      const principal = PrincipalSchema.safeParse(rawPrincipal);
      if (principal.success && principal.data.uid === session.pointer.authUid) return;
      void exclusive(() => hardTeardown("principal-lost")).catch(reportError);
    });
    const remaining = Math.max(
      0,
      session.bindingExpiresAtEpochMilliseconds - dependencies.clock.nowEpochMilliseconds(),
    );
    bindingTimer = dependencies.clock.setTimeout(() => {
      bindingTimer = null;
      void exclusive(() => hardTeardown("binding-expired")).catch(reportError);
    }, remaining);
    scheduleHeartbeat();
  };

  const exposeAndStart = async (session: PublicSession, claim: StoredSessionClaim) => {
    activeSession = PublicSessionSchema.parse(session);
    activeClaimHash = claim.tabClaimIdHash;
    storeClaim(claim);
    publish({ state: "active", session: activeSession });
    installActiveLifecycle(activeSession);
    try {
      await dependencies.sync.start(activeSession.sessionNamespace);
      dependencies.sync.wake();
      await sendHeartbeat();
    } catch (error) {
      const message = asError(error).message.slice(0, 500) || "Remote session sync failed";
      publish({
        state: "recovery-required",
        session: activeSession,
        commandId: null,
        evidence: message,
      });
      reportError(error);
    }
    return activeSession;
  };

  const invalidateStoredIdentity = async (
    claim: StoredSessionClaim,
    reason: "binding-expired" | "principal-lost" | "invalid-session",
  ) => {
    const retirement = RetirementIntentSchema.parse({
      schemaVersion: 1,
      ...canonicalSessionNamespace(claim.authUid, claim.playerSessionId),
      tabClaimIdHash: claim.tabClaimIdHash,
      reason,
      stagedAt: resolvedAt(dependencies.clock.nowEpochMilliseconds()),
    });
    storeRetirementMarker(retirement);
    const staging = stageRetirement(retirement);
    await staging;
    await flushRetirement(retirement, Promise.resolve());
  };

  const resumeStoredSession = async (
    claim: StoredSessionClaim,
    principalUid: string,
  ): Promise<{ session: PublicSession | null; duplicated: boolean }> => {
    const now = dependencies.clock.nowEpochMilliseconds();
    if (claim.authUid !== principalUid) {
      await invalidateStoredIdentity(claim, "principal-lost");
      return { session: null, duplicated: false };
    }
    if (now >= claim.bindingExpiresAtEpochMilliseconds) {
      await invalidateStoredIdentity(claim, "binding-expired");
      return { session: null, duplicated: false };
    }
    if (await claimIsDuplicated(claim.tabClaimIdHash)) {
      removeStoredClaim();
      return { session: null, duplicated: true };
    }
    const pointer = await dependencies.persistence.loadActiveSessionPointer(claim.tabClaimIdHash);
    if (pointer === null || !sameSessionIdentity(pointer, claim)) {
      await invalidateStoredIdentity(claim, "invalid-session");
      return { session: null, duplicated: false };
    }
    const updatedPointer = ActiveSessionPointerSchema.parse({
      ...pointer,
      updatedAt: resolvedAt(now),
    });
    await dependencies.persistence.persistActiveSessionPointer(updatedPointer);
    const sessionNamespace = canonicalSessionNamespace(principalUid, claim.playerSessionId);
    return {
      session: PublicSessionSchema.parse({
        pointer: updatedPointer,
        sessionNamespace,
        displayName: claim.displayName,
        bindingExpiresAtEpochMilliseconds: claim.bindingExpiresAtEpochMilliseconds,
        resumed: true,
      }),
      duplicated: false,
    };
  };

  const createFreshSession = async (
    principalUid: string,
    rawDisplayName: unknown,
  ): Promise<{ session: PublicSession; claim: StoredSessionClaim }> => {
    const now = dependencies.clock.nowEpochMilliseconds();
    const playerSessionId = PlayerSessionIdSchema.parse(dependencies.crypto.randomUUID());
    const displayName =
      rawDisplayName === undefined
        ? defaultPlayerDisplayName(playerSessionId)
        : DisplayNameSchema.parse(rawDisplayName);
    const rawTabClaim = RawTabClaimSchema.parse(
      bytesToHex(dependencies.crypto.randomBytes(RAW_TAB_CLAIM_BYTES)),
    );
    const tabClaimIdHash = TabClaimIdHashSchema.parse(
      await dependencies.crypto.sha256Hex(rawTabClaim),
    );
    const sessionNamespace = canonicalSessionNamespace(principalUid, playerSessionId);
    const claimedAt = resolvedAt(now);
    const pointer = ActiveSessionPointerSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      ...sessionNamespace,
      tabClaimIdHash,
      claimedAt,
      updatedAt: claimedAt,
    });
    const claim = StoredSessionClaimSchema.parse({
      schemaVersion: 1,
      authUid: principalUid,
      playerSessionId,
      displayName,
      rawTabClaim,
      tabClaimIdHash,
      claimedAtEpochMilliseconds: now,
      bindingExpiresAtEpochMilliseconds: now + BINDING_LIFETIME_MS,
    });
    const command = await buildSessionCommand({
      crypto: dependencies.crypto,
      namespace: sessionNamespace,
      kind: "create-session",
      payload: { displayName, tabClaimIdHash },
      nowEpochMilliseconds: now,
      deadlineMilliseconds: CREATE_SESSION_DEADLINE_MS,
    });
    try {
      await dependencies.commandTransport.submit({ namespace: sessionNamespace, command });
      await dependencies.persistence.persistActiveSessionPointer(pointer);
    } catch (error) {
      await dependencies.persistence.clearNamespace(sessionNamespace).catch(reportError);
      throw error;
    }
    return {
      session: PublicSessionSchema.parse({
        pointer,
        sessionNamespace,
        displayName,
        bindingExpiresAtEpochMilliseconds: claim.bindingExpiresAtEpochMilliseconds,
        resumed: false,
      }),
      claim,
    };
  };

  return {
    start(rawDisplayName) {
      return exclusive(async () => {
        if (disposed) throw new Error("Session runtime is disposed");
        if (activeSession !== null) return activeSession;
        const storedIdentity = await drainRetirements();
        // A replacement identity cannot bootstrap until every prior namespace
        // has completed its fail-closed retirement retry.
        const suppliedDisplayName =
          rawDisplayName === undefined ? null : DisplayNameSchema.parse(rawDisplayName);
        publish({ state: "starting" });
        let principal = PrincipalSchema.parse(await dependencies.auth.ensureAnonymousPrincipal());
        const stored = storedIdentity?.state === "claim" ? storedIdentity.claim : null;
        let duplicated = false;
        if (stored !== null) {
          const resumed = await resumeStoredSession(stored, principal.uid);
          if (resumed.session !== null) return exposeAndStart(resumed.session, stored);
          duplicated = resumed.duplicated;
        }
        if (duplicated) {
          // A duplicated tab may have hydrated the copied pointer already. Stop
          // that lane before replacing the copied Firebase principal.
          await dependencies.sync.stop();
          const rotated = PrincipalSchema.parse(await dependencies.auth.rotateAnonymousPrincipal());
          if (rotated.uid === principal.uid) {
            throw new Error("Duplicate-tab recovery must rotate the Firebase principal");
          }
          principal = rotated;
        }
        const inheritedDisplayName =
          stored !== null && stored.displayName !== defaultPlayerDisplayName(stored.playerSessionId)
            ? stored.displayName
            : undefined;
        const displayName = suppliedDisplayName ?? inheritedDisplayName;
        const fresh = await createFreshSession(principal.uid, displayName);
        return exposeAndStart(fresh.session, fresh.claim);
      });
    },
    drainRetirements() {
      return exclusive(async () => {
        await drainRetirements();
      });
    },
    heartbeat() {
      return exclusive(async () => {
        const commandId = await sendHeartbeat();
        scheduleHeartbeat();
        return commandId;
      });
    },
    abandon(reason = "user-request") {
      return exclusive(async () => {
        const session = activeSession;
        if (session === null) throw new Error("Cannot abandon before a session is active");
        if (pendingAbandonCommandId !== null) return pendingAbandonCommandId;
        const now = dependencies.clock.nowEpochMilliseconds();
        if (now >= session.bindingExpiresAtEpochMilliseconds) {
          await hardTeardown("binding-expired");
          throw new Error("The session binding expired before abandon could be submitted");
        }
        const payload = { reason };
        const command = await buildSessionCommand({
          crypto: dependencies.crypto,
          namespace: session.sessionNamespace,
          kind: "abandon-session",
          payload,
          nowEpochMilliseconds: now,
          deadlineMilliseconds: ABANDON_SESSION_DEADLINE_MS,
        });
        await dependencies.commandTransport.submit({
          namespace: session.sessionNamespace,
          command,
        });
        pendingAbandonCommandId = command.commandId;
        clearHeartbeatTimer();
        publish({ state: "abandoning", session, commandId: command.commandId });
        dependencies.sync.wake();
        return command.commandId;
      });
    },
    observeOutboxEntry(rawEntry) {
      return exclusive(async () => {
        const session = activeSession;
        if (session === null) return;
        const entry: OutboxEntry = OutboxEntrySchema.parse(rawEntry);
        if (
          entry.namespaceKey !== session.sessionNamespace.namespaceKey ||
          entry.playerSessionId !== session.pointer.playerSessionId ||
          entry.command.kind !== "abandon-session"
        ) {
          return;
        }
        if (
          pendingAbandonCommandId !== null &&
          entry.command.commandId !== pendingAbandonCommandId
        ) {
          return;
        }
        pendingAbandonCommandId = entry.command.commandId;
        if (entry.status === "queued" || entry.status === "sending") {
          clearHeartbeatTimer();
          publish({ state: "abandoning", session, commandId: entry.command.commandId });
          return;
        }
        if (entry.status === "acknowledged") {
          await hardTeardown("abandoned");
          return;
        }
        if (
          entry.status === "rejected" ||
          entry.status === "dead-letter" ||
          entry.status === "quarantined"
        ) {
          let evidence = "Abandon command was quarantined";
          if (entry.status === "rejected") evidence = entry.receipt.message;
          if (entry.status === "dead-letter") {
            evidence = entry.lastError ?? "Abandon command exhausted its retry deadline";
          }
          pendingAbandonCommandId = null;
          publish({
            state: "recovery-required",
            session,
            commandId: entry.command.commandId,
            evidence,
          });
          scheduleHeartbeat();
        }
      });
    },
    stop() {
      return exclusive(async () => {
        await stopActiveWork();
        activeSession = null;
        activeClaimHash = null;
        pendingAbandonCommandId = null;
        publish({ state: "idle" });
      });
    },
    dispose() {
      return exclusive(async () => {
        if (disposed) return;
        disposed = true;
        await stopActiveWork();
        dependencies.channel?.removeEventListener("message", channelListener);
        dependencies.channel?.close();
        activeSession = null;
        activeClaimHash = null;
        pendingAbandonCommandId = null;
        publish({ state: "idle" });
      });
    },
    getSnapshot: () => snapshot,
  };
}
