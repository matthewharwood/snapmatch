import { deleteDB } from "idb";

import { APP_DB_NAME, closeDB } from "./db";
import { cancelPendingWrites, clearReplicaNamespace, closeReplicaChannel } from "./persist";

/**
 * Forget one Auth/session/game namespace on this device only. This deliberately
 * does not emit a Firestore delete command.
 */
export async function clearLocalReplicaNamespace(namespace: unknown): Promise<void> {
  await clearReplicaNamespace(namespace);
}

/**
 * Delete only browser-local state. This never sends a Firestore delete and is
 * terminal for the current page so a stale debounce cannot recreate the DB.
 */
export async function clearAllLocalStorage(): Promise<void> {
  cancelPendingWrites();
  closeReplicaChannel();
  await closeDB();
  await deleteDB(APP_DB_NAME);
}
