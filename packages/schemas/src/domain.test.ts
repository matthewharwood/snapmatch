import { describe, expect, test } from "bun:test";

import { MVP_CATALOG_FIXTURE } from "./catalog";
import {
  DEFAULT_WORLD,
  DisplayNameSchema,
  GameSchema,
  LOADING_MEDIA_POLICY,
  MAX_GAME_PARTICIPANTS,
  MAX_MATCHMAKING_GAMES,
  MAX_MATCHMAKING_SEATS,
  MatchReportSchema,
  MEDIA_POLICY_BY_PHASE,
  ParticipantSchema,
  PlayerSessionSchema,
  RevealSnapshotSchema,
  SessionBindingSchema,
  WorldSchema,
} from "./domain";
import { CURRENT_SCHEMA_VERSION, PURGE_DELAY_MS } from "./primitives";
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
} from "./test-fixtures";

describe("catalog and World contracts", () => {
  test("ships exactly the approved two-avatar, one-stage, one-prompt fixture", () => {
    expect(MVP_CATALOG_FIXTURE.avatars).toHaveLength(2);
    expect(MVP_CATALOG_FIXTURE.stages).toHaveLength(1);
    expect(MVP_CATALOG_FIXTURE.prompts).toHaveLength(1);
    expect(MVP_CATALOG_FIXTURE.prompts[0]?.text).toBe(
      "What would this player be hilariously useless at during a zombie apocalypse?",
    );
    expect(new Set(MVP_CATALOG_FIXTURE.avatars.map((avatar) => avatar.id)).size).toBe(2);
  });

  test("fixes the singleton World and rejects high-churn/unbounded additions", () => {
    expect(String(DEFAULT_WORLD.id)).toBe("main");
    expect(WorldSchema.safeParse({ ...DEFAULT_WORLD, id: "public" }).success).toBe(false);
    expect(WorldSchema.safeParse({ ...DEFAULT_WORLD, playerIds: [] }).success).toBe(false);
  });

  test("bounds the official matchmaking surface to eight rooms and sixty-four seats", () => {
    expect(MAX_MATCHMAKING_GAMES).toBe(8);
    expect(MAX_GAME_PARTICIPANTS).toBe(8);
    expect(MAX_MATCHMAKING_SEATS).toBe(64);
    expect(MAX_MATCHMAKING_SEATS).toBe(MAX_MATCHMAKING_GAMES * MAX_GAME_PARTICIPANTS);
  });
});

describe("display name and session identity", () => {
  test("normalizes NFC and counts extended grapheme clusters", () => {
    expect(DisplayNameSchema.parse("  e\u0301x  ")).toBe("éx");
    expect(DisplayNameSchema.parse("🇺🇸x")).toBe("🇺🇸x");
    expect(DisplayNameSchema.safeParse("🇺🇸").success).toBe(false);
  });

  test("rejects controls, formats, surrogates, separators, and markup delimiters", () => {
    for (const value of ["a\u0000b", "a\u200fb", "a\ud800b", "a\u2028b", "a<b"]) {
      expect(DisplayNameSchema.safeParse(value).success).toBe(false);
    }
  });

  test("keeps private Auth binding out of the public PlayerSession shape", () => {
    const expiresAt = resolvedAt(10_000);
    const binding = SessionBindingSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      playerSessionId: LEFT_SESSION_ID,
      authUid: "anonymous-auth-uid-1234567890",
      tabClaimIdHash: "a".repeat(64),
      createdAt: resolvedAt(0),
      expiresAt,
      purgeAt: resolvedAt(10_000 + PURGE_DELAY_MS),
    });
    expect(String(binding.playerSessionId)).toBe(String(LEFT_SESSION_ID));
    expect(
      SessionBindingSchema.safeParse({
        ...binding,
        purgeAt: resolvedAt(10_001 + PURGE_DELAY_MS),
      }).success,
    ).toBe(false);

    const lobby = {
      id: LEFT_SESSION_ID,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      displayName: "Player One",
      state: "lobby",
      currentGameId: null,
      gameRole: null,
      revision: 0,
      createdAt: resolvedAt(0),
      updatedAt: resolvedAt(1_000),
      lastSeenAt: resolvedAt(1_000),
      leaseExpiresAt: resolvedAt(91_000),
      expiresAt: null,
      purgeAt: resolvedAt(10_000 + PURGE_DELAY_MS),
      mediaReadiness: "permission-needed",
    };
    expect(PlayerSessionSchema.safeParse(lobby).success).toBe(true);
    expect(PlayerSessionSchema.safeParse({ ...lobby, purgeAt: resolvedAt(91_000) }).success).toBe(
      false,
    );
    expect(PlayerSessionSchema.safeParse({ ...lobby, authUid: binding.authUid }).success).toBe(
      false,
    );
    expect(
      PlayerSessionSchema.safeParse({
        ...lobby,
        state: "game",
        currentGameId: GAME_ID,
        gameRole: null,
      }).success,
    ).toBe(false);
  });
});

describe("participant, media, and Game invariants", () => {
  const participantBase = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    playerSessionId: AUDIENCE_SESSION_ID,
    displayNameSnapshot: "Audience One",
    joinedAt: resolvedAt(100),
    readyAt: null,
    rosterRevision: 2,
    mediaConsent: {
      camera: "denied",
      microphone: "denied",
      audienceReactionOptIn: false,
    },
    mediaReadiness: "denied",
    disconnectedAt: null,
    disconnectGraceEndsAt: null,
    expiresAt: null,
    purgeAt: resolvedAt(60_000 + PURGE_DELAY_MS),
  };

  test("represents frozen audience eligibility without making media consent a prerequisite", () => {
    expect(
      ParticipantSchema.parse({
        ...participantBase,
        role: "audience",
        performerSide: null,
        voteEligible: true,
        votingWindowId: VOTING_WINDOW_ID,
      }).voteEligible,
    ).toBe(true);
    expect(
      ParticipantSchema.safeParse({
        ...participantBase,
        role: "performer",
        performerSide: "left",
        voteEligible: true,
        votingWindowId: VOTING_WINDOW_ID,
      }).success,
    ).toBe(false);
  });

  test("enforces the exact disconnect grace and excludes native media objects", () => {
    const audience = {
      ...participantBase,
      role: "audience",
      performerSide: null,
      voteEligible: false,
      votingWindowId: null,
      disconnectedAt: resolvedAt(5_000),
      disconnectGraceEndsAt: resolvedAt(20_000),
    };
    expect(ParticipantSchema.safeParse(audience).success).toBe(true);
    expect(ParticipantSchema.safeParse({ ...audience, purgeAt: resolvedAt(20_000) }).success).toBe(
      false,
    );
    expect(
      ParticipantSchema.safeParse({
        ...audience,
        disconnectGraceEndsAt: resolvedAt(20_001),
      }).success,
    ).toBe(false);
    expect(ParticipantSchema.safeParse({ ...audience, mediaStream: {} }).success).toBe(false);
  });

  test("freezes two distinct performers and exact loading/media contracts", () => {
    const reveal = makeRevealSnapshot();
    const loading = GameSchema.parse({
      ...makePendingGame(),
      revision: 3,
      rightPerformerSessionId: RIGHT_SESSION_ID,
      participantCount: 2,
      status: "loading",
      preparationStartedAt: resolvedAt(1_000),
      preparationEndsAt: resolvedAt(6_000),
      rosterLockedAt: resolvedAt(1_000),
      matchupSnapshot: reveal,
      mediaPolicy: LOADING_MEDIA_POLICY,
    });
    expect(loading.status).toBe("loading");
    expect(
      GameSchema.safeParse({
        ...loading,
        preparationEndsAt: resolvedAt(6_001),
      }).success,
    ).toBe(false);
    expect(GameSchema.safeParse({ ...loading, participantCount: 9 }).success).toBe(false);
    expect(GameSchema.safeParse({ ...loading, pendingEndsAt: resolvedAt(60_001) }).success).toBe(
      false,
    );
    expect(
      GameSchema.safeParse({
        ...loading,
        mediaPolicy: MEDIA_POLICY_BY_PHASE.vote,
      }).success,
    ).toBe(false);
  });

  test("rejects reveal ambiguity and an invalid fixed phase duration", () => {
    const reveal = makeRevealSnapshot();
    expect(
      RevealSnapshotSchema.safeParse({
        ...reveal,
        rightAvatar: reveal.leftAvatar,
      }).success,
    ).toBe(false);
    const voteGame = makeVoteGame();
    expect(
      GameSchema.safeParse({
        ...voteGame,
        phaseEndsAt: resolvedAt(129_001),
      }).success,
    ).toBe(false);
  });
});

describe("exact MatchReport", () => {
  test("accepts an exact tie and rejects float or invented score fields", () => {
    const voteGame = makeVoteGame();
    if (voteGame.status !== "in-game" || voteGame.phase !== "vote") {
      throw new Error("Expected vote fixture");
    }
    const report = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      gameId: GAME_ID,
      closedGameRevision: 7,
      reportRevision: 8,
      votingWindowId: VOTING_WINDOW_ID,
      leftPerformer: {
        player: voteGame.matchupSnapshot.leftPlayer,
        avatar: voteGame.matchupSnapshot.leftAvatar,
      },
      rightPerformer: {
        player: voteGame.matchupSnapshot.rightPlayer,
        avatar: voteGame.matchupSnapshot.rightAvatar,
      },
      eligibleAudienceCount: 2,
      connectedAudienceCount: 2,
      receivedBallotCount: 2,
      sumPositionMilli: 1_000,
      leftScore: { numerator: 1_000, denominator: 2_000 },
      rightScore: { numerator: 1_000, denominator: 2_000 },
      outcome: "tie",
      winnerSessionId: null,
      calculatedAt: resolvedAt(129_000),
      publishedAt: resolvedAt(129_000),
      coordinatorSessionId: LEFT_SESSION_ID,
      commandId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      reportEndsAt: resolvedAt(141_000),
      returnToLobbyAt: resolvedAt(141_000),
      expiresAt: resolvedAt(141_000),
    };
    expect(MatchReportSchema.safeParse(report).success).toBe(true);
    expect(MatchReportSchema.safeParse({ ...report, normalizedMean: 0.5 }).success).toBe(false);
    expect(
      MatchReportSchema.safeParse({
        ...report,
        sumPositionMilli: 999,
        outcome: "tie",
      }).success,
    ).toBe(false);
  });
});
