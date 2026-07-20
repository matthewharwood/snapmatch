---
name: idb
description: "Jake Archibald's `idb` v8 wrapper for Snapmatch — today the durable owner of generated seed state; in the future Firestore-authoritative flow, the validated durable local replica and command outbox between remote snapshots and Jotai."
license: MIT
---

Owns every byte that touches IndexedDB. Today, generated seed/progress state remains IDB-local and
uses the existing `atomWithIDB` contract. The Firebase bootstrap only reads or creates the bounded
`connectionChecks/web` Firestore sentinel; it does not synchronize game state through IDB.

The approved target architecture changes IDB's role for remote-owned records: Firestore is the
authority, IDB is the durable local replica plus command outbox, and Jotai is the reactive optimistic
projection. This skill documents that target without claiming listeners, reconciliation,
authentication, or App Check are implemented.

## When to invoke
- Authoring `apps/example-game/app/state/db.ts` (the singleton `openDB<AppDB>` call).
- Adding a new object store or index, or bumping the schema version with a migration.
- Wiring the root `idbHydrationPromise` into the `<Suspense>` boundary that fronts the whole app.
- Wiring the `BroadcastChannel` that re-hydrates other tabs / Storybook iframes after a write.
- Designing the future Firestore snapshot → Zod → IDB replica and local command → IDB outbox
  boundaries.
- Diagnosing a "transaction has finished" error or a migration that ran on the wrong oldVersion.
- Writing a unit test (in `bun test`) for a migration's *transform function*. The integration runs in Playwright.

## Owns
The `idb` library wrapper around IndexedDB: `openDB`, object stores, indexes, transactions,
schema-versioned `upgrade` migrations, the current `atomWithIDB` storage adapter, and the root
hydration promise consumed by `use()`. In the future remote flow it also owns atomic replica/outbox
writes and delivery metadata, but it does not own Firestore transport or conflict policy.

## Defers to
- `zod` — for *how to author* the record schemas this skill validates. Each object store has a `z.object` per record shape; `safeParse` runs inside the `upgrade` callback to rescue or drop bad rows.
- `jotai` — for the `atomWithIDB(schema, key, default)` factory itself. `idb` owns the IDB primitives the factory calls; `jotai` owns the atom contract.
- The future Firestore synchronization layer — for subscriptions, command delivery, acknowledgements,
  retry policy, and authoritative conflict resolution. IDB persists its inputs and outcomes.
- `bun-test` — for unit-testing migration *transform functions* (pure `(oldRow) => newRow` logic). The real `openDB` upgrade path is Playwright.

## Snapmatch stack rules
- **Current bootstrap:** generated seed/progress state remains IDB-local, so its existing
  `idbHydrationPromise` and direct write-through behavior remain accurate. `connectionChecks/web` is
  only a Firestore connectivity sentinel and is not a replicated game-state store.
- **Future remote-owned state:** Firestore becomes authoritative; IDB becomes the last validated
  durable snapshot, optimistic local replica, and pending-command outbox. Do not describe IDB as the
  remote authority once those collections are connected.
- Remote ingress order is strict: **Firestore snapshot → Zod parse → atomic IDB replica write → Jotai
  reconciliation**. Invalid remote data never reaches IDB or Jotai.
- Local egress persists a validated command and its optimistic replica change atomically in IDB after
  Jotai projects it. A network loop reads the outbox outside any IDB transaction, writes Firestore,
  then records the acknowledgement/rejection and reconciles against the next authoritative snapshot.
- The single root hydration promise still migrates and reads IDB before atoms mount. It provides
  immediate offline state, not proof that the cached state is newer than Firestore.
- Pillar 2 (Zod-first types) means: every record's TS type is `z.infer<typeof RecordSchema>` (see `zod`). The `upgrade` callback re-parses old rows against the new schema and treats parse failure as data loss to surface (not silently swallow).
- Pillar 4 (CLI-gate-first) means: a Zod parse failure during hydration or a thrown migration in dev surfaces in the browser console and blocks `bun run dev`. Migration *transforms* are unit-tested in `bun test`; the real upgrade is exercised in Playwright (`playwright-app-tests`, forward).
- The service worker never touches IDB. IDB is application code.
- Never `await` a non-IDB Promise (fetch, setTimeout, postMessage) inside an open transaction — the tx auto-closes on the next microtask turn with no IDB work pending.

## Patterns

### Authority and implementation status

| State surface | Current bootstrap | Future remote-authoritative flow |
| --- | --- | --- |
| `connectionChecks/web` | Firestore sentinel only | Remains operational telemetry, not game state |
| Generated seed/progress state | IDB-local source of truth | Migrated deliberately if it becomes remote-owned |
| Remote game/world/player records | Not implemented | Firestore authority, Zod-validated into IDB |
| Pending local commands | Not implemented | Atomic IDB outbox with stable command IDs |
| Jotai | Reactive view of current IDB state | Optimistic projection reconciled to remote authority |

Do not infer Auth or App Check from a successful sentinel read/write. Those are separate security
checkpoints.

### Future remote ingress and outbox transaction boundaries

Keep network awaits outside IDB transactions:

```ts
// Remote ingress: listener transport is outside this module.
const parsed = WorldSnapshotSchema.parse(firestoreSnapshot);
const db = await getDB();
const ingress = db.transaction(["worldReplica", "syncMeta"], "readwrite");
await Promise.all([
  ingress.objectStore("worldReplica").put(parsed.world),
  ingress.objectStore("syncMeta").put({ id: "world", remoteVersion: parsed.version }),
  ingress.done,
]);
publishReplicaChanged({ id: parsed.world.id, version: parsed.version });

// Local persistence: one transaction makes optimistic data and its command inseparable.
const command = GameCommandSchema.parse(rawCommand);
const optimistic = reduceWorld(currentReplica, command);
const egress = db.transaction(["worldReplica", "outbox"], "readwrite");
await Promise.all([
  egress.objectStore("worldReplica").put(optimistic),
  egress.objectStore("outbox").add({ ...command, status: "pending" }),
  egress.done,
]);

// Only after the transaction closes:
await sendCommandToFirestore(command);
```

The outbox record needs a stable command ID, target aggregate ID, base remote version/update time,
payload, creation time, status, and retry metadata. The authoritative acknowledgement or snapshot
decides whether to confirm, rebase, or reject the optimistic projection; IDB merely stores the facts.

### Current local-only singleton open with typed schema, version, and lifecycle callbacks
```ts
// apps/example-game/app/state/db.ts
// pinned: idb ^8.x, zod ^4.x
import { type DBSchema, type IDBPDatabase, openDB } from "idb";

export interface AppDB extends DBSchema {
  progress: {
    key: string;
    value: { id: string; score: number; round: number; completed: boolean };
  };
  settings: {
    key: string;
    value: {
      id: "settings";
      theme: "light" | "dark" | "system";
      reducedMotion: boolean;
      soundEnabled: boolean;
    };
  };
}

const DB_NAME = "snapmatch";
const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<AppDB>> | undefined;

export function getDB(): Promise<IDBPDatabase<AppDB>> {
  if (dbPromise) return dbPromise;
  dbPromise = openDB<AppDB>(DB_NAME, DB_VERSION, {
    upgrade(db, oldVersion, _newVersion, tx) {
      // Fall-through is intentional — do not `break`.
      switch (oldVersion) {
        case 0: {
          db.createObjectStore("progress", { keyPath: "id" });
        }
        // falls through
        case 1: {
          const settings = db.createObjectStore("settings", { keyPath: "id" });
          // backfill from existing rows is allowed — `tx` is the live versionchange transaction
          void settings.put({
            id: "settings",
            theme: "light",
            reducedMotion: false,
            soundEnabled: true,
          });
        }
      }
    },
    blocked() { console.warn("idb: blocked by an older connection"); },
    blocking() { void getDB().then((db) => db.close()); dbPromise = undefined; },
    terminated() { dbPromise = undefined; },
  });
  return dbPromise.catch((err) => { dbPromise = undefined; throw err; });
}
```
**Two equivalent forms; pick one** — both run every hop cumulatively:

- `switch (oldVersion)` with deliberate fall-through (canonical, but trips Biome's `noFallthroughSwitchClause` — needs a `// biome-ignore` comment).
- **`if (oldVersion < N)` cascading checks** (Biome-clean, what snapmatch uses today). Each `if` runs for every user below that version, achieving the same cumulative effect.

Never use `if (oldVersion === N)` — that fails users on older versions.

### Root hydration promise — resolves the local replica once
```ts
// apps/example-game/app/state/hydration.ts
import * as z from "zod";
import { getDB } from "./db";

const ProgressRecord = z.object({
  id: z.string().min(1),
  score: z.int().min(0),
  round: z.int().min(1),
  completed: z.boolean(),
});
const SettingsRecord = z.object({
  id: z.literal("settings"),
  theme: z.enum(["light", "dark", "system"]),
  reducedMotion: z.boolean(),
  soundEnabled: z.boolean(),
});

export type HydratedState = {
  progress: ReadonlyMap<string, z.infer<typeof ProgressRecord>>;
  settings: z.infer<typeof SettingsRecord>;
};

// Single promise, started once at module load — every atom reads sync from this after it resolves.
export const idbHydrationPromise: Promise<HydratedState> = (async () => {
  const db = await getDB();
  const [rawProgress, rawSettings] = await Promise.all([
    db.getAll("progress"),
    db.get("settings", "settings"),
  ]);
  const progress = new Map(
    rawProgress
      .map((r) => ProgressRecord.safeParse(r))
      .filter((r) => r.success)
      .map((r) => [r.data.id, r.data] as const),
  );
  const settings = SettingsRecord.parse(
    rawSettings ?? {
      id: "settings",
      theme: "light",
      reducedMotion: false,
      soundEnabled: true,
    },
  );
  return { progress, settings };
})();
```
Started at import time so the promise is already in flight before React mounts. The `<Suspense>`
boundary at the app shell calls `use(idbHydrationPromise)` once; after that, every current
`atomWithIDB` reads its initial value synchronously from this snapshot — see `jotai`. In the future
remote flow, hydration exposes the last local replica immediately and the Firestore subscription
reconciles it afterward.

### Current local-only debounced write-through (~150ms) + BroadcastChannel re-hydration
```ts
// apps/example-game/app/state/persist.ts
import { getDB } from "./db";

const channel = new BroadcastChannel("snapmatch:idb");
const pending = new Map<string, NodeJS.Timeout>();

export function persistProgress(value: {
  id: string;
  score: number;
  round: number;
  completed: boolean;
}) {
  const key = `progress:${value.id}`;
  clearTimeout(pending.get(key));
  pending.set(
    key,
    setTimeout(async () => {
      const db = await getDB();
      await db.put("progress", value);
      channel.postMessage({ store: "progress", key: value.id });
    }, 150),
  );
}

// Other tabs / the Storybook iframe listen and re-hydrate.
export function subscribeRemoteWrites(onChange: (msg: { store: string; key: string }) => void) {
  const handler = (e: MessageEvent) => onChange(e.data);
  channel.addEventListener("message", handler);
  return () => channel.removeEventListener("message", handler);
}
```
The `BroadcastChannel` name is stable across tabs/iframes; `jotai` subscribes and re-runs hydration for
the affected store. For future remote-owned records, broadcast only after the replica/outbox
transaction commits. A broadcast is local invalidation, never a Firestore acknowledgement.
The current helper name `subscribeRemoteWrites` means “another browser context”; prefer
`subscribeReplicaWrites` in the remote-state implementation so it cannot be confused with a
Firestore subscription.

### Atomic multi-store write
```ts
const tx = db.transaction(["progress", "settings"], "readwrite");
await Promise.all([
  tx.objectStore("progress").put({ id, score, round, completed }),
  tx.objectStore("settings").put({
    id: "settings",
    theme,
    reducedMotion,
    soundEnabled,
  }),
  tx.done, // commit signal — must be in the Promise.all or awaited explicitly
]);
```
`tx.done` is the only signal that all writes committed. If any operation rejects, the whole transaction aborts.

### Async iteration on an index
```ts
const tx = db.transaction("progress");
const since = IDBKeyRange.lowerBound(1);
for await (const cursor of tx.store) {
  if (cursor.value.round < 1) cursor.delete();
}
await tx.done;
```
v8 ships async iterators in the default build — never import from `idb/with-async-ittr` (removed in 8.x).

### Migration transform — unit-testable function (Playwright runs the integration)
```ts
// apps/example-game/app/state/migrations/v1-to-v2.ts
export function migrateProgressV1toV2(old: { id: string; score: number; round: number }) {
  return { ...old, completed: false };
}
```
The pure function ships with a sibling `*.test.ts` file (see `bun-test`). The real `upgrade(db, 1, 2, tx)` calling this function over a real IDB lives in Playwright (`idb migration test`).

## Anti-patterns
- **Don't open more than one connection** — `getDB()` is a module-level singleton. Multiple connections fight over the version-change lock.
- **Don't `await` `fetch` (or any non-IDB Promise) inside an open transaction** — the tx auto-closes on the next microtask, and the next IDB call throws "transaction has finished." Read → close tx → fetch → open new tx → write.
- **Don't apply a Firestore snapshot directly to Jotai** — parse it with Zod and commit it to IDB
  first; then reconcile the in-memory projection from the durable local replica.
- **Don't delete an outbox row merely because a network request resolved** — persist an authoritative
  acknowledgement/version or reconcile the matching Firestore snapshot first.
- **Don't reuse the current `connectionChecks/web` sentinel as a world/game/player store** — it proves
  the SDK, Rules, and Hosting path can connect; it is not the remote data model.
- **Don't write `if (oldVersion === N)` in `upgrade`** — use `switch (oldVersion)` with intentional fall-through so a user upgrading 1→3 runs the 1→2 *and* 2→3 paths.
- **Don't open a fresh transaction inside `upgrade`** — use the `tx` argument; it's the live `versionchange` transaction.
- **Don't import from `idb/with-async-ittr`** — removed in v8. Async iterators are bundled in `idb`.
- **Don't put durable state in `useState` if losing it on a reload would be noticed** — use the
  current `atomWithIDB` path for local-only state, or the future Jotai command → IDB replica/outbox
  path for remote-owned state (see `jotai`).
- **Don't touch IDB from the service worker** — assets are the SW's job; IDB is application code.
- **Don't validate IDB records with hand-written types** — every record is parsed against a `z.object` schema (see `zod`); a `safeParse` failure on hydration is data loss to surface.

## Triggers on
atomWithIDB storage, BroadcastChannel sync, idb, IDBPDatabase, idb hydration, idb migration, idb migration test, IndexedDB, object store, openDB, upgrade callback
