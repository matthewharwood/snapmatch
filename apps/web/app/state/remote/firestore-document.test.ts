import { describe, expect, test } from "bun:test";
import { ResolvedTimestampSchema } from "@snapmatch/schemas";
import { Timestamp } from "firebase/firestore";
import * as z from "zod";

import { decodeFirestoreDocument, encodeFirestoreDocument } from "./firestore-document";

const ExampleDocumentSchema = z
  .object({
    schemaVersion: z.literal(1),
    createdAt: ResolvedTimestampSchema,
    nested: z.object({ deadlines: z.array(ResolvedTimestampSchema) }).strict(),
  })
  .strict();

const resolved = (epochMilliseconds: number) =>
  ResolvedTimestampSchema.parse({ state: "resolved", epochMilliseconds });

describe("Firestore document boundary", () => {
  test("decodes nested native timestamps before Zod parsing", () => {
    expect(
      decodeFirestoreDocument(ExampleDocumentSchema, {
        schemaVersion: 1,
        createdAt: Timestamp.fromMillis(1_000),
        nested: { deadlines: [Timestamp.fromMillis(2_000)] },
      }),
    ).toEqual({
      schemaVersion: 1,
      createdAt: resolved(1_000),
      nested: {
        deadlines: [resolved(2_000)],
      },
    });
  });

  test("encodes only schema-valid resolved timestamps", () => {
    const encoded = encodeFirestoreDocument(ExampleDocumentSchema, {
      schemaVersion: 1,
      createdAt: resolved(3_000),
      nested: {
        deadlines: [resolved(4_000)],
      },
    });

    expect(encoded).toEqual({
      schemaVersion: 1,
      createdAt: Timestamp.fromMillis(3_000),
      nested: { deadlines: [Timestamp.fromMillis(4_000)] },
    });
  });

  test("rejects unresolved committed timestamps", () => {
    expect(() =>
      encodeFirestoreDocument(ExampleDocumentSchema, {
        schemaVersion: 1,
        createdAt: {
          state: "pending",
          localEstimateEpochMilliseconds: 5_000,
        },
        nested: { deadlines: [] },
      }),
    ).toThrow();
  });
});
