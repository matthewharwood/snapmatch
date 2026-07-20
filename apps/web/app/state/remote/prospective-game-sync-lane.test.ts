import { describe, expect, test } from "bun:test";
import {
  ActiveSessionPointerSchema,
  buildReplicaNamespaceKey,
  type Command,
  CommandSchema,
  CURRENT_SCHEMA_VERSION,
  FirebaseAuthUidSchema,
  GameIdSchema,
  type OutboxEntry,
  OutboxEntrySchema,
  PlayerSessionIdSchema,
  type ReplicaNamespace,
  ReplicaNamespaceSchema,
  ResolvedTimestampSchema,
  WorldIdSchema,
} from "@snapmatch/schemas";

import { DurableNamespaceStateSchema } from "../storage-schema";
import {
  createProspectiveGameSyncLane,
  selectProspectiveGameNamespaces,
} from "./prospective-game-sync-lane";

const AUTH_UID = FirebaseAuthUidSchema.parse("anonymous-auth-uid-000001");
const WORLD_ID = WorldIdSchema.parse("main");
const SESSION_ID = PlayerSessionIdSchema.parse("11111111-1111-4111-8111-111111111111");
const OTHER_SESSION_ID = PlayerSessionIdSchema.parse("22222222-2222-4222-8222-222222222222");
const CREATE_GAME_ID = GameIdSchema.parse("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
const PERFORMER_GAME_ID = GameIdSchema.parse("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
const AUDIENCE_GAME_ID = GameIdSchema.parse("cccccccc-cccc-4ccc-8ccc-cccccccccccc");
const TERMINAL_GAME_ID = GameIdSchema.parse("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
const CREATE_COMMAND_ID = "10000000-0000-4000-8000-000000000001";
const PERFORMER_COMMAND_ID = "20000000-0000-4000-8000-000000000002";
const AUDIENCE_COMMAND_ID = "30000000-0000-4000-8000-000000000003";
const AUDIENCE_OFFER_COMMAND_ID = "40000000-0000-4000-8000-000000000004";
const TERMINAL_COMMAND_ID = "60000000-0000-4000-8000-000000000006";
const HASH = "0".repeat(64);

type EstablishmentKind = "create-game" | "join-as-performer" | "join-as-audience";

function at(epochMilliseconds: number) {
  return ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });
}

function namespace(
  gameId: NonNullable<ReplicaNamespace["gameId"]>,
  playerSessionId: ReplicaNamespace["playerSessionId"] = SESSION_ID,
): ReplicaNamespace {
  const identity = {
    authUid: AUTH_UID,
    worldId: WORLD_ID,
    playerSessionId,
    gameId,
  };
  return ReplicaNamespaceSchema.parse({
    ...identity,
    namespaceKey: buildReplicaNamespaceKey(identity),
  });
}

function lobbyPointer(gameId: NonNullable<ReplicaNamespace["gameId"]> | null = null) {
  const identity = {
    authUid: AUTH_UID,
    worldId: WORLD_ID,
    playerSessionId: SESSION_ID,
    gameId,
  };
  return ActiveSessionPointerSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ...identity,
    namespaceKey: buildReplicaNamespaceKey(identity),
    tabClaimIdHash: "a".repeat(64),
    claimedAt: at(1_000),
    updatedAt: at(2_000),
  });
}

function command(
  kind: EstablishmentKind,
  gameId: NonNullable<ReplicaNamespace["gameId"]>,
  commandId: string,
  playerSessionId: ReplicaNamespace["playerSessionId"] = SESSION_ID,
): Command {
  const expectedGameRevision = kind === "create-game" ? null : 2;
  let payload: Record<string, number | string> = {};
  if (kind === "create-game") {
    payload = { catalogVersion: 1 };
  } else if (kind === "join-as-audience") {
    payload = { audienceOfferCommandId: AUDIENCE_OFFER_COMMAND_ID };
  }
  return CommandSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId,
    actorSessionId: playerSessionId,
    worldId: "main",
    targetType: "game",
    targetId: gameId,
    gameId,
    expectedGameRevision,
    expectedGameStatus: kind === "create-game" ? null : "pending",
    expectedGamePhase: null,
    payloadHash: HASH,
    clientCreatedAt: at(1_000),
    submittedAt: { state: "pending", localEstimateEpochMilliseconds: 1_000 },
    notAfter: at(61_000),
    expiresAt: at(61_000),
    purgeAt: at(3_661_000),
    kind,
    payload,
  });
}

function queuedEntry(
  kind: EstablishmentKind,
  gameId: NonNullable<ReplicaNamespace["gameId"]>,
  commandId: string,
  orderingEpochMilliseconds: number,
  playerSessionId: ReplicaNamespace["playerSessionId"] = SESSION_ID,
): OutboxEntry {
  const owningNamespace = namespace(gameId, playerSessionId);
  return OutboxEntrySchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ...owningNamespace,
    command: command(kind, gameId, commandId, playerSessionId),
    orderingEpochMilliseconds,
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    status: "queued",
    receipt: null,
  });
}

function acknowledgedEntry(entry: OutboxEntry): OutboxEntry {
  return OutboxEntrySchema.parse({
    ...entry,
    status: "acknowledged",
    receipt: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      commandId: entry.command.commandId,
      actorSessionId: entry.command.actorSessionId,
      targetType: entry.command.targetType,
      targetId: entry.command.targetId,
      commandKind: entry.command.kind,
      payloadHash: entry.command.payloadHash,
      acceptedRevision: entry.command.expectedGameRevision ?? 0,
      expiresAt: entry.command.expiresAt,
      purgeAt: entry.command.purgeAt,
      outcome: "accepted",
      acceptedAt: at(3_000),
    },
  });
}

function state(owningNamespace: ReplicaNamespace, outbox: OutboxEntry[]) {
  return DurableNamespaceStateSchema.parse({
    namespaceKey: owningNamespace.namespaceKey,
    replicaRecords: [],
    outbox,
    projectionCheckpoint: null,
    syncCheckpoint: null,
    receipts: [],
    tombstones: [],
    quarantine: [],
    recovery: [],
  });
}

describe("prospective Game sync lane", () => {
  test("selects only this lobby session's pending create and join namespaces in outbox order", () => {
    const create = queuedEntry("create-game", CREATE_GAME_ID, CREATE_COMMAND_ID, 3_000);
    const performer = queuedEntry(
      "join-as-performer",
      PERFORMER_GAME_ID,
      PERFORMER_COMMAND_ID,
      1_000,
    );
    const audience = queuedEntry("join-as-audience", AUDIENCE_GAME_ID, AUDIENCE_COMMAND_ID, 2_000);
    const terminal = acknowledgedEntry(
      queuedEntry("join-as-performer", TERMINAL_GAME_ID, TERMINAL_COMMAND_ID, 250),
    );
    const foreign = queuedEntry(
      "join-as-performer",
      CREATE_GAME_ID,
      "50000000-0000-4000-8000-000000000005",
      500,
      OTHER_SESSION_ID,
    );

    expect(
      selectProspectiveGameNamespaces(lobbyPointer(), [
        create,
        performer,
        audience,
        terminal,
        foreign,
      ]).map((candidate) => candidate.gameId),
    ).toEqual([PERFORMER_GAME_ID, AUDIENCE_GAME_ID, CREATE_GAME_ID]);
    expect(selectProspectiveGameNamespaces(lobbyPointer(CREATE_GAME_ID), [performer])).toEqual([]);
  });

  test("sends one durable establishment namespace at a time and advances only after an exact receipt", async () => {
    const createNamespace = namespace(CREATE_GAME_ID);
    const performerNamespace = namespace(PERFORMER_GAME_ID);
    const create = queuedEntry("create-game", CREATE_GAME_ID, CREATE_COMMAND_ID, 1_000);
    const performer = queuedEntry(
      "join-as-performer",
      PERFORMER_GAME_ID,
      PERFORMER_COMMAND_ID,
      2_000,
    );
    const pendingByNamespace = new Map([
      [createNamespace.namespaceKey, create],
      [performerNamespace.namespaceKey, performer],
    ]);
    const events: string[] = [];
    const lane = createProspectiveGameSyncLane({
      async start(next) {
        events.push(`start:${next.gameId}`);
        const entry = pendingByNamespace.get(next.namespaceKey);
        if (entry !== undefined) events.push(`send:${entry.command.kind}`);
      },
      async stop() {
        events.push("stop");
      },
      wake() {
        events.push("wake");
      },
    });

    await lane.resume();
    await lane.offer(createNamespace);
    await lane.offer(performerNamespace);
    expect(events).toEqual([`start:${CREATE_GAME_ID}`, "send:create-game"]);

    await lane.observeState(state(createNamespace, [create]));
    expect(events.at(-1)).toBe("wake");
    await lane.observeState(state(createNamespace, [acknowledgedEntry(create)]));
    expect(events.slice(-3)).toEqual([
      "stop",
      `start:${PERFORMER_GAME_ID}`,
      "send:join-as-performer",
    ]);

    await lane.observeState(state(performerNamespace, [acknowledgedEntry(performer)]));
    expect(events.at(-1)).toBe("stop");
  });

  test("hard-stops prospective observation before handing the namespace to the confirmed Game lane", async () => {
    const audienceNamespace = namespace(AUDIENCE_GAME_ID);
    const audience = queuedEntry("join-as-audience", AUDIENCE_GAME_ID, AUDIENCE_COMMAND_ID, 1_000);
    const events: string[] = [];
    const lane = createProspectiveGameSyncLane({
      async start(next) {
        events.push(`prospective-start:${next.gameId}`);
        events.push(`send:${audience.command.kind}`);
      },
      async stop() {
        events.push("prospective-stop");
      },
      wake() {
        events.push("prospective-wake");
      },
    });

    await lane.resume();
    await lane.offer(audienceNamespace);
    await lane.handoffToConfirmed(audienceNamespace, async (confirmed) => {
      events.push(`confirmed-start:${confirmed.gameId}`);
    });

    expect(events).toEqual([
      `prospective-start:${AUDIENCE_GAME_ID}`,
      "send:join-as-audience",
      "prospective-stop",
      `confirmed-start:${AUDIENCE_GAME_ID}`,
    ]);
  });
});
