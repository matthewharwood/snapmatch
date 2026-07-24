import * as z from "zod";

import { AvatarSnapshotSchema, PromptSnapshotSchema, StageSnapshotSchema } from "./catalog";
import {
  CatalogVersionSchema,
  CommandIdSchema,
  CURRENT_SCHEMA_VERSION,
  FirebaseAuthUidSchema,
  GameIdSchema,
  PlayerSessionIdSchema,
  PURGE_DELAY_MS,
  ResolvedTimestampSchema,
  RevisionSchema,
  SchemaVersionSchema,
  TabClaimIdHashSchema,
  VotingWindowIdSchema,
  WorldIdSchema,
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

export const MAX_GAME_PARTICIPANTS = 8;
export const MAX_GAME_AUDIENCE = MAX_GAME_PARTICIPANTS - 2;
export const MAX_MATCHMAKING_GAMES = 8;
export const MAX_MATCHMAKING_SEATS = MAX_MATCHMAKING_GAMES * MAX_GAME_PARTICIPANTS;
export const PENDING_GAME_DURATION_MS = 60_000;

export const WorldStatusSchema = z.enum(["open", "paused", "draining"]);
export type WorldStatus = z.infer<typeof WorldStatusSchema>;

export const WorldSchema = z
  .object({
    id: WorldIdSchema,
    schemaVersion: SchemaVersionSchema,
    status: WorldStatusSchema,
    publishedCatalogVersion: CatalogVersionSchema,
    policyVersion: z.int().min(1),
    createdAt: ResolvedTimestampSchema,
    updatedAt: ResolvedTimestampSchema,
  })
  .strict()
  .refine(
    (world) => timestampMilliseconds(world.updatedAt) >= timestampMilliseconds(world.createdAt),
    { error: "updatedAt must not precede createdAt", path: ["updatedAt"] },
  );
export type World = z.infer<typeof WorldSchema>;

export const SessionBindingSchema = z
  .object({
    schemaVersion: SchemaVersionSchema,
    playerSessionId: PlayerSessionIdSchema,
    authUid: FirebaseAuthUidSchema,
    tabClaimIdHash: TabClaimIdHashSchema,
    createdAt: ResolvedTimestampSchema,
    expiresAt: ResolvedTimestampSchema,
    purgeAt: ResolvedTimestampSchema,
  })
  .strict()
  .superRefine((binding, context) => {
    if (timestampMilliseconds(binding.expiresAt) < timestampMilliseconds(binding.createdAt)) {
      context.addIssue({
        code: "custom",
        message: "expiresAt must not precede createdAt",
        path: ["expiresAt"],
      });
    }
    if (!hasExactPurgeDelay(binding.expiresAt, binding.purgeAt)) {
      context.addIssue({
        code: "custom",
        message: "purgeAt must be exactly one hour after expiresAt",
        path: ["purgeAt"],
      });
    }
  });
export type SessionBinding = z.infer<typeof SessionBindingSchema>;

const DISALLOWED_DISPLAY_NAME_CHARACTERS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>]/u;
const GRAPHEME_SEGMENTER = new Intl.Segmenter("und", {
  granularity: "grapheme",
});

export const DisplayNameSchema = z
  .string()
  .transform((value) => value.normalize("NFC").trim())
  .pipe(
    z.string().refine(
      (value) => {
        const graphemeCount = Array.from(GRAPHEME_SEGMENTER.segment(value)).length;
        return (
          graphemeCount >= 2 &&
          graphemeCount <= 24 &&
          !DISALLOWED_DISPLAY_NAME_CHARACTERS.test(value)
        );
      },
      {
        error: "Display name must contain 2–24 graphemes and no controls or markup delimiters",
      },
    ),
  );
export type DisplayName = z.infer<typeof DisplayNameSchema>;

export const GameRoleSchema = z.enum(["performer-left", "performer-right", "audience"]);
export type GameRole = z.infer<typeof GameRoleSchema>;

export const MediaReadinessSchema = z.enum([
  "permission-needed",
  "connecting",
  "live",
  "muted",
  "denied",
  "failed",
]);
export type MediaReadiness = z.infer<typeof MediaReadinessSchema>;

const ActivePlayerSessionBaseShape = {
  id: PlayerSessionIdSchema,
  schemaVersion: SchemaVersionSchema,
  displayName: DisplayNameSchema,
  createdAt: ResolvedTimestampSchema,
  updatedAt: ResolvedTimestampSchema,
  lastSeenAt: ResolvedTimestampSchema,
  leaseExpiresAt: ResolvedTimestampSchema,
  expiresAt: z.null(),
  purgeAt: ResolvedTimestampSchema,
  revision: RevisionSchema,
  mediaReadiness: MediaReadinessSchema,
} as const;

export const LobbyPlayerSessionSchema = z
  .object({
    ...ActivePlayerSessionBaseShape,
    state: z.literal("lobby"),
    currentGameId: z.null(),
    gameRole: z.null(),
  })
  .strict();
export type LobbyPlayerSession = z.infer<typeof LobbyPlayerSessionSchema>;

export const JoiningPlayerSessionSchema = z
  .object({
    ...ActivePlayerSessionBaseShape,
    state: z.literal("joining"),
    currentGameId: GameIdSchema,
    gameRole: z.null(),
  })
  .strict();
export type JoiningPlayerSession = z.infer<typeof JoiningPlayerSessionSchema>;

export const InGamePlayerSessionSchema = z
  .object({
    ...ActivePlayerSessionBaseShape,
    state: z.literal("game"),
    currentGameId: GameIdSchema,
    gameRole: GameRoleSchema,
  })
  .strict();
export type InGamePlayerSession = z.infer<typeof InGamePlayerSessionSchema>;

export const ReturningPlayerSessionSchema = z
  .object({
    ...ActivePlayerSessionBaseShape,
    state: z.literal("returning"),
    currentGameId: GameIdSchema,
    gameRole: GameRoleSchema,
  })
  .strict();
export type ReturningPlayerSession = z.infer<typeof ReturningPlayerSessionSchema>;

const TerminalPlayerSessionBaseShape = {
  id: PlayerSessionIdSchema,
  schemaVersion: SchemaVersionSchema,
  displayName: DisplayNameSchema,
  createdAt: ResolvedTimestampSchema,
  updatedAt: ResolvedTimestampSchema,
  lastSeenAt: ResolvedTimestampSchema,
  leaseExpiresAt: ResolvedTimestampSchema,
  expiresAt: ResolvedTimestampSchema,
  purgeAt: ResolvedTimestampSchema,
  revision: RevisionSchema,
  mediaReadiness: MediaReadinessSchema,
  currentGameId: z.null(),
  gameRole: z.null(),
} as const;

export const ExpiredPlayerSessionSchema = z
  .object({
    ...TerminalPlayerSessionBaseShape,
    state: z.literal("expired"),
    expiredAt: ResolvedTimestampSchema,
    reason: z.enum(["lease-expired", "binding-lost", "game-ended"]),
  })
  .strict();
export type ExpiredPlayerSession = z.infer<typeof ExpiredPlayerSessionSchema>;

export const AbandonedPlayerSessionSchema = z
  .object({
    ...TerminalPlayerSessionBaseShape,
    state: z.literal("abandoned"),
    abandonedAt: ResolvedTimestampSchema,
    reason: z.enum(["user-request", "session-rotation"]),
  })
  .strict();
export type AbandonedPlayerSession = z.infer<typeof AbandonedPlayerSessionSchema>;

export const PlayerSessionSchema = z
  .discriminatedUnion("state", [
    LobbyPlayerSessionSchema,
    JoiningPlayerSessionSchema,
    InGamePlayerSessionSchema,
    ReturningPlayerSessionSchema,
    ExpiredPlayerSessionSchema,
    AbandonedPlayerSessionSchema,
  ])
  .superRefine((session, context) => {
    const createdAt = timestampMilliseconds(session.createdAt);
    const updatedAt = timestampMilliseconds(session.updatedAt);
    const lastSeenAt = timestampMilliseconds(session.lastSeenAt);
    const leaseExpiresAt = timestampMilliseconds(session.leaseExpiresAt);
    if (updatedAt < createdAt || lastSeenAt < createdAt || lastSeenAt > updatedAt) {
      context.addIssue({
        code: "custom",
        message: "Session timestamps must be monotonically ordered",
        path: ["updatedAt"],
      });
    }
    if (leaseExpiresAt - lastSeenAt !== 90_000) {
      context.addIssue({
        code: "custom",
        message: "The presence lease must be exactly 90 seconds",
        path: ["leaseExpiresAt"],
      });
    }
    if (session.state === "expired" || session.state === "abandoned") {
      const terminalAt = session.state === "expired" ? session.expiredAt : session.abandonedAt;
      if (timestampMilliseconds(session.expiresAt) !== timestampMilliseconds(terminalAt)) {
        context.addIssue({
          code: "custom",
          message: "Terminal sessions expire at the terminal operation",
          path: ["expiresAt"],
        });
      }
      if (!hasExactPurgeDelay(session.expiresAt, session.purgeAt)) {
        context.addIssue({
          code: "custom",
          message: "purgeAt must be exactly one hour after expiresAt",
          path: ["purgeAt"],
        });
      }
    } else if (timestampMilliseconds(session.purgeAt) <= leaseExpiresAt) {
      context.addIssue({
        code: "custom",
        message: "Active session cleanup must remain later than its presence lease",
        path: ["purgeAt"],
      });
    }
  });
export type PlayerSession = z.infer<typeof PlayerSessionSchema>;

export const MediaConsentSchema = z.enum(["unknown", "granted", "denied"]);
export type MediaConsent = z.infer<typeof MediaConsentSchema>;

export const ParticipantMediaConsentSchema = z
  .object({
    camera: MediaConsentSchema,
    microphone: MediaConsentSchema,
    audienceReactionOptIn: z.boolean(),
  })
  .strict();
export type ParticipantMediaConsent = z.infer<typeof ParticipantMediaConsentSchema>;

const ParticipantBaseShape = {
  schemaVersion: SchemaVersionSchema,
  playerSessionId: PlayerSessionIdSchema,
  displayNameSnapshot: DisplayNameSchema,
  joinedAt: ResolvedTimestampSchema,
  readyAt: ResolvedTimestampSchema.nullable(),
  rosterRevision: RevisionSchema,
  mediaConsent: ParticipantMediaConsentSchema,
  mediaReadiness: MediaReadinessSchema,
  disconnectedAt: ResolvedTimestampSchema.nullable(),
  disconnectGraceEndsAt: ResolvedTimestampSchema.nullable(),
  expiresAt: ResolvedTimestampSchema.nullable(),
  purgeAt: ResolvedTimestampSchema,
} as const;

export const PerformerParticipantSchema = z
  .object({
    ...ParticipantBaseShape,
    role: z.literal("performer"),
    performerSide: z.enum(["left", "right"]),
    voteEligible: z.literal(false),
    votingWindowId: z.null(),
  })
  .strict();
export type PerformerParticipant = z.infer<typeof PerformerParticipantSchema>;

export const AudienceParticipantSchema = z
  .object({
    ...ParticipantBaseShape,
    role: z.literal("audience"),
    performerSide: z.null(),
    voteEligible: z.boolean(),
    votingWindowId: VotingWindowIdSchema.nullable(),
  })
  .strict();
export type AudienceParticipant = z.infer<typeof AudienceParticipantSchema>;

export const ParticipantSchema = z
  .discriminatedUnion("role", [PerformerParticipantSchema, AudienceParticipantSchema])
  .superRefine((participant, context) => {
    if ((participant.disconnectedAt === null) !== (participant.disconnectGraceEndsAt === null)) {
      context.addIssue({
        code: "custom",
        message: "Disconnect marker and grace deadline resolve together",
        path: ["disconnectGraceEndsAt"],
      });
    }
    if (
      participant.disconnectedAt !== null &&
      participant.disconnectGraceEndsAt !== null &&
      timestampMilliseconds(participant.disconnectGraceEndsAt) -
        timestampMilliseconds(participant.disconnectedAt) !==
        15_000
    ) {
      context.addIssue({
        code: "custom",
        message: "Disconnect grace must be exactly 15 seconds",
        path: ["disconnectGraceEndsAt"],
      });
    }
    if (
      participant.expiresAt !== null &&
      !hasExactPurgeDelay(participant.expiresAt, participant.purgeAt)
    ) {
      context.addIssue({
        code: "custom",
        message: "purgeAt must be exactly one hour after expiresAt",
        path: ["purgeAt"],
      });
    }
    const latestActiveTimestamp = Math.max(
      timestampMilliseconds(participant.joinedAt),
      participant.readyAt === null ? 0 : timestampMilliseconds(participant.readyAt),
      participant.disconnectedAt === null ? 0 : timestampMilliseconds(participant.disconnectedAt),
      participant.disconnectGraceEndsAt === null
        ? 0
        : timestampMilliseconds(participant.disconnectGraceEndsAt),
    );
    if (
      participant.expiresAt === null &&
      timestampMilliseconds(participant.purgeAt) <= latestActiveTimestamp
    ) {
      context.addIssue({
        code: "custom",
        message: "Active participant cleanup must remain later than its latest lifecycle event",
        path: ["purgeAt"],
      });
    }
    if (
      participant.role === "audience" &&
      participant.voteEligible !== (participant.votingWindowId !== null)
    ) {
      context.addIssue({
        code: "custom",
        message: "Frozen vote eligibility requires its voting window",
        path: ["votingWindowId"],
      });
    }
  });
export type Participant = z.infer<typeof ParticipantSchema>;

export const GameStatusSchema = z.enum(["pending", "loading", "in-game"]);
export type GameStatus = z.infer<typeof GameStatusSchema>;

export const GamePhaseNameSchema = z.enum([
  "reveal",
  "snap-left",
  "intermission",
  "snap-right",
  "comeback",
  "vote",
  "report",
]);
export type GamePhaseName = z.infer<typeof GamePhaseNameSchema>;

export const CurrentTurnSchema = z.enum(["none", "left", "right", "both"]);
export type CurrentTurn = z.infer<typeof CurrentTurnSchema>;

export const MediaPolicyKeySchema = z.enum(["loading", ...GamePhaseNameSchema.options]);
export type MediaPolicyKey = z.infer<typeof MediaPolicyKeySchema>;

export const MediaChannelPolicySchema = z.enum(["off", "receive", "publish"]);
export type MediaChannelPolicy = z.infer<typeof MediaChannelPolicySchema>;

export const RoleMediaPolicySchema = z
  .object({
    camera: MediaChannelPolicySchema,
    microphone: MediaChannelPolicySchema,
  })
  .strict();
export type RoleMediaPolicy = z.infer<typeof RoleMediaPolicySchema>;

export const MediaPolicySchema = z
  .object({
    key: MediaPolicyKeySchema,
    revision: z.int().min(1),
    leftPerformer: RoleMediaPolicySchema,
    rightPerformer: RoleMediaPolicySchema,
    audience: RoleMediaPolicySchema,
  })
  .strict();
export type MediaPolicy = z.infer<typeof MediaPolicySchema>;

function mediaPolicy(
  key: MediaPolicyKey,
  leftPerformer: z.infer<typeof RoleMediaPolicySchema>,
  rightPerformer: z.infer<typeof RoleMediaPolicySchema>,
  audience: z.infer<typeof RoleMediaPolicySchema>,
): MediaPolicy {
  return MediaPolicySchema.parse({
    key,
    revision: 1,
    leftPerformer,
    rightPerformer,
    audience,
  });
}

const CAMERA_ONLY = { camera: "publish", microphone: "off" } as const;
const CAMERA_AND_MIC = { camera: "publish", microphone: "publish" } as const;
const RECEIVE_ONLY = { camera: "receive", microphone: "receive" } as const;
const MEDIA_OFF = { camera: "off", microphone: "off" } as const;

export const LOADING_MEDIA_POLICY = mediaPolicy("loading", MEDIA_OFF, MEDIA_OFF, MEDIA_OFF);

export const MEDIA_POLICY_BY_PHASE = {
  reveal: mediaPolicy("reveal", CAMERA_ONLY, CAMERA_ONLY, RECEIVE_ONLY),
  "snap-left": mediaPolicy("snap-left", CAMERA_AND_MIC, CAMERA_ONLY, RECEIVE_ONLY),
  intermission: mediaPolicy("intermission", CAMERA_ONLY, CAMERA_ONLY, RECEIVE_ONLY),
  "snap-right": mediaPolicy("snap-right", CAMERA_ONLY, CAMERA_AND_MIC, RECEIVE_ONLY),
  comeback: mediaPolicy("comeback", CAMERA_AND_MIC, CAMERA_AND_MIC, RECEIVE_ONLY),
  vote: mediaPolicy("vote", CAMERA_ONLY, CAMERA_ONLY, CAMERA_AND_MIC),
  report: mediaPolicy("report", MEDIA_OFF, MEDIA_OFF, MEDIA_OFF),
} as const satisfies Record<GamePhaseName, MediaPolicy>;

export const PlayerMatchupSnapshotSchema = z
  .object({
    playerSessionId: PlayerSessionIdSchema,
    displayName: DisplayNameSchema,
  })
  .strict();
export type PlayerMatchupSnapshot = z.infer<typeof PlayerMatchupSnapshotSchema>;

export const RevealSnapshotSchema = z
  .object({
    catalogVersion: CatalogVersionSchema,
    leftPlayer: PlayerMatchupSnapshotSchema,
    rightPlayer: PlayerMatchupSnapshotSchema,
    leftAvatar: AvatarSnapshotSchema,
    rightAvatar: AvatarSnapshotSchema,
    stage: StageSnapshotSchema,
    prompt: PromptSnapshotSchema,
  })
  .strict()
  .superRefine((snapshot, context) => {
    if (snapshot.leftPlayer.playerSessionId === snapshot.rightPlayer.playerSessionId) {
      context.addIssue({
        code: "custom",
        message: "Reveal performers must be distinct sessions",
        path: ["rightPlayer", "playerSessionId"],
      });
    }
    if (snapshot.leftAvatar.id === snapshot.rightAvatar.id) {
      context.addIssue({
        code: "custom",
        message: "Reveal performers must have distinct avatars",
        path: ["rightAvatar", "id"],
      });
    }
  });
export type RevealSnapshot = z.infer<typeof RevealSnapshotSchema>;

export const RationalScoreSchema = z
  .object({
    numerator: z.int().min(0),
    denominator: z.int().min(1),
  })
  .strict()
  .refine((score) => score.numerator <= score.denominator, {
    error: "Score numerator cannot exceed its denominator",
    path: ["numerator"],
  });
export type RationalScore = z.infer<typeof RationalScoreSchema>;

export const ReportPerformerSnapshotSchema = z
  .object({
    player: PlayerMatchupSnapshotSchema,
    avatar: AvatarSnapshotSchema,
  })
  .strict();
export type ReportPerformerSnapshot = z.infer<typeof ReportPerformerSnapshotSchema>;

export const MatchOutcomeSchema = z.enum(["left", "right", "tie", "no-contest"]);
export type MatchOutcome = z.infer<typeof MatchOutcomeSchema>;

export const MatchReportSchema = z
  .object({
    schemaVersion: SchemaVersionSchema,
    gameId: GameIdSchema,
    closedGameRevision: RevisionSchema,
    reportRevision: RevisionSchema,
    votingWindowId: VotingWindowIdSchema,
    leftPerformer: ReportPerformerSnapshotSchema,
    rightPerformer: ReportPerformerSnapshotSchema,
    eligibleAudienceCount: z.int().min(0).max(MAX_GAME_AUDIENCE),
    connectedAudienceCount: z.int().min(0).max(MAX_GAME_AUDIENCE),
    receivedBallotCount: z.int().min(0).max(MAX_GAME_AUDIENCE),
    sumPositionMilli: z
      .int()
      .min(0)
      .max(MAX_GAME_AUDIENCE * 1_000),
    leftScore: RationalScoreSchema.nullable(),
    rightScore: RationalScoreSchema.nullable(),
    outcome: MatchOutcomeSchema,
    winnerSessionId: PlayerSessionIdSchema.nullable(),
    calculatedAt: ResolvedTimestampSchema,
    publishedAt: ResolvedTimestampSchema,
    coordinatorSessionId: PlayerSessionIdSchema,
    commandId: CommandIdSchema,
    reportEndsAt: ResolvedTimestampSchema,
    returnToLobbyAt: ResolvedTimestampSchema,
    expiresAt: ResolvedTimestampSchema,
  })
  .strict()
  .superRefine((report, context) => {
    const count = report.receivedBallotCount;
    const denominator = count * 1_000;
    const sum = report.sumPositionMilli;
    const expectedOutcome =
      count === 0
        ? "no-contest"
        : 2 * sum < denominator
          ? "left"
          : 2 * sum > denominator
            ? "right"
            : "tie";
    const expectedWinner =
      expectedOutcome === "left"
        ? report.leftPerformer.player.playerSessionId
        : expectedOutcome === "right"
          ? report.rightPerformer.player.playerSessionId
          : null;
    if (
      report.reportRevision !== report.closedGameRevision + 1 ||
      report.connectedAudienceCount > report.eligibleAudienceCount ||
      count > report.eligibleAudienceCount ||
      sum > denominator ||
      report.outcome !== expectedOutcome ||
      report.winnerSessionId !== expectedWinner
    ) {
      context.addIssue({
        code: "custom",
        message: "Report counts, revision, outcome, or winner are inconsistent",
        path: ["outcome"],
      });
    }
    if (count === 0) {
      if (sum !== 0 || report.leftScore !== null || report.rightScore !== null) {
        context.addIssue({
          code: "custom",
          message: "No-contest reports cannot invent scores",
          path: ["leftScore"],
        });
      }
    } else if (
      report.leftScore?.numerator !== denominator - sum ||
      report.leftScore.denominator !== denominator ||
      report.rightScore?.numerator !== sum ||
      report.rightScore.denominator !== denominator
    ) {
      context.addIssue({
        code: "custom",
        message: "Scores must retain the exact integer rational aggregate",
        path: ["leftScore"],
      });
    }
    if (
      timestampMilliseconds(report.publishedAt) < timestampMilliseconds(report.calculatedAt) ||
      timestampMilliseconds(report.reportEndsAt) - timestampMilliseconds(report.publishedAt) !==
        12_000 ||
      timestampMilliseconds(report.returnToLobbyAt) !==
        timestampMilliseconds(report.reportEndsAt) ||
      timestampMilliseconds(report.expiresAt) !== timestampMilliseconds(report.returnToLobbyAt)
    ) {
      context.addIssue({
        code: "custom",
        message: "Report must publish in order and auto-return after 12 seconds",
        path: ["reportEndsAt"],
      });
    }
  });
export type MatchReport = z.infer<typeof MatchReportSchema>;

export const GameEndReasonSchema = z.enum([
  "completed",
  "creator-left",
  "loading-failed",
  "participant-disconnected",
  "pending-expired",
  "session-abandoned",
]);
export type GameEndReason = z.infer<typeof GameEndReasonSchema>;

const GameBaseShape = {
  id: GameIdSchema,
  worldId: WorldIdSchema,
  schemaVersion: SchemaVersionSchema,
  revision: RevisionSchema,
  createdBySessionId: PlayerSessionIdSchema,
  coordinatorSessionId: PlayerSessionIdSchema,
  leftPerformerSessionId: PlayerSessionIdSchema,
  rightPerformerSessionId: PlayerSessionIdSchema.nullable(),
  participantCount: z.int().min(1).max(MAX_GAME_PARTICIPANTS),
  audienceCount: z.int().min(0).max(MAX_GAME_AUDIENCE),
  catalogVersion: CatalogVersionSchema,
  createdAt: ResolvedTimestampSchema,
  pendingEndsAt: ResolvedTimestampSchema,
  updatedAt: ResolvedTimestampSchema,
  endedAt: ResolvedTimestampSchema.nullable(),
  returnToLobbyAt: ResolvedTimestampSchema.nullable(),
  expiresAt: ResolvedTimestampSchema.nullable(),
  purgeAt: ResolvedTimestampSchema,
  endReason: GameEndReasonSchema.nullable(),
  lastAcceptedCommandId: CommandIdSchema.nullable(),
} as const;

export const PendingGameSchema = z
  .object({
    ...GameBaseShape,
    status: z.literal("pending"),
    phase: z.null(),
    preparationStartedAt: z.null(),
    preparationEndsAt: z.null(),
    phaseStartedAt: z.null(),
    phaseEndsAt: z.null(),
    currentTurn: z.literal("none"),
    rosterLockedAt: z.null(),
    matchupSnapshot: z.null(),
    mediaPolicy: z.null(),
    report: z.null(),
  })
  .strict();
export type PendingGame = z.infer<typeof PendingGameSchema>;

export const LoadingGameSchema = z
  .object({
    ...GameBaseShape,
    status: z.literal("loading"),
    phase: z.null(),
    rightPerformerSessionId: PlayerSessionIdSchema,
    preparationStartedAt: ResolvedTimestampSchema,
    preparationEndsAt: ResolvedTimestampSchema,
    phaseStartedAt: z.null(),
    phaseEndsAt: z.null(),
    currentTurn: z.literal("none"),
    rosterLockedAt: ResolvedTimestampSchema,
    matchupSnapshot: RevealSnapshotSchema,
    mediaPolicy: MediaPolicySchema,
    report: z.null(),
  })
  .strict();
export type LoadingGame = z.infer<typeof LoadingGameSchema>;

const InGameBaseShape = {
  ...GameBaseShape,
  status: z.literal("in-game"),
  rightPerformerSessionId: PlayerSessionIdSchema,
  preparationStartedAt: ResolvedTimestampSchema,
  preparationEndsAt: ResolvedTimestampSchema,
  phaseStartedAt: ResolvedTimestampSchema,
  phaseEndsAt: ResolvedTimestampSchema,
  rosterLockedAt: ResolvedTimestampSchema,
  matchupSnapshot: RevealSnapshotSchema,
  mediaPolicy: MediaPolicySchema,
} as const;

function inGamePhaseShape<const Phase extends GamePhaseName, const Turn extends CurrentTurn>(
  phase: Phase,
  currentTurn: Turn,
) {
  return {
    ...InGameBaseShape,
    phase: z.literal(phase),
    currentTurn: z.literal(currentTurn),
  } as const;
}

export const RevealGameSchema = z
  .object({ ...inGamePhaseShape("reveal", "none"), report: z.null() })
  .strict();
export const SnapLeftGameSchema = z
  .object({ ...inGamePhaseShape("snap-left", "left"), report: z.null() })
  .strict();
export const IntermissionGameSchema = z
  .object({ ...inGamePhaseShape("intermission", "none"), report: z.null() })
  .strict();
export const SnapRightGameSchema = z
  .object({ ...inGamePhaseShape("snap-right", "right"), report: z.null() })
  .strict();
export const ComebackGameSchema = z
  .object({ ...inGamePhaseShape("comeback", "both"), report: z.null() })
  .strict();
export const VoteGameSchema = z
  .object({
    ...inGamePhaseShape("vote", "none"),
    votingWindowId: VotingWindowIdSchema,
    report: z.null(),
  })
  .strict();
export const ReportGameSchema = z
  .object({
    ...inGamePhaseShape("report", "none"),
    report: MatchReportSchema,
  })
  .strict();

export const LOADING_DURATION_MS = 5_000;
export const PHASE_DURATION_MS = {
  reveal: 8_000,
  "snap-left": 30_000,
  intermission: 5_000,
  "snap-right": 30_000,
  comeback: 30_000,
  vote: 20_000,
  report: 12_000,
} as const satisfies Record<GamePhaseName, number>;

export const InGameGameSchema = z
  .discriminatedUnion("phase", [
    RevealGameSchema,
    SnapLeftGameSchema,
    IntermissionGameSchema,
    SnapRightGameSchema,
    ComebackGameSchema,
    VoteGameSchema,
    ReportGameSchema,
  ])
  .superRefine((game, context) => {
    if (
      timestampMilliseconds(game.phaseEndsAt) - timestampMilliseconds(game.phaseStartedAt) !==
      PHASE_DURATION_MS[game.phase]
    ) {
      context.addIssue({
        code: "custom",
        message: `${game.phase} has an invalid fixed duration`,
        path: ["phaseEndsAt"],
      });
    }
    if (JSON.stringify(game.mediaPolicy) !== JSON.stringify(MEDIA_POLICY_BY_PHASE[game.phase])) {
      context.addIssue({
        code: "custom",
        message: `mediaPolicy must match ${game.phase}`,
        path: ["mediaPolicy"],
      });
    }
    if (
      game.phase === "report" &&
      (game.report.gameId !== game.id ||
        game.revision !== game.report.reportRevision + (game.endedAt === null ? 0 : 1) ||
        timestampMilliseconds(game.phaseEndsAt) !== timestampMilliseconds(game.report.reportEndsAt))
    ) {
      context.addIssue({
        code: "custom",
        message: "Embedded report must match its report-phase Game",
        path: ["report"],
      });
    }
  });
export type InGameGame = z.infer<typeof InGameGameSchema>;

export const GameSchema = z
  .discriminatedUnion("status", [PendingGameSchema, LoadingGameSchema, InGameGameSchema])
  .superRefine((game, context) => {
    const performerCount = game.rightPerformerSessionId === null ? 1 : 2;
    if (
      game.participantCount !== performerCount + game.audienceCount ||
      (game.status !== "pending" && performerCount !== 2)
    ) {
      context.addIssue({
        code: "custom",
        message: "Bounded participant counts must match the performer slots",
        path: ["participantCount"],
      });
    }
    if (
      game.createdBySessionId !== game.leftPerformerSessionId ||
      game.createdBySessionId !== game.coordinatorSessionId ||
      (game.rightPerformerSessionId !== null &&
        game.rightPerformerSessionId === game.leftPerformerSessionId)
    ) {
      context.addIssue({
        code: "custom",
        message: "Creator/coordinator/performer identity is inconsistent",
        path: ["leftPerformerSessionId"],
      });
    }
    if (timestampMilliseconds(game.updatedAt) < timestampMilliseconds(game.createdAt)) {
      context.addIssue({
        code: "custom",
        message: "updatedAt must not precede createdAt",
        path: ["updatedAt"],
      });
    }
    if (
      timestampMilliseconds(game.pendingEndsAt) - timestampMilliseconds(game.createdAt) !==
      PENDING_GAME_DURATION_MS
    ) {
      context.addIssue({
        code: "custom",
        message: "Pending admission must last exactly sixty seconds",
        path: ["pendingEndsAt"],
      });
    }
    if (game.status !== "pending") {
      if (
        timestampMilliseconds(game.preparationEndsAt) -
          timestampMilliseconds(game.preparationStartedAt) !==
        LOADING_DURATION_MS
      ) {
        context.addIssue({
          code: "custom",
          message: "Loading preparation must last exactly five seconds",
          path: ["preparationEndsAt"],
        });
      }
      if (
        game.matchupSnapshot.leftPlayer.playerSessionId !== game.leftPerformerSessionId ||
        game.matchupSnapshot.rightPlayer.playerSessionId !== game.rightPerformerSessionId ||
        game.matchupSnapshot.catalogVersion !== game.catalogVersion
      ) {
        context.addIssue({
          code: "custom",
          message: "Frozen matchup must match performers and catalog",
          path: ["matchupSnapshot"],
        });
      }
      if (
        game.status === "loading" &&
        JSON.stringify(game.mediaPolicy) !== JSON.stringify(LOADING_MEDIA_POLICY)
      ) {
        context.addIssue({
          code: "custom",
          message: "Loading media policy is fixed",
          path: ["mediaPolicy"],
        });
      }
    }

    const terminalFields = [game.endedAt, game.returnToLobbyAt, game.expiresAt, game.endReason];
    const isActive = terminalFields.every((field) => field === null);
    const isEnded = terminalFields.every((field) => field !== null);
    if (!isActive && !isEnded) {
      context.addIssue({
        code: "custom",
        message: "Game end and cleanup fields resolve atomically",
        path: ["endedAt"],
      });
    }
    if (
      isEnded &&
      game.endedAt !== null &&
      game.returnToLobbyAt !== null &&
      game.expiresAt !== null
    ) {
      const endedAt = timestampMilliseconds(game.endedAt);
      if (
        timestampMilliseconds(game.returnToLobbyAt) !== endedAt ||
        timestampMilliseconds(game.expiresAt) !== endedAt ||
        !hasExactPurgeDelay(game.expiresAt, game.purgeAt)
      ) {
        context.addIssue({
          code: "custom",
          message: "Logical end/return/expiry are atomic; purge follows by one hour",
          path: ["expiresAt"],
        });
      }
      if (game.status === "in-game" && game.phase !== "report") {
        context.addIssue({
          code: "custom",
          message: "Ended in-game records must retain a report",
          path: ["phase"],
        });
      }
    }
    if (
      isActive &&
      timestampMilliseconds(game.purgeAt) <=
        Math.max(timestampMilliseconds(game.pendingEndsAt), timestampMilliseconds(game.updatedAt))
    ) {
      context.addIssue({
        code: "custom",
        message: "Active Game cleanup must remain later than its deadline and latest update",
        path: ["purgeAt"],
      });
    }
  });
export type Game = z.infer<typeof GameSchema>;

export const DEFAULT_WORLD = WorldSchema.parse({
  id: "main",
  schemaVersion: CURRENT_SCHEMA_VERSION,
  status: "open",
  publishedCatalogVersion: 1,
  policyVersion: 1,
  createdAt: { state: "resolved", epochMilliseconds: 0 },
  updatedAt: { state: "resolved", epochMilliseconds: 0 },
});
