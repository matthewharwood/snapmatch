import { describe, expect, test } from "bun:test";

import { type Game, PHASE_DURATION_MS } from "./domain";
import { CURRENT_SCHEMA_VERSION, PURGE_DELAY_MS } from "./primitives";
import {
  AcceptedCommandReceiptSchema,
  CommandSchema,
  OutboxEntrySchema,
  VoteSchema,
} from "./protocol";
import {
  aggregateVotePositions,
  assignPendingParticipant,
  normalizedToPositionMilli,
  positionMilliToNormalized,
  reduceAuthoritativeCommand,
  removeExactlyAcknowledgedOutboxEntry,
  settleOutboxWithReceipt,
  upsertOpenVote,
} from "./reducer";
import {
  AUDIENCE_SESSION_ID,
  GAME_ID,
  LEFT_SESSION_ID,
  makePendingGame,
  makeRevealSnapshot,
  makeVoteGame,
  RIGHT_SESSION_ID,
  resolvedAt,
  VOTING_WINDOW_ID,
  WORLD_ID,
} from "./test-fixtures";

const PAYLOAD_HASH = "f".repeat(64);
const AUTH_UID = "anonymous-auth-uid-1234567890";
let commandSequence = 100;

function nextCommandId(): string {
  commandSequence += 1;
  return `00000000-0000-4000-8000-${commandSequence.toString().padStart(12, "0")}`;
}

function makeGameCommand(
  kind: string,
  game: Game | null,
  atMilliseconds: number,
  payload: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
) {
  const notAfter = atMilliseconds + 15_000;
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId: nextCommandId(),
    actorSessionId: LEFT_SESSION_ID,
    worldId: WORLD_ID,
    targetType: "game",
    targetId: GAME_ID,
    gameId: GAME_ID,
    expectedGameRevision: game?.revision ?? null,
    expectedGameStatus: game?.status ?? null,
    expectedGamePhase: game?.phase ?? null,
    payloadHash: PAYLOAD_HASH,
    clientCreatedAt: resolvedAt(Math.max(0, atMilliseconds - 1)),
    submittedAt: resolvedAt(atMilliseconds),
    notAfter: resolvedAt(notAfter),
    expiresAt: resolvedAt(notAfter),
    purgeAt: resolvedAt(notAfter + PURGE_DELAY_MS),
    kind,
    payload,
    ...overrides,
  };
}

function runCommand(
  game: Game | null,
  command: unknown,
  atMilliseconds: number,
  closedVotes: readonly unknown[] = [],
  existingReceipt: unknown = null,
) {
  return reduceAuthoritativeCommand(game, command, {
    processedAt: resolvedAt(atMilliseconds),
    actorDisplayName: "Player One",
    closedVotes,
    existingReceipt,
  });
}

function acceptedGame(result: ReturnType<typeof runCommand>): Game {
  if (result.state !== "accepted" || result.game === null) {
    throw new Error(`Expected accepted Game, got ${result.state}`);
  }
  return result.game;
}

function voteFor(playerSessionId: string, game: Game, positionMilli: number, updatedAt: number) {
  if (game.status !== "in-game" || game.phase !== "vote") {
    throw new Error("Expected vote-phase Game");
  }
  return VoteSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    playerSessionId,
    gameId: game.id,
    votingWindowId: game.votingWindowId,
    expectedGameRevision: game.revision,
    expectedPhase: "vote",
    positionMilli,
    commandId: nextCommandId(),
    submittedAt: resolvedAt(updatedAt),
    updatedAt: resolvedAt(updatedAt),
    expiresAt: null,
    purgeAt: game.purgeAt,
  });
}

describe("exact vote math and ballot updates", () => {
  test("converts endpoints and preserves exact non-tie results that display near 0.5", () => {
    expect(normalizedToPositionMilli(0)).toBe(0);
    expect(normalizedToPositionMilli(0.5)).toBe(500);
    expect(normalizedToPositionMilli(1)).toBe(1_000);
    expect(positionMilliToNormalized(750)).toBe(0.75);
    expect(aggregateVotePositions([])).toEqual({
      receivedBallotCount: 0,
      sumPositionMilli: 0,
      leftScore: null,
      rightScore: null,
      outcome: "no-contest",
    });
    expect(aggregateVotePositions([0, 500, 1_000])).toMatchObject({
      sumPositionMilli: 1_500,
      outcome: "tie",
      leftScore: { numerator: 1_500, denominator: 3_000 },
      rightScore: { numerator: 1_500, denominator: 3_000 },
    });
    expect(aggregateVotePositions([499, 500])).toMatchObject({
      sumPositionMilli: 999,
      outcome: "left",
      leftScore: { numerator: 1_001, denominator: 2_000 },
    });
    expect(() => aggregateVotePositions([1_001])).toThrow();
  });

  test("edits one open ballot idempotently and locks the closed window", () => {
    const first = voteFor(AUDIENCE_SESSION_ID, makeVoteGame(), 500, 120_000);
    expect(upsertOpenVote(null, first, true)).toEqual(first);
    expect(upsertOpenVote(first, first, true)).toEqual(first);
    expect(() => upsertOpenVote(first, first, false)).toThrow("closed");
  });
});

describe("role allocation", () => {
  test("offers audience after the right-slot race and enforces the 8-player cap", () => {
    const pending = makePendingGame();
    expect(assignPendingParticipant(pending, RIGHT_SESSION_ID, "performer")).toMatchObject({
      state: "assigned",
      performerSide: "right",
    });
    const filledRight = makePendingGame({
      rightPerformerSessionId: RIGHT_SESSION_ID,
      participantCount: 2,
    });
    expect(assignPendingParticipant(filledRight, AUDIENCE_SESSION_ID, "performer")).toEqual({
      state: "rejected",
      reason: "audience-offer-required",
    });
    expect(assignPendingParticipant(filledRight, AUDIENCE_SESSION_ID, "audience")).toMatchObject({
      state: "assigned",
      role: "audience",
    });
    const full = makePendingGame({
      rightPerformerSessionId: RIGHT_SESSION_ID,
      participantCount: 8,
      audienceCount: 6,
    });
    expect(assignPendingParticipant(full, AUDIENCE_SESSION_ID, "audience")).toEqual({
      state: "rejected",
      reason: "capacity-reached",
    });
  });
});

describe("authoritative Game reducer", () => {
  test("rejects pending-room admission at the authoritative sixty-second deadline", () => {
    const game = acceptedGame(
      runCommand(null, makeGameCommand("create-game", null, 1, { catalogVersion: 1 }), 1),
    );
    const lateJoin = makeGameCommand(
      "join-as-performer",
      game,
      game.pendingEndsAt.epochMilliseconds,
      {},
      { actorSessionId: RIGHT_SESSION_ID },
    );
    expect(runCommand(game, lateJoin, game.pendingEndsAt.epochMilliseconds)).toMatchObject({
      state: "rejected",
      receipt: { code: "expired-game" },
    });

    const lateLeave = makeGameCommand("leave-game", game, game.pendingEndsAt.epochMilliseconds, {});
    expect(runCommand(game, lateLeave, game.pendingEndsAt.epochMilliseconds)).toMatchObject({
      state: "accepted",
      game: { endReason: "creator-left", expiresAt: game.pendingEndsAt },
    });

    const lateAbort = makeGameCommand("abort-game", game, game.pendingEndsAt.epochMilliseconds, {
      participantSessionId: LEFT_SESSION_ID,
      reason: "pending-expired",
      votingWindowId: null,
    });
    expect(runCommand(game, lateAbort, game.pendingEndsAt.epochMilliseconds)).toMatchObject({
      state: "accepted",
      game: { endReason: "pending-expired", expiresAt: game.pendingEndsAt },
    });

    const earlyAbort = makeGameCommand("abort-game", game, 59_999, {
      participantSessionId: LEFT_SESSION_ID,
      reason: "pending-expired",
      votingWindowId: null,
    });
    expect(runCommand(game, earlyAbort, 59_999)).toMatchObject({
      state: "rejected",
      receipt: { code: "wrong-status" },
    });
  });

  test("runs the fixed lobby-to-report-to-lobby sequence", () => {
    const create = makeGameCommand("create-game", null, 1, { catalogVersion: 1 });
    const createResult = runCommand(null, create, 1);
    let game = acceptedGame(createResult);
    expect(game).toMatchObject({ status: "pending", revision: 0, participantCount: 1 });

    const duplicate = runCommand(game, create, 2, [], createResult.receipt);
    expect(duplicate.state).toBe("accepted");
    expect(Number(duplicate.game?.revision)).toBe(0);

    const joinRight = makeGameCommand(
      "join-as-performer",
      game,
      2,
      {},
      { actorSessionId: RIGHT_SESSION_ID },
    );
    game = acceptedGame(runCommand(game, joinRight, 2));
    expect(game).toMatchObject({ rightPerformerSessionId: RIGHT_SESSION_ID, revision: 1 });

    const joinAudience = makeGameCommand(
      "join-as-audience",
      game,
      3,
      {
        audienceOfferCommandId: nextCommandId(),
      },
      { actorSessionId: AUDIENCE_SESSION_ID },
    );
    game = acceptedGame(runCommand(game, joinAudience, 3));
    expect(game).toMatchObject({ participantCount: 3, audienceCount: 1, revision: 2 });

    const start = makeGameCommand("start-loading", game, 1_000, {
      matchupSnapshot: makeRevealSnapshot(),
    });
    game = acceptedGame(runCommand(game, start, 1_000));
    expect(game).toMatchObject({ status: "loading", revision: 3 });
    if (game.status !== "loading") throw new Error("Expected loading");
    expect(
      game.preparationEndsAt.epochMilliseconds - game.preparationStartedAt.epochMilliseconds,
    ).toBe(5_000);

    const beginReveal = makeGameCommand("begin-reveal", game, 6_000, {});
    game = acceptedGame(runCommand(game, beginReveal, 6_000));
    expect(game).toMatchObject({ status: "in-game", phase: "reveal", revision: 4 });

    const stale = makeGameCommand(
      "advance-timed-phase",
      game,
      14_000,
      { nextPhase: "snap-left" },
      { expectedGameRevision: 3 },
    );
    const staleResult = runCommand(game, stale, 14_000);
    expect(staleResult).toMatchObject({
      state: "rejected",
      receipt: { code: "stale-revision" },
      game: { revision: 4, phase: "reveal" },
    });

    const early = makeGameCommand("advance-timed-phase", game, 13_999, {
      nextPhase: "snap-left",
    });
    expect(runCommand(game, early, 13_999)).toMatchObject({
      state: "rejected",
      receipt: { code: "wrong-phase" },
    });

    const wrongRole = makeGameCommand(
      "advance-timed-phase",
      game,
      14_000,
      { nextPhase: "snap-left" },
      { actorSessionId: RIGHT_SESSION_ID },
    );
    expect(runCommand(game, wrongRole, 14_000)).toMatchObject({
      state: "rejected",
      receipt: { code: "wrong-role" },
    });

    const timedEdges = [
      [14_000, "snap-left"],
      [44_000, "intermission"],
      [49_000, "snap-right"],
      [79_000, "comeback"],
    ] as const;
    for (const [atMilliseconds, nextPhase] of timedEdges) {
      const command = makeGameCommand("advance-timed-phase", game, atMilliseconds, {
        nextPhase,
      });
      game = acceptedGame(runCommand(game, command, atMilliseconds));
      if (game.status !== "in-game") throw new Error("Expected in-game");
      expect(game.phase).toBe(nextPhase);
      expect(game.phaseEndsAt.epochMilliseconds - game.phaseStartedAt.epochMilliseconds).toBe(
        PHASE_DURATION_MS[nextPhase],
      );
    }

    const beginVote = makeGameCommand("begin-vote", game, 109_000, {
      votingWindowId: VOTING_WINDOW_ID,
    });
    game = acceptedGame(runCommand(game, beginVote, 109_000));
    expect(game).toMatchObject({ phase: "vote", revision: 9 });
    if (game.status !== "in-game" || game.phase !== "vote") {
      throw new Error("Expected vote phase");
    }
    expect(game.phaseEndsAt.epochMilliseconds - game.phaseStartedAt.epochMilliseconds).toBe(20_000);

    const vote = voteFor(AUDIENCE_SESSION_ID, game, 499, 120_000);
    const close = makeGameCommand("close-vote-and-publish-report", game, 129_000, {
      votingWindowId: VOTING_WINDOW_ID,
      eligibleAudienceCount: 1,
      connectedAudienceCount: 1,
    });
    const closeResult = runCommand(game, close, 129_000, [vote]);
    game = acceptedGame(closeResult);
    expect(game).toMatchObject({
      phase: "report",
      revision: 10,
      report: {
        sumPositionMilli: 499,
        outcome: "left",
        leftScore: { numerator: 501, denominator: 1_000 },
      },
    });
    if (game.status !== "in-game" || game.phase !== "report") {
      throw new Error("Expected report phase");
    }
    expect(game.phaseEndsAt.epochMilliseconds - game.phaseStartedAt.epochMilliseconds).toBe(12_000);

    const returnCommand = makeGameCommand("return-to-lobby", game, 141_000, {});
    game = acceptedGame(runCommand(game, returnCommand, 141_000));
    expect(game).toMatchObject({
      revision: 11,
      endReason: "completed",
      endedAt: resolvedAt(141_000),
      returnToLobbyAt: resolvedAt(141_000),
      expiresAt: resolvedAt(141_000),
      purgeAt: resolvedAt(141_000 + PURGE_DELAY_MS),
    });

    const late = makeGameCommand("return-to-lobby", game, 141_001, {});
    expect(runCommand(game, late, 141_001)).toMatchObject({
      state: "rejected",
      receipt: { code: "expired-game" },
    });
  });

  test("publishes no-contest after a disconnect abort", () => {
    let game = makePendingGame({
      rightPerformerSessionId: RIGHT_SESSION_ID,
      participantCount: 2,
    });
    const start = makeGameCommand("start-loading", game, 1_000, {
      matchupSnapshot: makeRevealSnapshot(),
    });
    game = acceptedGame(runCommand(game, start, 1_000));
    const abort = makeGameCommand("abort-game", game, 21_000, {
      participantSessionId: RIGHT_SESSION_ID,
      reason: "disconnect-grace-expired",
      votingWindowId: VOTING_WINDOW_ID,
    });
    game = acceptedGame(runCommand(game, abort, 21_000));
    expect(game).toMatchObject({
      status: "in-game",
      phase: "report",
      report: {
        outcome: "no-contest",
        receivedBallotCount: 0,
        leftScore: null,
        rightScore: null,
      },
    });
  });
});

describe("exact receipt-driven outbox settlement", () => {
  test("settles and removes only the matching acknowledged command", () => {
    const command = CommandSchema.parse(
      makeGameCommand("create-game", null, 1, { catalogVersion: 1 }),
    );
    const unrelated = CommandSchema.parse({
      ...makeGameCommand("create-game", null, 2, { catalogVersion: 1 }),
      gameId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab",
      targetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab",
    });
    const namespace = {
      namespaceKey: `${AUTH_UID}:${WORLD_ID}:${LEFT_SESSION_ID}:${GAME_ID}`,
      authUid: AUTH_UID,
      worldId: WORLD_ID,
      playerSessionId: LEFT_SESSION_ID,
      gameId: GAME_ID,
    };
    const queued = OutboxEntrySchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      ...namespace,
      command,
      orderingEpochMilliseconds: 1,
      attemptCount: 0,
      nextAttemptAt: null,
      lastError: null,
      status: "queued",
      receipt: null,
    });
    const unrelatedQueued = OutboxEntrySchema.parse({
      ...queued,
      namespaceKey: `${AUTH_UID}:${WORLD_ID}:${LEFT_SESSION_ID}:${unrelated.gameId}`,
      gameId: unrelated.gameId,
      command: unrelated,
      orderingEpochMilliseconds: 2,
    });
    const receipt = AcceptedCommandReceiptSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      commandId: command.commandId,
      actorSessionId: command.actorSessionId,
      targetType: command.targetType,
      targetId: command.targetId,
      commandKind: command.kind,
      payloadHash: command.payloadHash,
      acceptedRevision: 0,
      outcome: "accepted",
      acceptedAt: resolvedAt(1),
      expiresAt: command.expiresAt,
      purgeAt: command.purgeAt,
    });
    const acknowledged = settleOutboxWithReceipt(queued, receipt);
    expect(acknowledged.status).toBe("acknowledged");
    expect(removeExactlyAcknowledgedOutboxEntry([acknowledged, unrelatedQueued], receipt)).toEqual([
      unrelatedQueued,
    ]);
    expect(() => removeExactlyAcknowledgedOutboxEntry([queued, unrelatedQueued], receipt)).toThrow(
      "Exact immutable receipt",
    );
  });
});
