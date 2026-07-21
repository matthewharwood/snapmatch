import {
  type Avatar,
  AvatarSnapshotSchema,
  MVP_CATALOG_FIXTURE,
  type Prompt,
  PromptSnapshotSchema,
  type Stage,
  StageSnapshotSchema,
} from "./catalog";
import {
  type Game,
  GameSchema,
  MEDIA_POLICY_BY_PHASE,
  type RevealSnapshot,
  RevealSnapshotSchema,
} from "./domain";
import {
  CURRENT_SCHEMA_VERSION,
  GameIdSchema,
  PlayerSessionIdSchema,
  PURGE_DELAY_MS,
  ResolvedTimestampSchema,
  VotingWindowIdSchema,
  WorldIdSchema,
} from "./primitives";

export const LEFT_SESSION_ID = PlayerSessionIdSchema.parse("11111111-1111-4111-8111-111111111111");
export const RIGHT_SESSION_ID = PlayerSessionIdSchema.parse("22222222-2222-4222-8222-222222222222");
export const AUDIENCE_SESSION_ID = PlayerSessionIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
export const GAME_ID = GameIdSchema.parse("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
export const VOTING_WINDOW_ID = VotingWindowIdSchema.parse("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
export const WORLD_ID = WorldIdSchema.parse("main");

export function resolvedAt(epochMilliseconds: number) {
  return ResolvedTimestampSchema.parse({
    state: "resolved",
    epochMilliseconds,
  });
}

function requiredFixture<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Missing ${label} in MVP catalog fixture`);
  }
  return value;
}

function avatarSnapshot(avatar: Avatar) {
  return AvatarSnapshotSchema.parse({
    id: avatar.id,
    version: avatar.version,
    displayName: avatar.displayName,
    description: avatar.description,
    portraitAsset: avatar.portraitAsset,
    fullBodyAsset: avatar.fullBodyAsset,
    staticAsset: avatar.staticAsset,
    accessibilityLabel: avatar.accessibilityLabel,
  });
}

function stageSnapshot(stage: Stage) {
  return StageSnapshotSchema.parse({
    id: stage.id,
    version: stage.version,
    displayName: stage.displayName,
    description: stage.description,
    sceneAsset: stage.sceneAsset,
    backgroundAsset: stage.backgroundAsset,
    accessibilityLabel: stage.accessibilityLabel,
  });
}

function promptSnapshot(prompt: Prompt) {
  return PromptSnapshotSchema.parse({
    id: prompt.id,
    version: prompt.version,
    locale: prompt.locale,
    text: prompt.text,
    category: prompt.category,
    target: prompt.target,
    safetyTier: prompt.safetyTier,
    moderationTags: prompt.moderationTags,
  });
}

export function makeRevealSnapshot(): RevealSnapshot {
  const leftAvatar = requiredFixture(MVP_CATALOG_FIXTURE.avatars[0], "left avatar");
  const rightAvatar = requiredFixture(MVP_CATALOG_FIXTURE.avatars[1], "right avatar");
  const stage = requiredFixture(MVP_CATALOG_FIXTURE.stages[0], "stage");
  const prompt = requiredFixture(MVP_CATALOG_FIXTURE.prompts[0], "prompt");
  return RevealSnapshotSchema.parse({
    catalogVersion: MVP_CATALOG_FIXTURE.version,
    leftPlayer: {
      playerSessionId: LEFT_SESSION_ID,
      displayName: "Left Player",
    },
    rightPlayer: {
      playerSessionId: RIGHT_SESSION_ID,
      displayName: "Right Player",
    },
    leftAvatar: avatarSnapshot(leftAvatar),
    rightAvatar: avatarSnapshot(rightAvatar),
    stage: stageSnapshot(stage),
    prompt: promptSnapshot(prompt),
  });
}

export function makePendingGame(overrides: Record<string, unknown> = {}): Game {
  return GameSchema.parse({
    id: GAME_ID,
    worldId: WORLD_ID,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    revision: 0,
    createdBySessionId: LEFT_SESSION_ID,
    coordinatorSessionId: LEFT_SESSION_ID,
    leftPerformerSessionId: LEFT_SESSION_ID,
    rightPerformerSessionId: null,
    participantCount: 1,
    audienceCount: 0,
    catalogVersion: MVP_CATALOG_FIXTURE.version,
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
    createdAt: resolvedAt(0),
    pendingEndsAt: resolvedAt(60_000),
    updatedAt: resolvedAt(0),
    endedAt: null,
    returnToLobbyAt: null,
    expiresAt: null,
    purgeAt: resolvedAt(60_000 + PURGE_DELAY_MS),
    endReason: null,
    lastAcceptedCommandId: null,
    ...overrides,
  });
}

export function makeVoteGame(overrides: Record<string, unknown> = {}): Game {
  return GameSchema.parse({
    ...makePendingGame(),
    revision: 7,
    rightPerformerSessionId: RIGHT_SESSION_ID,
    participantCount: 2,
    status: "in-game",
    phase: "vote",
    preparationStartedAt: resolvedAt(1_000),
    preparationEndsAt: resolvedAt(6_000),
    phaseStartedAt: resolvedAt(109_000),
    phaseEndsAt: resolvedAt(129_000),
    currentTurn: "none",
    rosterLockedAt: resolvedAt(1_000),
    matchupSnapshot: makeRevealSnapshot(),
    mediaPolicy: MEDIA_POLICY_BY_PHASE.vote,
    votingWindowId: VOTING_WINDOW_ID,
    report: null,
    updatedAt: resolvedAt(109_000),
    ...overrides,
  });
}
