import * as z from "zod";

import { AvatarSchema, ContentHashSchema, PromptSchema, StageSchema } from "./catalog";
import {
  DisplayNameSchema,
  GamePhaseNameSchema,
  GameSchema,
  GameStatusSchema,
  MAX_GAME_AUDIENCE,
  MatchOutcomeSchema,
  MatchReportSchema,
  ParticipantMediaConsentSchema,
  ParticipantSchema,
  PlayerSessionSchema,
  RationalScoreSchema,
  RevealSnapshotSchema,
  SessionBindingSchema,
  WorldSchema,
} from "./domain";
import {
  avatarPath,
  CommandIdSchema,
  EpochMillisSchema,
  FirebaseAuthUidSchema,
  GameIdSchema,
  gamePath,
  IdbSafeTimestampSchema,
  PlayerSessionIdSchema,
  PURGE_DELAY_MS,
  participantPath,
  playerSessionPath,
  promptPath,
  ResolvedTimestampSchema,
  RevisionSchema,
  SchemaVersionSchema,
  sessionBindingPath,
  stagePath,
  TabClaimIdHashSchema,
  VersionQuarantineSchema,
  VotingWindowIdSchema,
  votePath,
  WorldIdSchema,
  worldPath,
} from "./primitives";

function timestampMilliseconds(timestamp: z.infer<typeof ResolvedTimestampSchema>): number {
  return timestamp.epochMilliseconds;
}

function hasExactPurgeDelay(
  expiresAt: z.infer<typeof ResolvedTimestampSchema>,
  purgeAt: z.infer<typeof ResolvedTimestampSchema>,
): boolean {
  return timestampMilliseconds(purgeAt) - timestampMilliseconds(expiresAt) === PURGE_DELAY_MS;
}

export const PositionMilliSchema = z.int().min(0).max(1_000);
export type PositionMilli = z.infer<typeof PositionMilliSchema>;

export const VoteSchema = z
  .object({
    schemaVersion: SchemaVersionSchema,
    playerSessionId: PlayerSessionIdSchema,
    gameId: GameIdSchema,
    votingWindowId: VotingWindowIdSchema,
    expectedGameRevision: RevisionSchema,
    expectedPhase: z.literal("vote"),
    positionMilli: PositionMilliSchema,
    commandId: CommandIdSchema,
    submittedAt: ResolvedTimestampSchema,
    updatedAt: ResolvedTimestampSchema,
    expiresAt: ResolvedTimestampSchema.nullable(),
    purgeAt: ResolvedTimestampSchema,
  })
  .strict()
  .superRefine((vote, context) => {
    if (timestampMilliseconds(vote.updatedAt) < timestampMilliseconds(vote.submittedAt)) {
      context.addIssue({
        code: "custom",
        message: "updatedAt must not precede submittedAt",
        path: ["updatedAt"],
      });
    }
    if (vote.expiresAt !== null && !hasExactPurgeDelay(vote.expiresAt, vote.purgeAt)) {
      context.addIssue({
        code: "custom",
        message: "purgeAt must be exactly one hour after expiresAt",
        path: ["purgeAt"],
      });
    }
    if (
      vote.expiresAt === null &&
      timestampMilliseconds(vote.purgeAt) <= timestampMilliseconds(vote.updatedAt)
    ) {
      context.addIssue({
        code: "custom",
        message: "Active Vote cleanup must remain later than its latest update",
        path: ["purgeAt"],
      });
    }
  });
export type Vote = z.infer<typeof VoteSchema>;

export const VoteAggregateSchema = z
  .object({
    receivedBallotCount: z.int().min(0).max(MAX_GAME_AUDIENCE),
    sumPositionMilli: z
      .int()
      .min(0)
      .max(MAX_GAME_AUDIENCE * 1_000),
    leftScore: RationalScoreSchema.nullable(),
    rightScore: RationalScoreSchema.nullable(),
    outcome: MatchOutcomeSchema,
  })
  .strict()
  .superRefine((aggregate, context) => {
    const denominator = aggregate.receivedBallotCount * 1_000;
    const expectedOutcome =
      aggregate.receivedBallotCount === 0
        ? "no-contest"
        : 2 * aggregate.sumPositionMilli < denominator
          ? "left"
          : 2 * aggregate.sumPositionMilli > denominator
            ? "right"
            : "tie";
    const scoresAreExact =
      aggregate.receivedBallotCount === 0
        ? aggregate.sumPositionMilli === 0 &&
          aggregate.leftScore === null &&
          aggregate.rightScore === null
        : aggregate.leftScore?.numerator === denominator - aggregate.sumPositionMilli &&
          aggregate.leftScore.denominator === denominator &&
          aggregate.rightScore?.numerator === aggregate.sumPositionMilli &&
          aggregate.rightScore.denominator === denominator;
    if (
      aggregate.sumPositionMilli > denominator ||
      aggregate.outcome !== expectedOutcome ||
      !scoresAreExact
    ) {
      context.addIssue({
        code: "custom",
        message: "Vote aggregate must preserve exact integer rational math",
        path: ["outcome"],
      });
    }
  });
export type VoteAggregate = z.infer<typeof VoteAggregateSchema>;

export const CommandKindSchema = z.enum([
  "create-session",
  "heartbeat",
  "abandon-session",
  "create-game",
  "join-as-performer",
  "join-as-audience",
  "leave-game",
  "set-ready",
  "start-loading",
  "begin-reveal",
  "advance-timed-phase",
  "mark-disconnected",
  "resume-participant",
  "begin-vote",
  "submit-ballot",
  "close-vote-and-publish-report",
  "abort-game",
  "return-to-lobby",
]);
export type CommandKind = z.infer<typeof CommandKindSchema>;

export const CommandTargetTypeSchema = z.enum(["session", "game"]);
export type CommandTargetType = z.infer<typeof CommandTargetTypeSchema>;

const CommandBaseShape = {
  schemaVersion: SchemaVersionSchema,
  commandId: CommandIdSchema,
  actorSessionId: PlayerSessionIdSchema,
  worldId: WorldIdSchema,
  targetType: CommandTargetTypeSchema,
  targetId: z.string().min(1).max(128),
  gameId: GameIdSchema.nullable(),
  expectedGameRevision: RevisionSchema.nullable(),
  expectedGameStatus: GameStatusSchema.nullable(),
  expectedGamePhase: GamePhaseNameSchema.nullable(),
  payloadHash: ContentHashSchema,
  clientCreatedAt: ResolvedTimestampSchema,
  submittedAt: IdbSafeTimestampSchema,
  notAfter: ResolvedTimestampSchema,
  expiresAt: ResolvedTimestampSchema,
  purgeAt: ResolvedTimestampSchema,
} as const;

const EmptyPayloadSchema = z.object({}).strict();

export const CreateSessionCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("create-session"),
    targetType: z.literal("session"),
    gameId: z.null(),
    expectedGameRevision: z.null(),
    expectedGameStatus: z.null(),
    expectedGamePhase: z.null(),
    payload: z
      .object({
        displayName: DisplayNameSchema,
        tabClaimIdHash: TabClaimIdHashSchema,
      })
      .strict(),
  })
  .strict();

export const HeartbeatCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("heartbeat"),
    targetType: z.literal("session"),
    gameId: z.null(),
    expectedGameRevision: z.null(),
    expectedGameStatus: z.null(),
    expectedGamePhase: z.null(),
    payload: z.object({ leaseExpiresAt: ResolvedTimestampSchema }).strict(),
  })
  .strict();

export const AbandonSessionCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("abandon-session"),
    targetType: z.literal("session"),
    gameId: z.null(),
    expectedGameRevision: z.null(),
    expectedGameStatus: z.null(),
    expectedGamePhase: z.null(),
    payload: z.object({ reason: z.enum(["user-request", "session-rotation"]) }).strict(),
  })
  .strict();

export const CreateGameCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("create-game"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: z.null(),
    expectedGameStatus: z.null(),
    expectedGamePhase: z.null(),
    payload: z.object({ catalogVersion: z.int().min(1) }).strict(),
  })
  .strict();

export const JoinAsPerformerCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("join-as-performer"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    expectedGameStatus: z.literal("pending"),
    expectedGamePhase: z.null(),
    payload: EmptyPayloadSchema,
  })
  .strict();

export const JoinAsAudienceCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("join-as-audience"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    expectedGameStatus: z.literal("pending"),
    expectedGamePhase: z.null(),
    payload: z.object({ audienceOfferCommandId: CommandIdSchema }).strict(),
  })
  .strict();

export const LeaveGameCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("leave-game"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    payload: EmptyPayloadSchema,
  })
  .strict();

export const SetReadyCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("set-ready"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    expectedGameStatus: z.enum(["pending", "loading"]),
    expectedGamePhase: z.null(),
    payload: z
      .object({
        ready: z.boolean(),
        mediaConsent: ParticipantMediaConsentSchema,
      })
      .strict(),
  })
  .strict();

export const StartLoadingCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("start-loading"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    expectedGameStatus: z.literal("pending"),
    expectedGamePhase: z.null(),
    payload: z.object({ matchupSnapshot: RevealSnapshotSchema }).strict(),
  })
  .strict();

export const BeginRevealCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("begin-reveal"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    expectedGameStatus: z.literal("loading"),
    expectedGamePhase: z.null(),
    payload: EmptyPayloadSchema,
  })
  .strict();

export const AdvanceTimedPhaseCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("advance-timed-phase"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    expectedGameStatus: z.literal("in-game"),
    expectedGamePhase: z.enum(["reveal", "snap-left", "intermission", "snap-right"]),
    payload: z
      .object({
        nextPhase: z.enum(["snap-left", "intermission", "snap-right", "comeback"]),
      })
      .strict(),
  })
  .strict();

export const MarkDisconnectedCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("mark-disconnected"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    payload: z.object({ participantSessionId: PlayerSessionIdSchema }).strict(),
  })
  .strict();

export const ResumeParticipantCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("resume-participant"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    payload: z.object({ participantSessionId: PlayerSessionIdSchema }).strict(),
  })
  .strict();

export const BeginVoteCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("begin-vote"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    expectedGameStatus: z.literal("in-game"),
    expectedGamePhase: z.literal("comeback"),
    payload: z.object({ votingWindowId: VotingWindowIdSchema }).strict(),
  })
  .strict();

export const SubmitBallotCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("submit-ballot"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    expectedGameStatus: z.literal("in-game"),
    expectedGamePhase: z.literal("vote"),
    payload: z
      .object({
        votingWindowId: VotingWindowIdSchema,
        positionMilli: PositionMilliSchema,
      })
      .strict(),
  })
  .strict();

export const CloseVoteAndPublishReportCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("close-vote-and-publish-report"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    expectedGameStatus: z.literal("in-game"),
    expectedGamePhase: z.literal("vote"),
    payload: z
      .object({
        votingWindowId: VotingWindowIdSchema,
        eligibleAudienceCount: z.int().min(0).max(MAX_GAME_AUDIENCE),
        connectedAudienceCount: z.int().min(0).max(MAX_GAME_AUDIENCE),
      })
      .strict(),
  })
  .strict();

export const AbortGameCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("abort-game"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    payload: z
      .object({
        participantSessionId: PlayerSessionIdSchema,
        reason: z.enum(["disconnect-grace-expired", "loading-failed", "pending-expired"]),
        votingWindowId: VotingWindowIdSchema.nullable(),
      })
      .strict(),
  })
  .strict();

export const ReturnToLobbyCommandSchema = z
  .object({
    ...CommandBaseShape,
    kind: z.literal("return-to-lobby"),
    targetType: z.literal("game"),
    gameId: GameIdSchema,
    expectedGameRevision: RevisionSchema,
    expectedGameStatus: z.literal("in-game"),
    expectedGamePhase: z.literal("report"),
    payload: EmptyPayloadSchema,
  })
  .strict();

export const CommandSchema = z
  .discriminatedUnion("kind", [
    CreateSessionCommandSchema,
    HeartbeatCommandSchema,
    AbandonSessionCommandSchema,
    CreateGameCommandSchema,
    JoinAsPerformerCommandSchema,
    JoinAsAudienceCommandSchema,
    LeaveGameCommandSchema,
    SetReadyCommandSchema,
    StartLoadingCommandSchema,
    BeginRevealCommandSchema,
    AdvanceTimedPhaseCommandSchema,
    MarkDisconnectedCommandSchema,
    ResumeParticipantCommandSchema,
    BeginVoteCommandSchema,
    SubmitBallotCommandSchema,
    CloseVoteAndPublishReportCommandSchema,
    AbortGameCommandSchema,
    ReturnToLobbyCommandSchema,
  ])
  .superRefine((command, context) => {
    if (command.targetId !== (command.gameId ?? command.actorSessionId)) {
      context.addIssue({
        code: "custom",
        message: "targetId must match the canonical session or game ID",
        path: ["targetId"],
      });
    }
    if (
      timestampMilliseconds(command.notAfter) <= timestampMilliseconds(command.clientCreatedAt) ||
      timestampMilliseconds(command.expiresAt) !== timestampMilliseconds(command.notAfter) ||
      !hasExactPurgeDelay(command.expiresAt, command.purgeAt)
    ) {
      context.addIssue({
        code: "custom",
        message: "Command deadline, logical expiry, and purge window are invalid",
        path: ["notAfter"],
      });
    }
    const phaseExpectationIsValid =
      command.expectedGameStatus === "in-game"
        ? command.expectedGamePhase !== null
        : command.expectedGamePhase === null;
    if (!phaseExpectationIsValid) {
      context.addIssue({
        code: "custom",
        message: "Only in-game commands may carry an expected phase",
        path: ["expectedGamePhase"],
      });
    }
    if (
      command.kind === "heartbeat" &&
      timestampMilliseconds(command.payload.leaseExpiresAt) -
        timestampMilliseconds(command.clientCreatedAt) !==
        90_000
    ) {
      context.addIssue({
        code: "custom",
        message: "Heartbeat lease must be exactly 90 seconds after clientCreatedAt",
        path: ["payload", "leaseExpiresAt"],
      });
    }
    if (
      command.kind === "advance-timed-phase" &&
      (
        {
          reveal: "snap-left",
          "snap-left": "intermission",
          intermission: "snap-right",
          "snap-right": "comeback",
        } as const
      )[command.expectedGamePhase] !== command.payload.nextPhase
    ) {
      context.addIssue({
        code: "custom",
        message: "Timed phases must advance in exact order",
        path: ["payload", "nextPhase"],
      });
    }
    if (
      command.kind === "abort-game" &&
      (command.payload.reason !== "disconnect-grace-expired") !==
        (command.payload.votingWindowId === null)
    ) {
      context.addIssue({
        code: "custom",
        message: "Disconnect aborts require a no-contest window; terminal cleanup does not",
        path: ["payload", "votingWindowId"],
      });
    }
  });
export type Command = z.infer<typeof CommandSchema>;

export const RemoteCommandSchema = CommandSchema.refine(
  (command) => command.submittedAt.state === "resolved",
  {
    error: "Remote command submittedAt must be server-resolved",
    path: ["submittedAt"],
  },
);
export type RemoteCommand = z.infer<typeof RemoteCommandSchema>;

export const ReceiptRejectionCodeSchema = z.enum([
  "expired-command",
  "expired-session",
  "expired-game",
  "stale-revision",
  "wrong-status",
  "wrong-phase",
  "wrong-role",
  "roster-locked",
  "capacity-reached",
  "audience-consent-required",
  "vote-ineligible",
  "wrong-voting-window",
  "invalid-payload",
  "conflict",
]);
export type ReceiptRejectionCode = z.infer<typeof ReceiptRejectionCodeSchema>;

const ReceiptBaseShape = {
  schemaVersion: SchemaVersionSchema,
  commandId: CommandIdSchema,
  actorSessionId: PlayerSessionIdSchema,
  targetType: CommandTargetTypeSchema,
  targetId: z.string().min(1).max(128),
  commandKind: CommandKindSchema,
  payloadHash: ContentHashSchema,
  acceptedRevision: RevisionSchema.nullable(),
  expiresAt: ResolvedTimestampSchema,
  purgeAt: ResolvedTimestampSchema,
} as const;

export const AcceptedCommandReceiptSchema = z
  .object({
    ...ReceiptBaseShape,
    outcome: z.literal("accepted"),
    acceptedAt: ResolvedTimestampSchema,
  })
  .strict();
export type AcceptedCommandReceipt = z.infer<typeof AcceptedCommandReceiptSchema>;

export const RejectedCommandReceiptSchema = z
  .object({
    ...ReceiptBaseShape,
    outcome: z.literal("rejected"),
    code: ReceiptRejectionCodeSchema,
    message: z.string().min(1).max(280),
    observedGameRevision: RevisionSchema.nullable(),
    observedGameStatus: GameStatusSchema.nullable(),
    observedGamePhase: GamePhaseNameSchema.nullable(),
    rejectedAt: ResolvedTimestampSchema,
  })
  .strict();
export type RejectedCommandReceipt = z.infer<typeof RejectedCommandReceiptSchema>;

export const CommandReceiptSchema = z
  .discriminatedUnion("outcome", [AcceptedCommandReceiptSchema, RejectedCommandReceiptSchema])
  .superRefine((receipt, context) => {
    if (!hasExactPurgeDelay(receipt.expiresAt, receipt.purgeAt)) {
      context.addIssue({
        code: "custom",
        message: "Receipt purgeAt must be exactly one hour after expiresAt",
        path: ["purgeAt"],
      });
    }
    if (
      receipt.outcome === "rejected" &&
      (receipt.observedGameStatus === "in-game") !== (receipt.observedGamePhase !== null)
    ) {
      context.addIssue({
        code: "custom",
        message: "Observed phase exists only for an in-game rejection",
        path: ["observedGamePhase"],
      });
    }
  });
export type CommandReceipt = z.infer<typeof CommandReceiptSchema>;

export const ReplicaNamespaceKeySchema = z.string().min(1).max(512).brand<"ReplicaNamespaceKey">();
export type ReplicaNamespaceKey = z.infer<typeof ReplicaNamespaceKeySchema>;

type ReplicaNamespaceIdentity = {
  authUid: z.infer<typeof FirebaseAuthUidSchema>;
  worldId: z.infer<typeof WorldIdSchema>;
  playerSessionId: z.infer<typeof PlayerSessionIdSchema>;
  gameId: z.infer<typeof GameIdSchema> | null;
};

/** The only canonical durable namespace identity: Auth + World + session + game/lobby. */
export function buildReplicaNamespaceKey(identity: ReplicaNamespaceIdentity): ReplicaNamespaceKey {
  return ReplicaNamespaceKeySchema.parse(
    `${identity.authUid}:${identity.worldId}:${identity.playerSessionId}:${identity.gameId ?? "lobby"}`,
  );
}

const ReplicaNamespaceShape = {
  namespaceKey: ReplicaNamespaceKeySchema,
  authUid: FirebaseAuthUidSchema,
  worldId: WorldIdSchema,
  playerSessionId: PlayerSessionIdSchema,
  gameId: GameIdSchema.nullable(),
} as const;

type ReplicaNamespaceFields = ReplicaNamespaceIdentity & {
  namespaceKey: ReplicaNamespaceKey;
};

function refineReplicaNamespace(namespace: ReplicaNamespaceFields, context: z.RefinementCtx): void {
  if (namespace.namespaceKey !== buildReplicaNamespaceKey(namespace)) {
    context.addIssue({
      code: "custom",
      message: "namespaceKey must exactly match Auth, World, session, and game identity",
      path: ["namespaceKey"],
    });
  }
}

export const ReplicaNamespaceSchema = z
  .object(ReplicaNamespaceShape)
  .strict()
  .superRefine(refineReplicaNamespace);
export type ReplicaNamespace = z.infer<typeof ReplicaNamespaceSchema>;

export const ActiveSessionPointerSchema = z
  .object({
    schemaVersion: SchemaVersionSchema,
    ...ReplicaNamespaceShape,
    tabClaimIdHash: TabClaimIdHashSchema,
    claimedAt: ResolvedTimestampSchema,
    updatedAt: ResolvedTimestampSchema,
  })
  .strict()
  .superRefine((pointer, context) => {
    refineReplicaNamespace(pointer, context);
    if (pointer.updatedAt.epochMilliseconds < pointer.claimedAt.epochMilliseconds) {
      context.addIssue({
        code: "custom",
        message: "updatedAt must not precede claimedAt",
        path: ["updatedAt"],
      });
    }
  });
export type ActiveSessionPointer = z.infer<typeof ActiveSessionPointerSchema>;

const OutboxBaseShape = {
  schemaVersion: SchemaVersionSchema,
  ...ReplicaNamespaceShape,
  command: CommandSchema,
  orderingEpochMilliseconds: EpochMillisSchema,
  attemptCount: z.int().min(0),
  nextAttemptAt: IdbSafeTimestampSchema.nullable(),
  lastError: z.string().max(500).nullable(),
} as const;

export const OutboxEntrySchema = z
  .discriminatedUnion("status", [
    z
      .object({
        ...OutboxBaseShape,
        status: z.literal("queued"),
        receipt: z.null(),
      })
      .strict(),
    z
      .object({
        ...OutboxBaseShape,
        status: z.literal("sending"),
        receipt: z.null(),
      })
      .strict(),
    z
      .object({
        ...OutboxBaseShape,
        status: z.literal("acknowledged"),
        receipt: AcceptedCommandReceiptSchema,
      })
      .strict(),
    z
      .object({
        ...OutboxBaseShape,
        status: z.literal("rejected"),
        receipt: RejectedCommandReceiptSchema,
      })
      .strict(),
    z
      .object({
        ...OutboxBaseShape,
        status: z.literal("quarantined"),
        receipt: z.null(),
        quarantine: VersionQuarantineSchema,
      })
      .strict(),
    z
      .object({
        ...OutboxBaseShape,
        status: z.literal("dead-letter"),
        receipt: RejectedCommandReceiptSchema.nullable(),
        deadLetteredAt: ResolvedTimestampSchema,
        retainUntil: ResolvedTimestampSchema,
      })
      .strict(),
  ])
  .superRefine((entry, context) => {
    refineReplicaNamespace(entry, context);
    if (
      entry.worldId !== entry.command.worldId ||
      entry.playerSessionId !== entry.command.actorSessionId ||
      entry.gameId !== entry.command.gameId
    ) {
      context.addIssue({
        code: "custom",
        message: "Outbox namespace must match its command",
        path: ["namespaceKey"],
      });
    }
    if (
      entry.receipt !== null &&
      (entry.receipt.commandId !== entry.command.commandId ||
        entry.receipt.actorSessionId !== entry.command.actorSessionId ||
        entry.receipt.targetType !== entry.command.targetType ||
        entry.receipt.targetId !== entry.command.targetId ||
        entry.receipt.commandKind !== entry.command.kind ||
        entry.receipt.payloadHash !== entry.command.payloadHash)
    ) {
      context.addIssue({
        code: "custom",
        message: "Receipt must match the exact immutable command",
        path: ["receipt"],
      });
    }
  });
export type OutboxEntry = z.infer<typeof OutboxEntrySchema>;

const ReplicaBaseShape = {
  schemaVersion: SchemaVersionSchema,
  ...ReplicaNamespaceShape,
  recordKey: z.string().min(1).max(768).brand<"ReplicaRecordKey">(),
  entityId: z.string().min(1),
  committedAt: ResolvedTimestampSchema,
  expiresAt: ResolvedTimestampSchema.nullable(),
} as const;

export const CommittedReplicaRecordSchema = z
  .discriminatedUnion("entityType", [
    z
      .object({
        ...ReplicaBaseShape,
        entityType: z.literal("world"),
        committedRevision: z.null(),
        value: WorldSchema,
      })
      .strict(),
    z
      .object({
        ...ReplicaBaseShape,
        entityType: z.literal("session-binding"),
        committedRevision: z.null(),
        value: SessionBindingSchema,
      })
      .strict(),
    z
      .object({
        ...ReplicaBaseShape,
        entityType: z.literal("player-session"),
        committedRevision: RevisionSchema,
        value: PlayerSessionSchema,
      })
      .strict(),
    z
      .object({
        ...ReplicaBaseShape,
        entityType: z.literal("game"),
        committedRevision: RevisionSchema,
        value: GameSchema,
      })
      .strict(),
    z
      .object({
        ...ReplicaBaseShape,
        entityType: z.literal("participant"),
        committedRevision: RevisionSchema,
        value: ParticipantSchema,
      })
      .strict(),
    z
      .object({
        ...ReplicaBaseShape,
        entityType: z.literal("vote"),
        committedRevision: RevisionSchema,
        value: VoteSchema,
      })
      .strict(),
    z
      .object({
        ...ReplicaBaseShape,
        entityType: z.literal("avatar"),
        committedRevision: z.null(),
        value: AvatarSchema,
      })
      .strict(),
    z
      .object({
        ...ReplicaBaseShape,
        entityType: z.literal("stage"),
        committedRevision: z.null(),
        value: StageSchema,
      })
      .strict(),
    z
      .object({
        ...ReplicaBaseShape,
        entityType: z.literal("prompt"),
        committedRevision: z.null(),
        value: PromptSchema,
      })
      .strict(),
  ])
  .superRefine((record, context) => {
    refineReplicaNamespace(record, context);
    let expectedEntityId: string;
    let expectedRecordKey: string;
    switch (record.entityType) {
      case "world":
        expectedEntityId = record.value.id;
        expectedRecordKey = worldPath(record.worldId);
        if (record.value.id !== record.worldId) {
          context.addIssue({
            code: "custom",
            message: "World replica identity must match its namespace",
            path: ["value", "id"],
          });
        }
        break;
      case "session-binding":
        expectedEntityId = record.value.playerSessionId;
        expectedRecordKey = sessionBindingPath(record.worldId, record.playerSessionId);
        if (
          record.value.playerSessionId !== record.playerSessionId ||
          record.value.authUid !== record.authUid
        ) {
          context.addIssue({
            code: "custom",
            message: "Session binding replica must match its namespace owner",
            path: ["value"],
          });
        }
        break;
      case "player-session":
        expectedEntityId = record.value.id;
        expectedRecordKey = playerSessionPath(record.worldId, record.playerSessionId);
        if (record.value.id !== record.playerSessionId) {
          context.addIssue({
            code: "custom",
            message: "Player replica must match its namespace session",
            path: ["value", "id"],
          });
        }
        break;
      case "game":
        expectedEntityId = record.value.id;
        expectedRecordKey = gamePath(record.worldId, record.value.id);
        if (
          record.value.worldId !== record.worldId ||
          (record.gameId !== null && record.value.id !== record.gameId)
        ) {
          context.addIssue({
            code: "custom",
            message: "Game replica must match its World and active Game namespace",
            path: ["value", "id"],
          });
        }
        break;
      case "participant":
        expectedEntityId = record.value.playerSessionId;
        expectedRecordKey =
          record.gameId === null
            ? ""
            : participantPath(record.worldId, record.gameId, record.value.playerSessionId);
        if (record.gameId === null) {
          context.addIssue({
            code: "custom",
            message: "Participant replicas require a Game namespace",
            path: ["gameId"],
          });
        }
        break;
      case "vote":
        expectedEntityId = record.value.playerSessionId;
        expectedRecordKey = votePath(
          record.worldId,
          record.value.gameId,
          record.value.playerSessionId,
        );
        if (record.gameId !== record.value.gameId) {
          context.addIssue({
            code: "custom",
            message: "Vote replica must match its Game namespace",
            path: ["value", "gameId"],
          });
        }
        break;
      case "avatar":
        expectedEntityId = record.value.id;
        expectedRecordKey = avatarPath(record.worldId, record.value.id);
        break;
      case "stage":
        expectedEntityId = record.value.id;
        expectedRecordKey = stagePath(record.worldId, record.value.id);
        break;
      case "prompt":
        expectedEntityId = record.value.id;
        expectedRecordKey = promptPath(record.worldId, record.value.id);
        break;
      default: {
        const unsupported: never = record;
        throw new Error(`Unsupported replica entity: ${String(unsupported)}`);
      }
    }
    if (record.entityId !== expectedEntityId) {
      context.addIssue({
        code: "custom",
        message: "entityId must exactly match the parsed replica value",
        path: ["entityId"],
      });
    }
    if (record.recordKey !== expectedRecordKey) {
      context.addIssue({
        code: "custom",
        message: "recordKey must be the canonical Firestore document path",
        path: ["recordKey"],
      });
    }
  });
export type CommittedReplicaRecord = z.infer<typeof CommittedReplicaRecordSchema>;

export const ProjectionCheckpointSchema = z
  .object({
    schemaVersion: SchemaVersionSchema,
    ...ReplicaNamespaceShape,
    committedRevision: RevisionSchema,
    pendingCommandIds: z.array(CommandIdSchema).max(64),
    projectionHash: ContentHashSchema,
    updatedAt: ResolvedTimestampSchema,
  })
  .strict()
  .superRefine(refineReplicaNamespace);
export type ProjectionCheckpoint = z.infer<typeof ProjectionCheckpointSchema>;

export const SyncCheckpointSchema = z
  .object({
    schemaVersion: SchemaVersionSchema,
    ...ReplicaNamespaceShape,
    listenerGeneration: z.int().min(0),
    lastServerRevision: RevisionSchema.nullable(),
    lastReceiptId: CommandIdSchema.nullable(),
    lastSuccessfulSyncAt: ResolvedTimestampSchema.nullable(),
    retryCount: z.int().min(0),
    nextRetryAt: ResolvedTimestampSchema.nullable(),
  })
  .strict()
  .superRefine(refineReplicaNamespace);
export type SyncCheckpoint = z.infer<typeof SyncCheckpointSchema>;

export const RecoveryRecordSchema = z
  .object({
    schemaVersion: SchemaVersionSchema,
    ...ReplicaNamespaceShape,
    category: z.enum([
      "invalid-remote",
      "invalid-local",
      "rejected",
      "expired",
      "abandoned-intent",
    ]),
    evidence: z.string().min(1).max(1_000),
    userAction: z.enum(["retry", "return-lobby", "rotate-session", "dismiss"]),
    createdAt: ResolvedTimestampSchema,
    retainUntil: ResolvedTimestampSchema,
  })
  .strict()
  .superRefine(refineReplicaNamespace);
export type RecoveryRecord = z.infer<typeof RecoveryRecordSchema>;

export const TombstoneRecordSchema = z
  .object({
    schemaVersion: SchemaVersionSchema,
    ...ReplicaNamespaceShape,
    recordKey: z.string().min(1).max(768).brand<"ReplicaRecordKey">(),
    entityType: z.enum(["session-binding", "player-session", "game", "participant", "vote"]),
    entityId: z.string().min(1),
    revision: RevisionSchema,
    deletedAt: ResolvedTimestampSchema,
    retainUntil: ResolvedTimestampSchema,
  })
  .strict()
  .superRefine((record, context) => {
    refineReplicaNamespace(record, context);
    let expectedRecordKey: string | null = null;
    switch (record.entityType) {
      case "session-binding":
        expectedRecordKey = sessionBindingPath(record.worldId, record.playerSessionId);
        if (
          !PlayerSessionIdSchema.safeParse(record.entityId).success ||
          record.entityId !== record.playerSessionId
        ) {
          expectedRecordKey = null;
        }
        break;
      case "player-session":
        expectedRecordKey = playerSessionPath(record.worldId, record.playerSessionId);
        if (
          !PlayerSessionIdSchema.safeParse(record.entityId).success ||
          record.entityId !== record.playerSessionId
        ) {
          expectedRecordKey = null;
        }
        break;
      case "game":
        expectedRecordKey = `worlds/${record.worldId}/games/${record.entityId}`;
        if (
          !GameIdSchema.safeParse(record.entityId).success ||
          (record.gameId !== null && record.entityId !== record.gameId)
        ) {
          expectedRecordKey = null;
        }
        break;
      case "participant":
        if (record.gameId !== null && PlayerSessionIdSchema.safeParse(record.entityId).success) {
          expectedRecordKey = `worlds/${record.worldId}/games/${record.gameId}/participants/${record.entityId}`;
        }
        break;
      case "vote":
        if (record.gameId !== null && PlayerSessionIdSchema.safeParse(record.entityId).success) {
          expectedRecordKey = `worlds/${record.worldId}/games/${record.gameId}/votes/${record.entityId}`;
        }
        break;
      default: {
        expectedRecordKey = null;
        break;
      }
    }
    if (expectedRecordKey === null || record.recordKey !== expectedRecordKey) {
      context.addIssue({
        code: "custom",
        message: "Tombstone identity must match its namespace and canonical Firestore path",
        path: ["recordKey"],
      });
    }
  });
export type TombstoneRecord = z.infer<typeof TombstoneRecordSchema>;

export const QuarantineRecordSchema = z
  .object({
    schemaVersion: SchemaVersionSchema,
    ...ReplicaNamespaceShape,
    recordKey: z.string().min(1).max(768).brand<"ReplicaRecordKey">(),
    entityType: z.string().min(1).max(64),
    entityId: z.string().min(1),
    quarantine: VersionQuarantineSchema,
    quarantinedAt: ResolvedTimestampSchema,
    retainUntil: ResolvedTimestampSchema,
  })
  .strict()
  .superRefine(refineReplicaNamespace);
export type QuarantineRecord = z.infer<typeof QuarantineRecordSchema>;

export const RemoteSnapshotEventSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("upsert"),
      record: CommittedReplicaRecordSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("delete"),
      tombstone: TombstoneRecordSchema,
    })
    .strict(),
]);
export type RemoteSnapshotEvent = z.infer<typeof RemoteSnapshotEventSchema>;

export const SyncLifecycleSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("booting") }).strict(),
  z.object({ state: z.literal("local-ready") }).strict(),
  z.object({ state: z.literal("authenticating") }).strict(),
  z.object({ state: z.literal("reconciling") }).strict(),
  z.object({ state: z.literal("synced") }).strict(),
  z.object({ state: z.literal("offline"), since: ResolvedTimestampSchema }).strict(),
  z.object({ state: z.literal("sending"), commandId: CommandIdSchema }).strict(),
  z
    .object({
      state: z.literal("conflict"),
      commandId: CommandIdSchema,
      observedRevision: RevisionSchema,
    })
    .strict(),
  z.object({ state: z.literal("rejected"), receipt: RejectedCommandReceiptSchema }).strict(),
  z.object({ state: z.literal("quarantined"), record: VersionQuarantineSchema }).strict(),
  z
    .object({
      state: z.literal("dead-letter"),
      commandId: CommandIdSchema,
      reason: z.string().min(1),
    })
    .strict(),
]);
export type SyncLifecycle = z.infer<typeof SyncLifecycleSchema>;

export type { MatchReport } from "./domain";
export { MatchReportSchema };
