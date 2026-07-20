import type { ResolvedTimestamp } from "@snapmatch/schemas";
import { ResolvedTimestampSchema } from "@snapmatch/schemas";
import { Timestamp } from "firebase/firestore";
import type * as z from "zod";

import {
  decodeNativeFirestoreTimestamp,
  encodeNativeFirestoreTimestamp,
} from "./firestore-timestamp";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Recursively remove Firebase SDK Timestamp instances from an ingress value. */
export function decodeFirestoreValue(value: unknown): unknown {
  if (value instanceof Timestamp) return decodeNativeFirestoreTimestamp(value);
  if (Array.isArray(value)) return value.map(decodeFirestoreValue);
  if (!isPlainRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [key, decodeFirestoreValue(nested)]),
  );
}

function isResolvedTimestamp(value: unknown): value is ResolvedTimestamp {
  return ResolvedTimestampSchema.safeParse(value).success;
}

/** Recursively encode SDK-free, resolved timestamps for a Firestore write. */
export function encodeFirestoreValue(value: unknown): unknown {
  if (isResolvedTimestamp(value)) return encodeNativeFirestoreTimestamp(value);
  if (Array.isArray(value)) return value.map(encodeFirestoreValue);
  if (!isPlainRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [key, encodeFirestoreValue(nested)]),
  );
}

/** Parse one server-confirmed Firestore document into an SDK-free domain value. */
export function decodeFirestoreDocument<S extends z.ZodType>(schema: S, raw: unknown): z.infer<S> {
  return schema.parse(decodeFirestoreValue(raw));
}

/** Encode a fully resolved domain value for a Firestore write. */
export function encodeFirestoreDocument<S extends z.ZodType>(
  schema: S,
  raw: unknown,
): Record<string, unknown> {
  const parsed = schema.parse(raw);
  const encoded = encodeFirestoreValue(parsed);
  if (!isPlainRecord(encoded)) {
    throw new TypeError("Firestore document schemas must produce a plain object");
  }
  return encoded;
}
