import {
  type Command,
  type CommandReceipt,
  CommandReceiptSchema,
  CommandSchema,
  gamePath,
  type RemoteCommand,
  RemoteCommandSchema,
  receiptPath,
  sessionBindingPath,
  sessionReceiptPath,
} from "@snapmatch/schemas";
import { doc, type Firestore, serverTimestamp, type Unsubscribe } from "firebase/firestore";

import { decodeFirestoreDocument, encodeFirestoreValue } from "./firestore-document";
import { createImmutableDocument, type ImmutableCreateResult } from "./firestore-immutable";
import { type SnapshotDiagnostics, subscribeConfirmedDocument } from "./firestore-listener";

function asDocument(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("A Firestore command must encode to a document object");
  }
  return Object.fromEntries(Object.entries(value));
}

/**
 * The immutable client identity excludes only submittedAt: the local pending
 * marker is replaced by the server's resolved request time at this boundary.
 */
export function hasSameImmutableCommandIdentity(rawLocal: unknown, rawRemote: unknown): boolean {
  const local = CommandSchema.parse(rawLocal);
  const remote = RemoteCommandSchema.parse(rawRemote);
  const { submittedAt: localSubmittedAt, ...localIdentity } = local;
  const { submittedAt: remoteSubmittedAt, ...remoteIdentity } = remote;
  void localSubmittedAt;
  void remoteSubmittedAt;
  return JSON.stringify(localIdentity) === JSON.stringify(remoteIdentity);
}

/** Convert a durable pending command into the exact Firestore create payload. */
export function encodeRemoteCommandCreate(rawCommand: unknown): Record<string, unknown> {
  const command = CommandSchema.parse(rawCommand);
  if (command.submittedAt.state !== "pending") {
    throw new TypeError("A new remote command must carry a pending submittedAt marker");
  }
  const encoded = asDocument(encodeFirestoreValue(command));
  return { ...encoded, submittedAt: serverTimestamp() };
}

export function commandDocumentPath(command: Command): string {
  return command.targetType === "session"
    ? `${sessionBindingPath(command.worldId, command.actorSessionId)}/commands/${command.commandId}`
    : `${gamePath(command.worldId, command.gameId)}/commands/${command.commandId}`;
}

export function ownReceiptDocumentPath(command: Command): string {
  return command.targetType === "session"
    ? sessionReceiptPath(command.worldId, command.actorSessionId, command.commandId)
    : receiptPath(command.worldId, command.gameId, command.commandId);
}

export function createRemoteCommand(
  firestore: Firestore,
  rawCommand: unknown,
): Promise<ImmutableCreateResult<RemoteCommand>> {
  const command = CommandSchema.parse(rawCommand);
  const reference = doc(firestore, commandDocumentPath(command));
  return createImmutableDocument({
    reference,
    encodedDocument: encodeRemoteCommandCreate(command),
    decodeExisting: (raw) => decodeFirestoreDocument(RemoteCommandSchema, raw),
    hasSameIdentity: (existing) => hasSameImmutableCommandIdentity(command, existing),
  });
}

export type ReceiptSubscriptionOptions = {
  onReceipt: (receipt: CommandReceipt) => void;
  onDiagnostics?: (metadata: SnapshotDiagnostics) => void;
  onError: (error: Error) => void;
};

/** Subscribe only to the issuing session's exact immutable receipt document. */
export function subscribeOwnCommandReceipt(
  firestore: Firestore,
  rawCommand: unknown,
  options: ReceiptSubscriptionOptions,
): Unsubscribe {
  const command = CommandSchema.parse(rawCommand);
  return subscribeConfirmedDocument(
    doc(firestore, ownReceiptDocumentPath(command)),
    CommandReceiptSchema,
    {
      onConfirmed: (event) => {
        if (event.kind === "delete") return;
        if (!hasSameReceiptIdentity(command, event.value)) {
          options.onError(new Error("Remote receipt does not match its immutable command"));
          return;
        }
        options.onReceipt(event.value);
      },
      ...(options.onDiagnostics ? { onDiagnostics: options.onDiagnostics } : {}),
      onError: options.onError,
    },
  );
}

export function hasSameReceiptIdentity(commandRaw: unknown, receiptRaw: unknown): boolean {
  const command = CommandSchema.parse(commandRaw);
  const receipt = CommandReceiptSchema.parse(receiptRaw);
  return (
    receipt.commandId === command.commandId &&
    receipt.actorSessionId === command.actorSessionId &&
    receipt.targetType === command.targetType &&
    receipt.targetId === command.targetId &&
    receipt.commandKind === command.kind &&
    receipt.payloadHash === command.payloadHash
  );
}
