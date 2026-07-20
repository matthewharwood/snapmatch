import {
  type DocumentData,
  type DocumentReference,
  onSnapshot,
  type Query,
  type Unsubscribe,
} from "firebase/firestore";
import type * as z from "zod";

import { decodeFirestoreDocument } from "./firestore-document";

export type ConfirmedDocumentEvent<T> =
  | { kind: "upsert"; path: string; value: T }
  | { kind: "delete"; path: string };

export type ConfirmedCollectionEvent<T> = {
  changes: readonly ConfirmedDocumentEvent<T>[];
};

export type SnapshotDiagnostics = {
  fromCache: boolean;
  hasPendingWrites: boolean;
};

export type InvalidFirestoreSnapshot = {
  path: string;
  raw: unknown;
  error: Error;
};

export type ConfirmedListenerOptions<T> = {
  onConfirmed: (event: T) => void;
  onDiagnostics?: (metadata: SnapshotDiagnostics) => void;
  onInvalid?: (invalid: InvalidFirestoreSnapshot) => void;
  onError: (error: Error) => void;
};

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function diagnostics(fromCache: boolean, hasPendingWrites: boolean): SnapshotDiagnostics {
  return { fromCache, hasPendingWrites };
}

/**
 * Delivers only server-confirmed document state. Cached or latency-compensated
 * snapshots are diagnostic signals and must never acknowledge an outbox item.
 */
export function subscribeConfirmedDocument<S extends z.ZodType>(
  reference: DocumentReference<DocumentData>,
  schema: S,
  options: ConfirmedListenerOptions<ConfirmedDocumentEvent<z.infer<S>>>,
): Unsubscribe {
  return onSnapshot(
    reference,
    { includeMetadataChanges: true },
    (snapshot) => {
      const metadata = diagnostics(snapshot.metadata.fromCache, snapshot.metadata.hasPendingWrites);
      options.onDiagnostics?.(metadata);
      if (metadata.fromCache || metadata.hasPendingWrites) return;
      if (!snapshot.exists()) {
        options.onConfirmed({ kind: "delete", path: snapshot.ref.path });
        return;
      }
      const raw = snapshot.data();
      try {
        options.onConfirmed({
          kind: "upsert",
          path: snapshot.ref.path,
          value: decodeFirestoreDocument(schema, raw),
        });
      } catch (error) {
        const invalid = { path: snapshot.ref.path, raw, error: asError(error) };
        if (options.onInvalid) options.onInvalid(invalid);
        else options.onError(invalid.error);
      }
    },
    options.onError,
  );
}

/**
 * Delivers a bounded query's server-confirmed changes. Query construction,
 * including a security-rules-compatible limit, remains repository-owned.
 */
export function subscribeConfirmedQuery<S extends z.ZodType>(
  query: Query<DocumentData>,
  schema: S,
  options: ConfirmedListenerOptions<ConfirmedCollectionEvent<z.infer<S>>>,
): Unsubscribe {
  return onSnapshot(
    query,
    { includeMetadataChanges: true },
    (snapshot) => {
      const metadata = diagnostics(snapshot.metadata.fromCache, snapshot.metadata.hasPendingWrites);
      options.onDiagnostics?.(metadata);
      if (metadata.fromCache || metadata.hasPendingWrites) return;
      const changes: ConfirmedDocumentEvent<z.infer<S>>[] = [];
      for (const change of snapshot.docChanges()) {
        if (change.type === "removed") {
          changes.push({ kind: "delete", path: change.doc.ref.path });
          continue;
        }
        const raw = change.doc.data();
        try {
          changes.push({
            kind: "upsert",
            path: change.doc.ref.path,
            value: decodeFirestoreDocument(schema, raw),
          });
        } catch (error) {
          const invalid = { path: change.doc.ref.path, raw, error: asError(error) };
          if (options.onInvalid) options.onInvalid(invalid);
          else options.onError(invalid.error);
        }
      }
      if (changes.length > 0) options.onConfirmed({ changes });
    },
    options.onError,
  );
}

export function stopListeners(listeners: Iterable<Unsubscribe>): void {
  for (const unsubscribe of listeners) unsubscribe();
}
