import { describe, expect, test } from "bun:test";
import { ResolvedTimestampSchema } from "@snapmatch/schemas";
import { Timestamp } from "firebase/firestore";

import {
  decodeNativeFirestoreTimestamp,
  encodeNativeFirestoreTimestamp,
} from "./firestore-timestamp";

describe("Firestore timestamp boundary", () => {
  test("round-trips a resolved millisecond timestamp", () => {
    const durable = ResolvedTimestampSchema.parse({
      state: "resolved",
      epochMilliseconds: 1_727_654_321_987,
    });

    const wire = encodeNativeFirestoreTimestamp(durable);

    expect(wire).toBeInstanceOf(Timestamp);
    expect(decodeNativeFirestoreTimestamp(wire)).toEqual(durable);
  });

  test("rejects unresolved or non-Timestamp ingress", () => {
    expect(() => decodeNativeFirestoreTimestamp(null)).toThrow(
      "Expected a resolved Firestore Timestamp",
    );
    expect(() => decodeNativeFirestoreTimestamp({ seconds: 1, nanoseconds: 0 })).toThrow(
      "Expected a resolved Firestore Timestamp",
    );
  });
});
