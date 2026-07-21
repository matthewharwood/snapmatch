import * as z from "zod";

import {
  DisplayNameSchema,
  type Game,
  type GamePhaseName,
  GamePhaseNameSchema,
  GameSchema,
  LOADING_DURATION_MS,
  LOADING_MEDIA_POLICY,
  MAX_GAME_AUDIENCE,
  MAX_GAME_PARTICIPANTS,
  type MatchReport,
  MatchReportSchema,
  MEDIA_POLICY_BY_PHASE,
  PENDING_GAME_DURATION_MS,
  type PendingGame,
  PHASE_DURATION_MS,
} from "./domain";
import {
  CURRENT_SCHEMA_VERSION,
  PURGE_DELAY_MS,
  ResolvedTimestampSchema,
  RevisionSchema,
} from "./primitives";
import {
  type AcceptedCommandReceipt,
  AcceptedCommandReceiptSchema,
  type Command,
  CommandReceiptSchema,
  CommandSchema,
  type OutboxEntry,
  OutboxEntrySchema,
  type PositionMilli,
  PositionMilliSchema,
  RejectedCommandReceiptSchema,
  RemoteCommandSchema,
  type Vote,
  type VoteAggregate,
  VoteAggregateSchema,
  VoteSchema,
} from "./protocol";

function timestampMilliseconds(timestamp: z.infer<typeof ResolvedTimestampSchema>): number {
  return timestamp.epochMilliseconds;
}

function resolvedAt(epochMilliseconds: number) {
  return ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });
}

export const NormalizedVotePositionSchema = z.number().min(0).max(1);
export type NormalizedVotePosition = z.infer<typeof NormalizedVotePositionSchema>;

export function positionMilliToNormalized(positionMilli: PositionMilli): NormalizedVotePosition {
  return NormalizedVotePositionSchema.parse(PositionMilliSchema.parse(positionMilli) / 1_000);
}

export function normalizedToPositionMilli(
  normalizedPosition: NormalizedVotePosition,
): PositionMilli {
  return PositionMilliSchema.parse(
    Math.round(NormalizedVotePositionSchema.parse(normalizedPosition) * 1_000),
  );
}

export function aggregateVotePositions(rawPositions: readonly unknown[]): VoteAggregate {
  const positions = rawPositions.map((position) => PositionMilliSchema.parse(position));
  const receivedBallotCount = positions.length;
  const sumPositionMilli = positions.reduce((sum, position) => sum + position, 0);
  if (receivedBallotCount === 0) {
    return VoteAggregateSchema.parse({
      receivedBallotCount: 0,
      sumPositionMilli: 0,
      leftScore: null,
      rightScore: null,
      outcome: "no-contest",
    });
  }
  const denominator = receivedBallotCount * 1_000;
  const outcome =
    2 * sumPositionMilli < denominator
      ? "left"
      : 2 * sumPositionMilli > denominator
        ? "right"
        : "tie";
  return VoteAggregateSchema.parse({
    receivedBallotCount,
    sumPositionMilli,
    leftScore: {
      numerator: denominator - sumPositionMilli,
      denominator,
    },
    rightScore: { numerator: sumPositionMilli, denominator },
    outcome,
  });
}

export function aggregateVotes(rawVotes: readonly unknown[]): VoteAggregate {
  const votes = rawVotes.map((vote) => VoteSchema.parse(vote));
  const voterIds = new Set(votes.map((vote) => vote.playerSessionId));
  if (voterIds.size !== votes.length) {
    throw new Error("Closed ballot set contains duplicate voter documents");
  }
  const firstVote = votes[0];
  if (
    firstVote !== undefined &&
    votes.some(
      (vote) =>
        vote.gameId !== firstVote.gameId || vote.votingWindowId !== firstVote.votingWindowId,
    )
  ) {
    throw new Error("Closed ballots must belong to one game and voting window");
  }
  return aggregateVotePositions(votes.map((vote) => vote.positionMilli));
}

export function upsertOpenVote(
  currentVote: Vote | null,
  rawIncomingVote: unknown,
  windowOpen: boolean,
): Vote {
  if (!windowOpen) {
    throw new Error("The voting window is closed");
  }
  const incomingVote = VoteSchema.parse(rawIncomingVote);
  if (currentVote === null) {
    return incomingVote;
  }
  const current = VoteSchema.parse(currentVote);
  if (
    current.playerSessionId !== incomingVote.playerSessionId ||
    current.gameId !== incomingVote.gameId ||
    current.votingWindowId !== incomingVote.votingWindowId
  ) {
    throw new Error("A ballot edit cannot change voter, game, or window identity");
  }
  if (timestampMilliseconds(incomingVote.updatedAt) < timestampMilliseconds(current.updatedAt)) {
    throw new Error("A stale ballot cannot replace a newer accepted ballot");
  }
  if (
    current.commandId === incomingVote.commandId &&
    current.positionMilli === incomingVote.positionMilli
  ) {
    return current;
  }
  return incomingVote;
}

export const ParticipantAssignmentSchema = z.union([
  z
    .object({
      state: z.literal("assigned"),
      role: z.literal("performer"),
      performerSide: z.literal("right"),
      voteEligible: z.literal(false),
    })
    .strict(),
  z
    .object({
      state: z.literal("assigned"),
      role: z.literal("audience"),
      performerSide: z.null(),
      voteEligible: z.literal(false),
    })
    .strict(),
  z
    .object({
      state: z.literal("rejected"),
      reason: z.enum([
        "game-not-pending",
        "already-performer",
        "audience-offer-required",
        "capacity-reached",
      ]),
    })
    .strict(),
]);
export type ParticipantAssignment = z.infer<typeof ParticipantAssignmentSchema>;

export function assignPendingParticipant(
  rawGame: unknown,
  actorSessionId: Command["actorSessionId"],
  requestedRole: "performer" | "audience",
): ParticipantAssignment {
  const game = GameSchema.parse(rawGame);
  if (game.status !== "pending" || game.endedAt !== null) {
    return ParticipantAssignmentSchema.parse({
      state: "rejected",
      reason: "game-not-pending",
    });
  }
  if (
    actorSessionId === game.leftPerformerSessionId ||
    actorSessionId === game.rightPerformerSessionId
  ) {
    return ParticipantAssignmentSchema.parse({
      state: "rejected",
      reason: "already-performer",
    });
  }
  if (game.participantCount >= MAX_GAME_PARTICIPANTS) {
    return ParticipantAssignmentSchema.parse({
      state: "rejected",
      reason: "capacity-reached",
    });
  }
  if (requestedRole === "performer") {
    return game.rightPerformerSessionId === null
      ? ParticipantAssignmentSchema.parse({
          state: "assigned",
          role: "performer",
          performerSide: "right",
          voteEligible: false,
        })
      : ParticipantAssignmentSchema.parse({
          state: "rejected",
          reason: "audience-offer-required",
        });
  }
  return ParticipantAssignmentSchema.parse({
    state: "assigned",
    role: "audience",
    performerSide: null,
    voteEligible: false,
  });
}

export const NEXT_GAME_PHASE = {
  reveal: "snap-left",
  "snap-left": "intermission",
  intermission: "snap-right",
  "snap-right": "comeback",
  comeback: "vote",
  vote: null,
  report: null,
} as const satisfies Record<GamePhaseName, GamePhaseName | null>;

export function nextGamePhase(phase: GamePhaseName): GamePhaseName | null {
  return NEXT_GAME_PHASE[GamePhaseNameSchema.parse(phase)];
}

export function isGameLogicallyActive(rawGame: unknown): boolean {
  const game = GameSchema.parse(rawGame);
  return game.endedAt === null && game.expiresAt === null;
}

export const GameReducerContextSchema = z
  .object({
    processedAt: ResolvedTimestampSchema,
    actorDisplayName: DisplayNameSchema.nullable(),
    closedVotes: z.array(VoteSchema),
    existingReceipt: CommandReceiptSchema.nullable(),
  })
  .strict();
export type GameReducerContext = z.infer<typeof GameReducerContextSchema>;

export const MatchReportInputSchema = z
  .object({
    game: GameSchema,
    command: RemoteCommandSchema,
    votes: z.array(VoteSchema),
    eligibleAudienceCount: z.int().min(0).max(MAX_GAME_AUDIENCE),
    connectedAudienceCount: z.int().min(0).max(MAX_GAME_AUDIENCE),
    votingWindowId: z.uuid(),
    calculatedAt: ResolvedTimestampSchema,
    forceNoContest: z.boolean(),
  })
  .strict();
export type MatchReportInput = z.infer<typeof MatchReportInputSchema>;

export function deriveMatchReport(rawInput: unknown): MatchReport {
  const input = MatchReportInputSchema.parse(rawInput);
  const { game, command, votes, calculatedAt } = input;
  if (game.status === "pending" || game.matchupSnapshot === null) {
    throw new Error("A pending Game has no frozen matchup for a report");
  }
  let aggregate = aggregateVotePositions([]);
  if (!input.forceNoContest) {
    if (
      game.status !== "in-game" ||
      game.phase !== "vote" ||
      command.kind !== "close-vote-and-publish-report" ||
      game.votingWindowId !== input.votingWindowId
    ) {
      throw new Error("Normal report publication requires a matching vote close");
    }
    const voterIds = new Set<string>();
    for (const vote of votes) {
      if (
        vote.gameId !== game.id ||
        vote.votingWindowId !== input.votingWindowId ||
        vote.expectedGameRevision !== game.revision ||
        timestampMilliseconds(vote.updatedAt) > timestampMilliseconds(game.phaseEndsAt) ||
        voterIds.has(vote.playerSessionId)
      ) {
        throw new Error("Closed ballots contain stale, late, duplicate, or foreign data");
      }
      voterIds.add(vote.playerSessionId);
    }
    aggregate = aggregateVotes(votes);
  }
  const reportRevision = RevisionSchema.parse(game.revision + 1);
  const reportEndsAt = resolvedAt(timestampMilliseconds(calculatedAt) + PHASE_DURATION_MS.report);
  const winnerSessionId =
    aggregate.outcome === "left"
      ? game.leftPerformerSessionId
      : aggregate.outcome === "right"
        ? game.rightPerformerSessionId
        : null;
  return MatchReportSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    gameId: game.id,
    closedGameRevision: game.revision,
    reportRevision,
    votingWindowId: input.votingWindowId,
    leftPerformer: {
      player: game.matchupSnapshot.leftPlayer,
      avatar: game.matchupSnapshot.leftAvatar,
    },
    rightPerformer: {
      player: game.matchupSnapshot.rightPlayer,
      avatar: game.matchupSnapshot.rightAvatar,
    },
    eligibleAudienceCount: input.eligibleAudienceCount,
    connectedAudienceCount: input.connectedAudienceCount,
    ...aggregate,
    winnerSessionId,
    calculatedAt,
    publishedAt: calculatedAt,
    coordinatorSessionId: game.coordinatorSessionId,
    commandId: command.commandId,
    reportEndsAt,
    returnToLobbyAt: reportEndsAt,
    expiresAt: reportEndsAt,
  });
}

export const GameReducerAcceptedSchema = z
  .object({
    state: z.literal("accepted"),
    game: GameSchema.nullable(),
    report: MatchReportSchema.nullable(),
    receipt: AcceptedCommandReceiptSchema,
  })
  .strict();
export const GameReducerRejectedSchema = z
  .object({
    state: z.literal("rejected"),
    game: GameSchema.nullable(),
    report: z.null(),
    receipt: RejectedCommandReceiptSchema,
  })
  .strict();
export const GameReducerResultSchema = z.discriminatedUnion("state", [
  GameReducerAcceptedSchema,
  GameReducerRejectedSchema,
]);
export type GameReducerResult = z.infer<typeof GameReducerResultSchema>;

function acceptedReceipt(
  command: Command,
  acceptedRevision: number | null,
  processedAt: GameReducerContext["processedAt"],
): AcceptedCommandReceipt {
  return AcceptedCommandReceiptSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId: command.commandId,
    actorSessionId: command.actorSessionId,
    targetType: command.targetType,
    targetId: command.targetId,
    commandKind: command.kind,
    payloadHash: command.payloadHash,
    acceptedRevision,
    outcome: "accepted",
    acceptedAt: processedAt,
    expiresAt: command.expiresAt,
    purgeAt: command.purgeAt,
  });
}

function acceptedResult(
  command: Command,
  game: Game | null,
  report: MatchReport | null,
  processedAt: GameReducerContext["processedAt"],
  acceptedRevision: number | null = game?.revision ?? null,
): GameReducerResult {
  return GameReducerResultSchema.parse({
    state: "accepted",
    game,
    report,
    receipt: acceptedReceipt(command, acceptedRevision, processedAt),
  });
}

function rejectedResult(
  command: Command,
  game: Game | null,
  context: GameReducerContext,
  code: z.infer<typeof RejectedCommandReceiptSchema>["code"],
  message: string,
): GameReducerResult {
  return GameReducerResultSchema.parse({
    state: "rejected",
    game,
    report: null,
    receipt: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      commandId: command.commandId,
      actorSessionId: command.actorSessionId,
      targetType: command.targetType,
      targetId: command.targetId,
      commandKind: command.kind,
      payloadHash: command.payloadHash,
      acceptedRevision: null,
      outcome: "rejected",
      code,
      message,
      observedGameRevision: game?.revision ?? null,
      observedGameStatus: game?.status ?? null,
      observedGamePhase: game?.phase ?? null,
      rejectedAt: context.processedAt,
      expiresAt: command.expiresAt,
      purgeAt: command.purgeAt,
    },
  });
}

function withAcceptedCommand(
  game: Game,
  command: Command,
  processedAt: GameReducerContext["processedAt"],
  changes: Record<string, unknown>,
): Game {
  return GameSchema.parse({
    ...game,
    ...changes,
    revision: game.revision + 1,
    updatedAt: processedAt,
    lastAcceptedCommandId: command.commandId,
  });
}

function validateExpectedGame(
  game: Game,
  command: Command,
  context: GameReducerContext,
): GameReducerResult | null {
  if (command.gameId !== game.id || command.worldId !== game.worldId) {
    return rejectedResult(command, game, context, "conflict", "Command target does not match Game");
  }
  if (command.expectedGameRevision !== null && command.expectedGameRevision !== game.revision) {
    return rejectedResult(
      command,
      game,
      context,
      "stale-revision",
      "Expected Game revision is stale",
    );
  }
  if (command.expectedGameStatus !== null && command.expectedGameStatus !== game.status) {
    return rejectedResult(
      command,
      game,
      context,
      "wrong-status",
      "Expected Game status does not match",
    );
  }
  if (command.expectedGamePhase !== null && command.expectedGamePhase !== game.phase) {
    return rejectedResult(
      command,
      game,
      context,
      "wrong-phase",
      "Expected Game phase does not match",
    );
  }
  return null;
}

function enterReport(
  game: Exclude<Game, PendingGame>,
  command: Command,
  context: GameReducerContext,
  report: MatchReport,
): Game {
  const gameWithoutVotingWindow =
    game.status === "in-game" && game.phase === "vote"
      ? (({ votingWindowId, ...remainingGame }) => {
          void votingWindowId;
          return remainingGame;
        })(game)
      : game;
  return GameSchema.parse({
    ...gameWithoutVotingWindow,
    status: "in-game",
    phase: "report",
    phaseStartedAt: context.processedAt,
    phaseEndsAt: report.reportEndsAt,
    currentTurn: "none",
    mediaPolicy: MEDIA_POLICY_BY_PHASE.report,
    report,
    revision: report.reportRevision,
    updatedAt: context.processedAt,
    lastAcceptedCommandId: command.commandId,
  });
}

function assertNever(value: never): never {
  throw new Error(`Unhandled command: ${JSON.stringify(value)}`);
}

/**
 * Pure processor for immutable, server-ordered command documents. The caller
 * supplies the resolved transaction time; there is no hidden client clock.
 * A browser proposes both timestamps and Rules/transactions verify the exact
 * duration because one serverTimestamp transform cannot derive the other.
 */
export function reduceAuthoritativeCommand(
  rawGame: unknown,
  rawCommand: unknown,
  rawContext: unknown,
): GameReducerResult {
  const command = RemoteCommandSchema.parse(rawCommand);
  const context = GameReducerContextSchema.parse(rawContext);
  const game = rawGame === null ? null : GameSchema.parse(rawGame);
  const processedAtMs = timestampMilliseconds(context.processedAt);

  if (context.existingReceipt !== null) {
    if (!receiptMatchesCommand(context.existingReceipt, command)) {
      return rejectedResult(
        command,
        game,
        context,
        "conflict",
        "Existing receipt does not match the immutable command",
      );
    }
    return context.existingReceipt.outcome === "accepted"
      ? GameReducerResultSchema.parse({
          state: "accepted",
          game,
          report: game?.status === "in-game" && game.phase === "report" ? game.report : null,
          receipt: context.existingReceipt,
        })
      : GameReducerResultSchema.parse({
          state: "rejected",
          game,
          report: null,
          receipt: context.existingReceipt,
        });
  }
  if (processedAtMs > timestampMilliseconds(command.notAfter)) {
    return rejectedResult(command, game, context, "expired-command", "Command deadline has passed");
  }

  if (command.kind === "create-game") {
    if (game !== null) {
      return rejectedResult(command, game, context, "conflict", "Game already exists");
    }
    const created = GameSchema.parse({
      id: command.gameId,
      worldId: command.worldId,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      revision: 0,
      createdBySessionId: command.actorSessionId,
      coordinatorSessionId: command.actorSessionId,
      leftPerformerSessionId: command.actorSessionId,
      rightPerformerSessionId: null,
      participantCount: 1,
      audienceCount: 0,
      catalogVersion: command.payload.catalogVersion,
      status: "pending",
      phase: null,
      preparationStartedAt: null,
      preparationEndsAt: null,
      phaseStartedAt: null,
      phaseEndsAt: null,
      currentTurn: "none",
      rosterLockedAt: null,
      matchupSnapshot: null,
      mediaPolicy: null,
      report: null,
      createdAt: context.processedAt,
      pendingEndsAt: resolvedAt(processedAtMs + PENDING_GAME_DURATION_MS),
      updatedAt: context.processedAt,
      endedAt: null,
      returnToLobbyAt: null,
      expiresAt: null,
      purgeAt: resolvedAt(processedAtMs + PENDING_GAME_DURATION_MS + PURGE_DELAY_MS),
      endReason: null,
      lastAcceptedCommandId: command.commandId,
    });
    return acceptedResult(command, created, null, context.processedAt);
  }

  if (command.targetType === "session") {
    return acceptedResult(command, game, null, context.processedAt, null);
  }
  if (game === null) {
    return rejectedResult(command, null, context, "conflict", "Target Game does not exist");
  }
  const expectationFailure = validateExpectedGame(game, command, context);
  if (expectationFailure !== null) {
    return expectationFailure;
  }
  const pendingAdmissionExpired =
    game.status === "pending" && processedAtMs >= timestampMilliseconds(game.pendingEndsAt);
  const isExpiryCleanupCommand = command.kind === "leave-game" || command.kind === "abort-game";
  if (!isGameLogicallyActive(game) || (pendingAdmissionExpired && !isExpiryCleanupCommand)) {
    return rejectedResult(
      command,
      game,
      context,
      "expired-game",
      "Ended or expired Games reject new commands",
    );
  }

  switch (command.kind) {
    case "join-as-performer":
    case "join-as-audience": {
      const requestedRole = command.kind === "join-as-performer" ? "performer" : "audience";
      const assignment = assignPendingParticipant(game, command.actorSessionId, requestedRole);
      if (assignment.state === "rejected") {
        const code =
          assignment.reason === "capacity-reached"
            ? "capacity-reached"
            : assignment.reason === "audience-offer-required"
              ? "audience-consent-required"
              : assignment.reason === "game-not-pending"
                ? "wrong-status"
                : "conflict";
        return rejectedResult(command, game, context, code, assignment.reason);
      }
      const nextGame = withAcceptedCommand(game, command, context.processedAt, {
        rightPerformerSessionId:
          assignment.role === "performer" ? command.actorSessionId : game.rightPerformerSessionId,
        participantCount: game.participantCount + 1,
        audienceCount: game.audienceCount + (assignment.role === "audience" ? 1 : 0),
      });
      return acceptedResult(command, nextGame, null, context.processedAt);
    }

    case "leave-game": {
      if (game.status !== "pending") {
        return rejectedResult(
          command,
          game,
          context,
          "roster-locked",
          "After loading, Leave uses the abort/safety path",
        );
      }
      if (command.actorSessionId === game.leftPerformerSessionId) {
        const purgeAt = resolvedAt(processedAtMs + PURGE_DELAY_MS);
        const ended = withAcceptedCommand(game, command, context.processedAt, {
          endedAt: context.processedAt,
          returnToLobbyAt: context.processedAt,
          expiresAt: context.processedAt,
          purgeAt,
          endReason: "creator-left",
        });
        return acceptedResult(command, ended, null, context.processedAt);
      }
      const isRight = command.actorSessionId === game.rightPerformerSessionId;
      const nextGame = withAcceptedCommand(game, command, context.processedAt, {
        rightPerformerSessionId: isRight ? null : game.rightPerformerSessionId,
        participantCount: game.participantCount - 1,
        audienceCount: game.audienceCount - (isRight ? 0 : 1),
      });
      return acceptedResult(command, nextGame, null, context.processedAt);
    }

    case "set-ready":
    case "mark-disconnected":
    case "resume-participant":
    case "submit-ballot":
      return acceptedResult(command, game, null, context.processedAt);

    case "start-loading": {
      if (
        game.status !== "pending" ||
        command.actorSessionId !== game.coordinatorSessionId ||
        game.rightPerformerSessionId === null ||
        game.participantCount !== game.audienceCount + 2
      ) {
        return rejectedResult(
          command,
          game,
          context,
          command.actorSessionId !== game.coordinatorSessionId ? "wrong-role" : "wrong-status",
          "Loading requires the pending coordinator and exactly two performers",
        );
      }
      const nextGame = withAcceptedCommand(game, command, context.processedAt, {
        status: "loading",
        preparationStartedAt: context.processedAt,
        preparationEndsAt: resolvedAt(processedAtMs + LOADING_DURATION_MS),
        rosterLockedAt: context.processedAt,
        matchupSnapshot: command.payload.matchupSnapshot,
        mediaPolicy: LOADING_MEDIA_POLICY,
      });
      return acceptedResult(command, nextGame, null, context.processedAt);
    }

    case "begin-reveal": {
      if (
        game.status !== "loading" ||
        command.actorSessionId !== game.coordinatorSessionId ||
        processedAtMs < timestampMilliseconds(game.preparationEndsAt)
      ) {
        return rejectedResult(
          command,
          game,
          context,
          command.actorSessionId !== game.coordinatorSessionId ? "wrong-role" : "wrong-phase",
          "Reveal begins after loading through the coordinator",
        );
      }
      const nextGame = withAcceptedCommand(game, command, context.processedAt, {
        status: "in-game",
        phase: "reveal",
        phaseStartedAt: context.processedAt,
        phaseEndsAt: resolvedAt(processedAtMs + PHASE_DURATION_MS.reveal),
        currentTurn: "none",
        mediaPolicy: MEDIA_POLICY_BY_PHASE.reveal,
      });
      return acceptedResult(command, nextGame, null, context.processedAt);
    }

    case "advance-timed-phase": {
      if (
        game.status !== "in-game" ||
        command.actorSessionId !== game.coordinatorSessionId ||
        nextGamePhase(game.phase) !== command.payload.nextPhase ||
        processedAtMs < timestampMilliseconds(game.phaseEndsAt)
      ) {
        return rejectedResult(
          command,
          game,
          context,
          command.actorSessionId !== game.coordinatorSessionId ? "wrong-role" : "wrong-phase",
          "Timed phase command is early or out of order",
        );
      }
      const nextPhase = command.payload.nextPhase;
      const currentTurn =
        nextPhase === "snap-left"
          ? "left"
          : nextPhase === "snap-right"
            ? "right"
            : nextPhase === "comeback"
              ? "both"
              : "none";
      const nextGame = withAcceptedCommand(game, command, context.processedAt, {
        phase: nextPhase,
        phaseStartedAt: context.processedAt,
        phaseEndsAt: resolvedAt(processedAtMs + PHASE_DURATION_MS[nextPhase]),
        currentTurn,
        mediaPolicy: MEDIA_POLICY_BY_PHASE[nextPhase],
      });
      return acceptedResult(command, nextGame, null, context.processedAt);
    }

    case "begin-vote": {
      if (
        game.status !== "in-game" ||
        game.phase !== "comeback" ||
        command.actorSessionId !== game.coordinatorSessionId ||
        processedAtMs < timestampMilliseconds(game.phaseEndsAt)
      ) {
        return rejectedResult(
          command,
          game,
          context,
          command.actorSessionId !== game.coordinatorSessionId ? "wrong-role" : "wrong-phase",
          "Vote begins after comeback through the coordinator",
        );
      }
      const nextGame = withAcceptedCommand(game, command, context.processedAt, {
        phase: "vote",
        phaseStartedAt: context.processedAt,
        phaseEndsAt: resolvedAt(processedAtMs + PHASE_DURATION_MS.vote),
        currentTurn: "none",
        mediaPolicy: MEDIA_POLICY_BY_PHASE.vote,
        votingWindowId: command.payload.votingWindowId,
      });
      return acceptedResult(command, nextGame, null, context.processedAt);
    }

    case "close-vote-and-publish-report": {
      if (
        game.status !== "in-game" ||
        game.phase !== "vote" ||
        command.actorSessionId !== game.coordinatorSessionId ||
        game.votingWindowId !== command.payload.votingWindowId ||
        processedAtMs < timestampMilliseconds(game.phaseEndsAt) ||
        command.payload.eligibleAudienceCount !== game.audienceCount
      ) {
        return rejectedResult(
          command,
          game,
          context,
          command.actorSessionId !== game.coordinatorSessionId
            ? "wrong-role"
            : "wrong-voting-window",
          "Only the coordinator closes the elapsed frozen voting window",
        );
      }
      let report: MatchReport;
      try {
        report = deriveMatchReport({
          game,
          command,
          votes: context.closedVotes,
          eligibleAudienceCount: command.payload.eligibleAudienceCount,
          connectedAudienceCount: command.payload.connectedAudienceCount,
          votingWindowId: command.payload.votingWindowId,
          calculatedAt: context.processedAt,
          forceNoContest: false,
        });
      } catch (error) {
        return rejectedResult(
          command,
          game,
          context,
          "invalid-payload",
          error instanceof Error ? error.message : "Invalid closed ballot set",
        );
      }
      const nextGame = enterReport(game, command, context, report);
      return acceptedResult(command, nextGame, report, context.processedAt);
    }

    case "abort-game": {
      if (game.status === "pending") {
        if (
          command.payload.reason !== "pending-expired" ||
          command.actorSessionId !== game.coordinatorSessionId ||
          !pendingAdmissionExpired
        ) {
          return rejectedResult(
            command,
            game,
            context,
            command.actorSessionId !== game.coordinatorSessionId ? "wrong-role" : "wrong-status",
            "Only the coordinator may abort an elapsed pending Game",
          );
        }
        const purgeAt = resolvedAt(processedAtMs + PURGE_DELAY_MS);
        const ended = withAcceptedCommand(game, command, context.processedAt, {
          endedAt: context.processedAt,
          returnToLobbyAt: context.processedAt,
          expiresAt: context.processedAt,
          purgeAt,
          endReason: "pending-expired",
        });
        return acceptedResult(command, ended, null, context.processedAt);
      }
      if (game.status === "loading" && command.payload.reason === "loading-failed") {
        const purgeAt = resolvedAt(processedAtMs + PURGE_DELAY_MS);
        const ended = withAcceptedCommand(game, command, context.processedAt, {
          endedAt: context.processedAt,
          returnToLobbyAt: context.processedAt,
          expiresAt: context.processedAt,
          purgeAt,
          endReason: "loading-failed",
        });
        return acceptedResult(command, ended, null, context.processedAt);
      }
      const votingWindowId =
        game.status === "in-game" && game.phase === "vote"
          ? game.votingWindowId
          : command.payload.votingWindowId;
      if (votingWindowId === null) {
        return rejectedResult(
          command,
          game,
          context,
          "invalid-payload",
          "Disconnect abort requires a no-contest votingWindowId",
        );
      }
      const report = deriveMatchReport({
        game,
        command,
        votes: [],
        eligibleAudienceCount: game.audienceCount,
        connectedAudienceCount: 0,
        votingWindowId,
        calculatedAt: context.processedAt,
        forceNoContest: true,
      });
      const nextGame = enterReport(game, command, context, report);
      return acceptedResult(command, nextGame, report, context.processedAt);
    }

    case "return-to-lobby": {
      if (
        game.status !== "in-game" ||
        game.phase !== "report" ||
        processedAtMs < timestampMilliseconds(game.phaseEndsAt)
      ) {
        return rejectedResult(
          command,
          game,
          context,
          "wrong-phase",
          "Return occurs only after the report deadline",
        );
      }
      const ended = withAcceptedCommand(game, command, context.processedAt, {
        endedAt: context.processedAt,
        returnToLobbyAt: context.processedAt,
        expiresAt: context.processedAt,
        purgeAt: resolvedAt(processedAtMs + PURGE_DELAY_MS),
        endReason: game.report.outcome === "no-contest" ? "participant-disconnected" : "completed",
      });
      return acceptedResult(command, ended, null, context.processedAt);
    }

    default:
      return assertNever(command);
  }
}

export function receiptMatchesCommand(rawReceipt: unknown, rawCommand: unknown): boolean {
  const receipt = CommandReceiptSchema.parse(rawReceipt);
  const command = CommandSchema.parse(rawCommand);
  return (
    receipt.commandId === command.commandId &&
    receipt.actorSessionId === command.actorSessionId &&
    receipt.targetType === command.targetType &&
    receipt.targetId === command.targetId &&
    receipt.commandKind === command.kind &&
    receipt.payloadHash === command.payloadHash
  );
}

export function settleOutboxWithReceipt(rawEntry: unknown, rawReceipt: unknown): OutboxEntry {
  const entry = OutboxEntrySchema.parse(rawEntry);
  const receipt = CommandReceiptSchema.parse(rawReceipt);
  if (!receiptMatchesCommand(receipt, entry.command)) {
    throw new Error("Receipt does not acknowledge the exact immutable command");
  }
  return OutboxEntrySchema.parse({
    ...entry,
    status: receipt.outcome === "accepted" ? "acknowledged" : "rejected",
    receipt,
  });
}

export function removeExactlyAcknowledgedOutboxEntry(
  rawEntries: readonly unknown[],
  rawReceipt: unknown,
): OutboxEntry[] {
  const entries = rawEntries.map((entry) => OutboxEntrySchema.parse(entry));
  const receipt = AcceptedCommandReceiptSchema.parse(rawReceipt);
  const exactEntry = entries.find((entry) => entry.command.commandId === receipt.commandId);
  if (
    exactEntry?.status !== "acknowledged" ||
    JSON.stringify(exactEntry.receipt) !== JSON.stringify(receipt)
  ) {
    throw new Error("Exact immutable receipt is required before outbox removal");
  }
  return entries.filter((entry) => entry.command.commandId !== receipt.commandId);
}

export function asPendingGame(rawGame: unknown): PendingGame {
  const game = GameSchema.parse(rawGame);
  if (game.status !== "pending") {
    throw new Error("Expected a pending Game");
  }
  return game;
}
