import { describe, expect, test } from "bun:test";
import {
  AcceptedCommandReceiptSchema,
  ActiveSessionPointerSchema,
  CURRENT_SCHEMA_VERSION,
  settleOutboxWithReceipt,
} from "@snapmatch/schemas";

import { DurableNamespaceStateSchema } from "../storage-schema";
import { prepareGameCommand, waitForGameCommandSettlement } from "./snapmatch-game-command";

const AUTH_UID = "anonymous-auth-uid-game-command-0001";
const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const GAME_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const COMMAND_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function resolved(epochMilliseconds: number) {
  return { state: "resolved" as const, epochMilliseconds };
}

function pointer(gameId: string | null = null) {
  return ActiveSessionPointerSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    namespaceKey: `${AUTH_UID}:main:${SESSION_ID}:${gameId ?? "lobby"}`,
    authUid: AUTH_UID,
    worldId: "main",
    playerSessionId: SESSION_ID,
    gameId,
    tabClaimIdHash: "a".repeat(64),
    claimedAt: resolved(1_000),
    updatedAt: resolved(2_000),
  });
}

function emptyState(rawNamespaceKey: unknown) {
  const namespaceKey = DurableNamespaceStateSchema.shape.namespaceKey.parse(rawNamespaceKey);
  return DurableNamespaceStateSchema.parse({
    namespaceKey,
    replicaRecords: [],
    outbox: [],
    projectionCheckpoint: null,
    syncCheckpoint: null,
    receipts: [],
    tombstones: [],
    quarantine: [],
    recovery: [],
  });
}

function dependencies(uuids: string[]) {
  return {
    crypto: {
      randomUUID: () => {
        const next = uuids.shift();
        if (next === undefined) throw new Error("No deterministic UUID remains");
        return next;
      },
      sha256Hex: async () => "c".repeat(64),
    },
    nowEpochMilliseconds: () => 10_000,
    readState: async (namespaceKey: unknown) => emptyState(namespaceKey),
  };
}

describe("Game command application boundary", () => {
  test("generates a Game UUID and durable prospective outbox entry before transport", async () => {
    const prepared = await prepareGameCommand(
      pointer(),
      { kind: "create-game", catalogVersion: 1 },
      dependencies([GAME_ID, COMMAND_ID]),
    );

    expect(prepared.namespace).toMatchObject({ gameId: GAME_ID });
    expect(prepared.command).toMatchObject({
      commandId: COMMAND_ID,
      gameId: GAME_ID,
      kind: "create-game",
      expectedGameRevision: null,
      payload: { catalogVersion: 1 },
    });
    expect(prepared.persistence.entry.status).toBe("queued");
    expect(prepared.persistence.checkpoint.pendingCommandIds).toEqual([prepared.command.commandId]);
    expect(Number(prepared.persistence.entry.command.notAfter.epochMilliseconds)).toBe(70_000);
  });

  test("requires leave commands to target the confirmed active Game", async () => {
    await expect(
      prepareGameCommand(
        pointer(),
        { kind: "leave-game", gameId: GAME_ID, expectedGameRevision: 0 },
        dependencies([COMMAND_ID]),
      ),
    ).rejects.toThrow("confirmed active Game");
  });

  test("waits for the exact durable receipt before reporting command settlement", async () => {
    const owner = pointer();
    const prepared = await prepareGameCommand(
      owner,
      { kind: "create-game", catalogVersion: 1 },
      dependencies([GAME_ID, COMMAND_ID]),
    );
    const receipt = AcceptedCommandReceiptSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      commandId: prepared.command.commandId,
      actorSessionId: prepared.command.actorSessionId,
      targetType: prepared.command.targetType,
      targetId: prepared.command.targetId,
      commandKind: prepared.command.kind,
      payloadHash: prepared.command.payloadHash,
      acceptedRevision: 0,
      outcome: "accepted",
      acceptedAt: resolved(11_000),
      expiresAt: prepared.command.expiresAt,
      purgeAt: prepared.command.purgeAt,
    });
    const acknowledged = settleOutboxWithReceipt(prepared.persistence.entry, receipt);
    let reads = 0;

    const settlement = await waitForGameCommandSettlement(
      owner,
      prepared.command,
      {},
      {
        nowEpochMilliseconds: () => 11_000,
        wait: async () => {},
        readState: async (namespaceKey) => {
          reads += 1;
          return DurableNamespaceStateSchema.parse({
            ...emptyState(namespaceKey),
            outbox: [reads === 1 ? prepared.persistence.entry : acknowledged],
          });
        },
      },
    );

    expect(reads).toBe(2);
    expect(settlement).toEqual(acknowledged);
  });
});
