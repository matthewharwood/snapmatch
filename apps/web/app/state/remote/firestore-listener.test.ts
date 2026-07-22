import { describe, expect, test } from "bun:test";
import * as z from "zod";

import { decodeConfirmedCollectionSnapshot } from "./firestore-listener";

const ValueSchema = z.object({ id: z.string(), revision: z.number().int() });

function document(path: string, value: unknown) {
  return { ref: { path }, data: () => value };
}

describe("confirmed Firestore query snapshots", () => {
  test("replays every current document and removes paths absent from the confirmed snapshot", () => {
    const invalid: string[] = [];
    const confirmed = decodeConfirmedCollectionSnapshot(
      new Set(["items/removed", "items/current"]),
      [document("items/current", { id: "current", revision: 2 })],
      ValueSchema,
      (entry) => invalid.push(entry.path),
    );

    expect(confirmed.changes).toEqual([
      { kind: "delete", path: "items/removed" },
      {
        kind: "upsert",
        path: "items/current",
        value: { id: "current", revision: 2 },
      },
    ]);
    expect([...confirmed.paths]).toEqual(["items/current"]);
    expect(invalid).toEqual([]);
  });

  test("quarantines an invalid current document without treating it as deleted", () => {
    const invalid: string[] = [];
    const confirmed = decodeConfirmedCollectionSnapshot(
      new Set(["items/current"]),
      [document("items/current", { id: "current", revision: "invalid" })],
      ValueSchema,
      (entry) => invalid.push(entry.path),
    );

    expect(confirmed.changes).toEqual([]);
    expect([...confirmed.paths]).toEqual(["items/current"]);
    expect(invalid).toEqual(["items/current"]);
  });
});
