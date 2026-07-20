import { describe, expect, test } from "bun:test";
import type { DocumentData, DocumentReference } from "firebase/firestore";

import {
  attemptImmutableCreate,
  type ImmutableCreateOperations,
  type ImmutableCreateOptions,
  ImmutableDocumentConflictError,
} from "./firestore-immutable";

type Identity = { id: string };

function options(): ImmutableCreateOptions<Identity> {
  return {
    reference: {
      path: "worlds/main/games/game/commands/command",
    } as DocumentReference<DocumentData>,
    encodedDocument: { id: "command" },
    decodeExisting(raw) {
      if (raw === null || typeof raw !== "object" || !("id" in raw)) {
        throw new TypeError("Unreadable command");
      }
      return { id: String(raw.id) };
    },
    hasSameIdentity: (existing) => existing.id === "command",
  };
}

function operations(input: {
  events: string[];
  createError?: Error;
  readError?: Error;
  existing?: unknown;
}): ImmutableCreateOperations {
  return {
    async create() {
      input.events.push("create");
      if (input.createError) throw input.createError;
    },
    async read() {
      input.events.push("read");
      if (input.readError) throw input.readError;
      return {
        exists: () => input.existing !== undefined,
        data: () => input.existing,
      };
    },
  };
}

describe("immutable Firestore create choreography", () => {
  test("creates first without reading a missing protected document", async () => {
    const events: string[] = [];

    await expect(attemptImmutableCreate(options(), operations({ events }))).resolves.toEqual({
      state: "created",
    });
    expect(events).toEqual(["create"]);
  });

  test("reads only after a failed create and accepts an exact idempotent retry", async () => {
    const events: string[] = [];
    const createError = new Error("already exists");

    await expect(
      attemptImmutableCreate(
        options(),
        operations({ events, createError, existing: { id: "command" } }),
      ),
    ).resolves.toEqual({ state: "already-exists", value: { id: "command" } });
    expect(events).toEqual(["create", "read"]);
  });

  test("rejects a readable document with a conflicting immutable identity", async () => {
    const events: string[] = [];

    await expect(
      attemptImmutableCreate(
        options(),
        operations({ events, createError: new Error("already exists"), existing: { id: "other" } }),
      ),
    ).rejects.toBeInstanceOf(ImmutableDocumentConflictError);
    expect(events).toEqual(["create", "read"]);
  });

  test("preserves the create failure when the follow-up is missing or unreadable", async () => {
    const missingError = new Error("create denied");
    await expect(
      attemptImmutableCreate(options(), operations({ events: [], createError: missingError })),
    ).rejects.toBe(missingError);

    const unreadableError = new Error("create denied");
    await expect(
      attemptImmutableCreate(
        options(),
        operations({
          events: [],
          createError: unreadableError,
          readError: new Error("read denied"),
        }),
      ),
    ).rejects.toBe(unreadableError);
  });
});
