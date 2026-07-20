import {
  decodeFirestoreTimestamp,
  encodeFirestoreTimestamp,
  type ResolvedTimestamp,
} from "@snapmatch/schemas";
import { Timestamp } from "firebase/firestore";

/** Convert a native Firestore Timestamp before any value enters IDB/Jotai. */
export function decodeNativeFirestoreTimestamp(value: unknown): ResolvedTimestamp {
  if (!(value instanceof Timestamp)) {
    throw new TypeError("Expected a resolved Firestore Timestamp");
  }
  return decodeFirestoreTimestamp({
    seconds: value.seconds,
    nanoseconds: value.nanoseconds,
  });
}

/** Convert the SDK-free durable representation at the Firebase write edge. */
export function encodeNativeFirestoreTimestamp(value: ResolvedTimestamp): Timestamp {
  const parts = encodeFirestoreTimestamp(value);
  return new Timestamp(parts.seconds, parts.nanoseconds);
}
