import type { ActiveSessionPointer } from "@snapmatch/schemas";

import { type DurableNamespaceState, DurableNamespaceStateSchema } from "../storage-schema";
import {
  ensureAnonymousPrincipal,
  rotateAnonymousPrincipal as rotateFirebaseAnonymousPrincipal,
  subscribeFirebasePrincipal,
} from "./firebase-client";
import type { SessionSyncPort } from "./shared-session-sync-lane";
import {
  createBrowserSessionPlatform,
  createDurableSessionCommandTransport,
  createIndexedDbSessionPersistencePort,
  createSnapmatchSessionRuntime,
  type PublicSession,
  SESSION_CLAIM_STORAGE_KEY,
  type SessionRuntimeSnapshot,
  type SessionStoragePort,
  type SnapmatchSessionRuntime,
  StoredRetirementMarkerSchema,
  StoredSessionClaimSchema,
} from "./snapmatch-session-runtime";

export type BrowserSessionController = {
  start: (displayName: unknown) => Promise<PublicSession>;
  resumeStored: () => Promise<PublicSession | null>;
  heartbeat: SnapmatchSessionRuntime["heartbeat"];
  abandon: SnapmatchSessionRuntime["abandon"];
  observeDurableState: (state: DurableNamespaceState) => Promise<void>;
  stop: SnapmatchSessionRuntime["stop"];
  dispose: SnapmatchSessionRuntime["dispose"];
  getSnapshot: SnapmatchSessionRuntime["getSnapshot"];
};

export type BrowserSessionControllerOptions = {
  sync: SessionSyncPort;
  onPointer: (
    pointer: ActiveSessionPointer | null,
    previouslyOwnedPointer: ActiveSessionPointer | null,
  ) => void;
  onSnapshot?: (snapshot: SessionRuntimeSnapshot) => void;
  onError: (error: Error) => void;
};

function parseStoredStartup(
  storage: SessionStoragePort,
): { state: "claim"; displayName: string } | { state: "retirement-pending" } | null {
  const encoded = storage.getItem(SESSION_CLAIM_STORAGE_KEY);
  if (encoded === null) return null;
  try {
    const raw: unknown = JSON.parse(encoded);
    if (StoredRetirementMarkerSchema.safeParse(raw).success) {
      return { state: "retirement-pending" };
    }
    const parsed = StoredSessionClaimSchema.safeParse(raw);
    if (parsed.success) return { state: "claim", displayName: parsed.data.displayName };
  } catch {
    // The runtime never receives an unparsed sessionStorage value.
  }
  storage.removeItem(SESSION_CLAIM_STORAGE_KEY);
  return null;
}

/** Browser-only composition. Construction is deferred until root IDB hydration. */
export function createBrowserSessionController(
  options: BrowserSessionControllerOptions,
): BrowserSessionController | null {
  const platform = createBrowserSessionPlatform();
  if (platform === null) return null;

  let ownedPointer: ActiveSessionPointer | null = null;
  let observation = Promise.resolve();
  const runtime = createSnapmatchSessionRuntime({
    dependencies: {
      ...platform,
      auth: {
        async ensureAnonymousPrincipal() {
          const principal = await ensureAnonymousPrincipal();
          if (principal === null)
            throw new Error("Firebase is disabled; no session can be created");
          return { uid: principal.uid };
        },
        async rotateAnonymousPrincipal() {
          const principal = await rotateFirebaseAnonymousPrincipal();
          if (principal === null)
            throw new Error("Firebase is disabled; no principal can be rotated");
          return { uid: principal.uid };
        },
        subscribePrincipal(listener) {
          return subscribeFirebasePrincipal((principal) => {
            listener(principal === null ? null : { uid: principal.uid });
          });
        },
      },
      persistence: createIndexedDbSessionPersistencePort(),
      commandTransport: createDurableSessionCommandTransport(),
      sync: options.sync,
    },
    onSnapshot(snapshot) {
      if (
        snapshot.state === "active" ||
        snapshot.state === "abandoning" ||
        snapshot.state === "recovery-required"
      ) {
        const previous = ownedPointer;
        ownedPointer = snapshot.session.pointer;
        options.onPointer(ownedPointer, previous);
      } else if (snapshot.state === "rotation-required") {
        const previous = ownedPointer;
        ownedPointer = null;
        options.onPointer(null, previous);
      }
      options.onSnapshot?.(snapshot);
    },
    onError: options.onError,
  });

  return {
    start: (displayName) => runtime.start(displayName),
    async resumeStored() {
      const stored = parseStoredStartup(platform.storage);
      if (stored === null) return null;
      if (stored.state === "retirement-pending") {
        await runtime.drainRetirements();
        return null;
      }
      return runtime.start(stored.displayName);
    },
    heartbeat: runtime.heartbeat,
    abandon: runtime.abandon,
    observeDurableState(rawState) {
      const state = DurableNamespaceStateSchema.parse(rawState);
      const run = observation
        .catch(() => undefined)
        .then(async () => {
          for (const entry of state.outbox.toSorted(
            (left, right) =>
              left.orderingEpochMilliseconds - right.orderingEpochMilliseconds ||
              left.command.commandId.localeCompare(right.command.commandId),
          )) {
            await runtime.observeOutboxEntry(entry);
          }
        });
      observation = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    stop: runtime.stop,
    dispose: runtime.dispose,
    getSnapshot: runtime.getSnapshot,
  };
}
