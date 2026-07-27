import { expect, test } from "bun:test";
import {
  ActiveSessionPointerSchema,
  CommittedReplicaRecordSchema,
  CURRENT_SCHEMA_VERSION,
  DEFAULT_WORLD,
  GameSchema,
  PlayerSessionSchema,
  PURGE_DELAY_MS,
} from "@snapmatch/schemas";
import { createStore } from "jotai";

import {
  activeGameAtom,
  activeSessionPointerAtom,
  activeWorldAtom,
  currentPlayerSessionAtom,
  gamePhaseAtom,
  gameStatusAtom,
  openPendingGamesAtom,
  ownsActiveProjection,
  participantRoleAtom,
  reconcileDurableProjectionAtom,
  remoteProjectionAtom,
  resetLocalProjectionAtom,
  selectOwnedSessionPointerRefresh,
  syncLifecycleAtom,
  syncSummaryAtom,
  uiClockEpochMillisecondsAtom,
} from "./atoms";
import { DurableNamespaceStateSchema } from "./storage-schema";

const EMPTY_NAMESPACE_STATE = DurableNamespaceStateSchema.parse({
  namespaceKey: "anonymous-auth-uid-000001:main:11111111-1111-4111-8111-111111111111:lobby",
  replicaRecords: [],
  outbox: [],
  projectionCheckpoint: null,
  syncCheckpoint: null,
  receipts: [],
  tombstones: [],
  quarantine: [],
  recovery: [],
});

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const GAME_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AUTH_UID = "anonymous-auth-uid-000001";
const NAMESPACE_KEY = `${AUTH_UID}:main:${SESSION_ID}:${GAME_ID}`;

function resolvedAt(epochMilliseconds: number) {
  return { state: "resolved" as const, epochMilliseconds };
}

const POINTER = ActiveSessionPointerSchema.parse({
  schemaVersion: CURRENT_SCHEMA_VERSION,
  namespaceKey: NAMESPACE_KEY,
  authUid: AUTH_UID,
  worldId: "main",
  playerSessionId: SESSION_ID,
  gameId: GAME_ID,
  tabClaimIdHash: "a".repeat(64),
  claimedAt: resolvedAt(0),
  updatedAt: resolvedAt(0),
});
const LOBBY_POINTER = ActiveSessionPointerSchema.parse({
  ...POINTER,
  namespaceKey: `${AUTH_UID}:main:${SESSION_ID}:lobby`,
  gameId: null,
});
const OWNED_REFRESHED_POINTER = ActiveSessionPointerSchema.parse({
  ...LOBBY_POINTER,
  namespaceKey: NAMESPACE_KEY,
  gameId: GAME_ID,
  updatedAt: resolvedAt(1_000),
});
const FOREIGN_POINTER = ActiveSessionPointerSchema.parse({
  ...LOBBY_POINTER,
  namespaceKey: "anonymous-auth-uid-000002:main:22222222-2222-4222-8222-222222222222:lobby",
  authUid: "anonymous-auth-uid-000002",
  playerSessionId: "22222222-2222-4222-8222-222222222222",
  tabClaimIdHash: "b".repeat(64),
  claimedAt: resolvedAt(2_000),
  updatedAt: resolvedAt(100_000),
});
const COLLIDING_FOREIGN_POINTER = ActiveSessionPointerSchema.parse({
  ...FOREIGN_POINTER,
  tabClaimIdHash: LOBBY_POINTER.tabClaimIdHash,
  claimedAt: LOBBY_POINTER.claimedAt,
  updatedAt: resolvedAt(200_000),
});
const NAMESPACE = {
  namespaceKey: POINTER.namespaceKey,
  authUid: POINTER.authUid,
  worldId: POINTER.worldId,
  playerSessionId: POINTER.playerSessionId,
  gameId: POINTER.gameId,
};

const PENDING_GAME = GameSchema.parse({
  id: GAME_ID,
  worldId: "main",
  schemaVersion: CURRENT_SCHEMA_VERSION,
  revision: 0,
  createdBySessionId: SESSION_ID,
  coordinatorSessionId: SESSION_ID,
  leftPerformerSessionId: SESSION_ID,
  rightPerformerSessionId: null,
  participantCount: 1,
  audienceCount: 0,
  catalogVersion: 1,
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
});

const PLAYER_SESSION = PlayerSessionSchema.parse({
  id: SESSION_ID,
  schemaVersion: CURRENT_SCHEMA_VERSION,
  displayName: "Left Player",
  createdAt: resolvedAt(0),
  updatedAt: resolvedAt(0),
  lastSeenAt: resolvedAt(0),
  leaseExpiresAt: resolvedAt(90_000),
  expiresAt: null,
  purgeAt: resolvedAt(24 * 60 * 60 * 1_000 + PURGE_DELAY_MS),
  revision: 1,
  mediaReadiness: "permission-needed",
  state: "game",
  currentGameId: GAME_ID,
  gameRole: "performer-left",
});

const PROJECTED_NAMESPACE_STATE = DurableNamespaceStateSchema.parse({
  ...EMPTY_NAMESPACE_STATE,
  namespaceKey: NAMESPACE_KEY,
  replicaRecords: [
    CommittedReplicaRecordSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      ...NAMESPACE,
      recordKey: "worlds/main",
      entityType: "world",
      entityId: "main",
      committedRevision: null,
      committedAt: DEFAULT_WORLD.updatedAt,
      expiresAt: null,
      value: DEFAULT_WORLD,
    }),
    CommittedReplicaRecordSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      ...NAMESPACE,
      recordKey: `worlds/main/players/${SESSION_ID}`,
      entityType: "player-session",
      entityId: SESSION_ID,
      committedRevision: PLAYER_SESSION.revision,
      committedAt: PLAYER_SESSION.updatedAt,
      expiresAt: null,
      value: PLAYER_SESSION,
    }),
    CommittedReplicaRecordSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      ...NAMESPACE,
      recordKey: `worlds/main/games/${GAME_ID}`,
      entityType: "game",
      entityId: GAME_ID,
      committedRevision: PENDING_GAME.revision,
      committedAt: PENDING_GAME.updatedAt,
      expiresAt: null,
      value: PENDING_GAME,
    }),
  ],
});

test("durable reconciliation replaces the projection and derives synced lifecycle", () => {
  const store = createStore();
  store.set(reconcileDurableProjectionAtom, EMPTY_NAMESPACE_STATE);
  expect(store.get(remoteProjectionAtom)).toEqual(EMPTY_NAMESPACE_STATE);
  expect(store.get(syncLifecycleAtom)).toEqual({ state: "synced" });
  expect(store.get(syncSummaryAtom)).toMatchObject({
    namespaceKey: EMPTY_NAMESPACE_STATE.namespaceKey,
    queued: 0,
    sending: 0,
    rejected: 0,
    deadLetter: 0,
  });
});

test("durable reconciliation rejects invalid boundary state", () => {
  const store = createStore();
  expect(() =>
    store.set(reconcileDurableProjectionAtom, {
      ...EMPTY_NAMESPACE_STATE,
      outbox: [{ status: "invented" }],
    }),
  ).toThrow();
  expect(store.get(remoteProjectionAtom)).toBeNull();
});

test("local projection reset never implies a remote deletion", () => {
  const store = createStore();
  store.set(reconcileDurableProjectionAtom, EMPTY_NAMESPACE_STATE);
  store.set(resetLocalProjectionAtom);
  expect(store.get(remoteProjectionAtom)).toBeNull();
  expect(store.get(syncLifecycleAtom)).toEqual({ state: "local-ready" });
});

test("replica invalidation never adopts a foreign browser-session pointer", () => {
  expect(selectOwnedSessionPointerRefresh(null, [FOREIGN_POINTER])).toBeNull();
  expect(
    selectOwnedSessionPointerRefresh(LOBBY_POINTER, [FOREIGN_POINTER, COLLIDING_FOREIGN_POINTER]),
  ).toBe(LOBBY_POINTER);
});

test("replica invalidation refreshes only the pointer already owned by this tab", () => {
  expect(
    selectOwnedSessionPointerRefresh(LOBBY_POINTER, [FOREIGN_POINTER, OWNED_REFRESHED_POINTER]),
  ).toBe(OWNED_REFRESHED_POINTER);
  expect(selectOwnedSessionPointerRefresh(OWNED_REFRESHED_POINTER, [LOBBY_POINTER])).toBe(
    OWNED_REFRESHED_POINTER,
  );
});

test("unconfirmed Game namespaces never replace the active lobby projection", () => {
  expect(ownsActiveProjection(LOBBY_POINTER, LOBBY_POINTER.namespaceKey)).toBe(true);
  expect(ownsActiveProjection(LOBBY_POINTER, NAMESPACE_KEY)).toBe(false);
  expect(ownsActiveProjection(null, NAMESPACE_KEY)).toBe(false);
});

test("domain atoms derive gameplay state only from the durable replica", () => {
  const store = createStore();
  store.set(activeSessionPointerAtom, POINTER);
  store.set(reconcileDurableProjectionAtom, PROJECTED_NAMESPACE_STATE);

  expect(store.get(activeWorldAtom)?.id).toBe(DEFAULT_WORLD.id);
  expect(store.get(currentPlayerSessionAtom)?.id).toBe(POINTER.playerSessionId);
  expect(store.get(activeGameAtom)?.id).toBe(PENDING_GAME.id);
  const openGames = store.get(openPendingGamesAtom);
  expect(openGames.map((game) => game.id)).toEqual([PENDING_GAME.id]);
  store.set(uiClockEpochMillisecondsAtom, 1_000);
  expect(store.get(openPendingGamesAtom)).toBe(openGames);
  store.set(uiClockEpochMillisecondsAtom, PENDING_GAME.pendingEndsAt.epochMilliseconds);
  expect(store.get(openPendingGamesAtom)).toEqual([]);
  store.set(uiClockEpochMillisecondsAtom, 1_000);
  store.set(reconcileDurableProjectionAtom, {
    ...PROJECTED_NAMESPACE_STATE,
    replicaRecords: PROJECTED_NAMESPACE_STATE.replicaRecords.map((record) =>
      record.entityType === "game"
        ? {
            ...record,
            value: {
              ...record.value,
              endedAt: resolvedAt(5_000),
              returnToLobbyAt: resolvedAt(5_000),
              expiresAt: resolvedAt(5_000),
              purgeAt: resolvedAt(3_605_000),
              endReason: "creator-left" as const,
            },
          }
        : record,
    ),
  });
  expect(store.get(openPendingGamesAtom)).toEqual([]);
  expect(store.get(gameStatusAtom)).toBe("pending");
  expect(store.get(gamePhaseAtom)).toBeNull();
  expect(store.get(participantRoleAtom)).toBe("performer-left");
});
