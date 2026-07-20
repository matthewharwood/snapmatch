import { describe, expect, test } from "bun:test";
import {
  CommandSchema,
  CURRENT_SCHEMA_VERSION,
  RemoteCommandSchema,
  ResolvedTimestampSchema,
} from "@snapmatch/schemas";
import { Timestamp } from "firebase/firestore";

import {
  commandDocumentPath,
  encodeRemoteCommandCreate,
  hasSameImmutableCommandIdentity,
} from "./snapmatch-command-transport";

const resolved = (epochMilliseconds: number) =>
  ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });

function makeCommand() {
  return CommandSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    commandId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    actorSessionId: "11111111-1111-4111-8111-111111111111",
    worldId: "main",
    targetType: "session",
    targetId: "11111111-1111-4111-8111-111111111111",
    gameId: null,
    expectedGameRevision: null,
    expectedGameStatus: null,
    expectedGamePhase: null,
    payloadHash: "a".repeat(64),
    clientCreatedAt: resolved(1_000),
    submittedAt: { state: "pending", localEstimateEpochMilliseconds: 1_100 },
    notAfter: resolved(61_000),
    expiresAt: resolved(61_000),
    purgeAt: resolved(3_661_000),
    kind: "create-session",
    payload: {
      displayName: "Player One",
      tabClaimIdHash: "b".repeat(64),
    },
  });
}

describe("Snapmatch command transport", () => {
  test("encodes resolved timestamps and replaces only submittedAt with a transform", () => {
    const encoded = encodeRemoteCommandCreate(makeCommand());
    expect(encoded.clientCreatedAt).toBeInstanceOf(Timestamp);
    expect(encoded.notAfter).toBeInstanceOf(Timestamp);
    expect(encoded.submittedAt).not.toEqual({
      state: "pending",
      localEstimateEpochMilliseconds: 1_100,
    });
  });

  test("matches a server-resolved retry by every other immutable field", () => {
    const local = makeCommand();
    const remote = RemoteCommandSchema.parse({ ...local, submittedAt: resolved(1_250) });
    expect(hasSameImmutableCommandIdentity(local, remote)).toBe(true);
    expect(
      hasSameImmutableCommandIdentity(local, {
        ...remote,
        payloadHash: "c".repeat(64),
      }),
    ).toBe(false);
  });

  test("routes session commands to the private session command collection", () => {
    expect(commandDocumentPath(makeCommand())).toBe(
      "worlds/main/sessionBindings/11111111-1111-4111-8111-111111111111/commands/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    );
  });
});
