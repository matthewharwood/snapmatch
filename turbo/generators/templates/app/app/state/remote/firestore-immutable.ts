import { type DocumentData, type DocumentReference, getDoc, setDoc } from "firebase/firestore";

export type ImmutableCreateResult<T> = { state: "created" } | { state: "already-exists"; value: T };

export class ImmutableDocumentConflictError extends Error {
  readonly path: string;

  constructor(path: string) {
    super(`Immutable Firestore document already exists with different content: ${path}`);
    this.name = "ImmutableDocumentConflictError";
    this.path = path;
  }
}

export type ImmutableCreateOptions<T> = {
  reference: DocumentReference<DocumentData>;
  encodedDocument: DocumentData;
  decodeExisting: (raw: unknown) => T;
  hasSameIdentity: (existing: T) => boolean;
};

export type ImmutableCreateOperations = {
  create: () => Promise<void>;
  read: () => Promise<{ exists: () => boolean; data: () => unknown }>;
};

export async function attemptImmutableCreate<T>(
  options: ImmutableCreateOptions<T>,
  operations: ImmutableCreateOperations,
): Promise<ImmutableCreateResult<T>> {
  let createError: unknown;
  try {
    await operations.create();
    return { state: "created" };
  } catch (error) {
    createError = error;
  }

  let snapshot: Awaited<ReturnType<ImmutableCreateOperations["read"]>>;
  try {
    snapshot = await operations.read();
  } catch {
    throw createError;
  }
  if (!snapshot.exists()) throw createError;

  let existing: T;
  try {
    existing = options.decodeExisting(snapshot.data());
  } catch {
    throw createError;
  }
  if (!options.hasSameIdentity(existing)) {
    throw new ImmutableDocumentConflictError(options.reference.path);
  }
  return { state: "already-exists", value: existing };
}

/**
 * Creates first because Security Rules may intentionally deny a missing-document
 * read. A failed create may read only the now-existing document to prove an
 * exact idempotent retry; an unreadable or missing document preserves the
 * original create error.
 */
export function createImmutableDocument<T>(
  options: ImmutableCreateOptions<T>,
): Promise<ImmutableCreateResult<T>> {
  return attemptImmutableCreate(options, {
    create: () => setDoc(options.reference, options.encodedDocument),
    read: () => getDoc(options.reference),
  });
}
