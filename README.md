# Snapmatch

Snapmatch is a generator-first monorepo for a multiplayer browser game. The active app is
`apps/web`; the same conventions remain reusable through `turbo/generators/templates/app`.

The app is a prerendered static SPA hosted on Firebase Hosting. Its browser-only Firebase boundary,
Zod domain protocol, Firestore Security Rules, IndexedDB replica/outbox, and Jotai projection form
one remote-first state pipeline. The isolated Security Rules suite passes 35 of 35 cases. The live
Web SDK Auth/Firestore Emulator suite passes its full three-principal flow with 1 test, 0 failures,
and 280 assertions. No new Playwright convergence coverage has been added without the required
feature-owner approval.
Production domain synchronization remains disabled. Only Hosting and the immutable
`connectionChecks/web` sentinel read are live; domain Rules, indexes, and traffic are not deployed.

See [STATE_ARCHITECTURE.md](./STATE_ARCHITECTURE.md) for the authoritative protocol and
[WIREFRAMES.md](./WIREFRAMES.md) for the reviewed low-fi twelve-state screen contract.

## Toolchain

- Bun 1.3.13 and Node 25
- Turborepo
- TypeScript 7 through `@typescript/native-preview` (`tsgo`)
- React 19 and TanStack Start in SPA/prerender mode
- Tailwind CSS, Storybook, Playwright, Biome, and Stylelint
- Firebase 12, Firestore, Firebase Hosting, and Firebase CLI 15
- Jotai, IndexedDB through `idb`, and Zod
- anime.js and PixiJS for motion and canvas rendering

## Repository layout

```text
apps/
  web/                active Snapmatch app
packages/
  biome-config/       shared Biome rules
  schemas/            Snapmatch domain, command, receipt, and local-replica contracts
  stylelint-config/   shared Stylelint rules
  tsconfig/           shared strict TypeScript configuration
turbo/
  generators/         `bun run gen:app` source and app template
firebase.json         Auth, Hosting, Firestore, and Emulator Suite configuration
firestore.rules       deny-by-default production Rules
STATE_ARCHITECTURE.md ownership, lifecycle, reconciliation, and rollout decision
WIREFRAMES.md         low-fidelity role/phase flow and accessibility annotations
```

## Setup

```bash
nvm install
nvm use
bun install
```

The install step also installs the repository pre-push hook. Install Chromium once for the full
browser gate with `bunx playwright install chromium`.

## Create the game app

Run the interactive generator:

```bash
bun run gen:app
```

Or pass a name directly:

```bash
bunx turbo gen app --args another-game
```

This creates `apps/<name>/` with the React, Storybook, Playwright, IndexedDB/Jotai, and optional
Firebase browser boundary. The template mirrors the validated replica/outbox, session lifecycle,
repository, coordinator, receipt reconciliation, and derived-atom conventions. The only intended
state-runtime substitutions are `{{name}}` in the IDB database, replica-invalidation channel,
session-claim storage key, and session-claim channel; all other runtime and test bytes match the
active app. Run `bun install` after generation so the workspace enters `bun.lock`. The template is
Firebase-disabled by default; project-specific configuration belongs in the real app, never in the
reusable template.

## Firebase configuration

The Snapmatch Web SDK configuration is committed as `VITE_FIREBASE_*` values in `apps/web/.env` and
validated by t3-env/Zod during Vite config loading. These browser values identify the Firebase
project and are public by design; Firestore Security Rules provide authorization.

Never put service-account JSON, Admin SDK credentials, `FIREBASE_TOKEN`, private keys, or any other
secret in a `VITE_*` variable or committed `.env*` file. Local overrides belong in
`apps/web/.env.local`, which is ignored.

On page load, the home route performs a bounded Firestore proof:

- read the pre-provisioned `connectionChecks/web` document directly;
- display the connected Firebase project when that exact read succeeds;
- deny browser create, list, update, delete, every other document, and every write in
  `firestore.rules`.

The sentinel is operational telemetry, not game state. The domain path uses browser-session
anonymous Auth, immutable commands/receipts, revision and phase preconditions, and deny-by-default
Rules. The repository default for `VITE_FIREBASE_DOMAIN_SYNC_ENABLED` remains `false`; the approved
production Hosting command injects `true`, while Auth and Firestore configuration deploy through
their own explicit commands.

## Development

With one app present, the root command discovers it automatically:

```bash
bun run dev
```

With multiple apps, select one explicitly:

```bash
SNAPMATCH_APP=<name> bun run dev
```

You can also provide a full workspace filter with `SNAPMATCH_APP_FILTER=@snapmatch/<name>`.

To use the local Auth/Firestore/Hosting emulators, start the suite in one terminal and point the
browser SDK at the demo project in another:

```bash
bun run firebase:emulators
VITE_FIREBASE_USE_EMULATORS=true \
VITE_FIREBASE_DOMAIN_SYNC_ENABLED=true \
VITE_FIREBASE_PROJECT_ID=demo-snapmatch \
bun run dev
```

The Emulator Suite requires Java 21. The `demo-snapmatch` project ID prevents accidental fallback
to live resources. Run the isolated authorization suite with `bun run test:rules`; it clears its own
demo data, needs no production credential, and currently passes 35 of 35 cases. Run
`bun run test:runtime-emulator` for the live Web SDK flow: three real anonymous principals progress
from session creation through exact receipts, heartbeat, role fallback, readiness, disconnect and
resume, every phase, audience vote, an exact 750/250 rational report, denied late ballot, lobby
return, and all-session abandon. Its final run passes 1 test with 280 assertions and no failures.
Browser Playwright convergence tests still require feature-owner approval before they are added or
changed.

The script wraps the suite in the `demo-snapmatch` Auth/Firestore emulators:

```bash
bun run test:runtime-emulator
```

## Quality gates

```bash
bun run check:fast
bun run check
```

Both gates verify the lockfile, render and lint the generator template, run Biome and Stylelint,
and execute the applicable workspace typechecks and tests. The full gate builds generated apps and
runs their configured Playwright suites; the fast gate runs their Storybook project only. Warnings
are treated as failures.

The pre-push hook runs `bun run check:fast`.

## Deployment

Firebase Hosting is canonical and serves `apps/web/dist/client` at
`https://snapmatch-b9c4d.web.app/`. The safe default deploy builds and publishes only the static
artifact:

```bash
bun run firebase:deploy
```

The Hosting predeploy hook runs the production build. Use `firebase:deploy:hosting` when isolating
Hosting without domain traffic. Browser-session anonymous Auth has an enable-only declaration in
`firebase.json` and is provisioned separately with `firebase:deploy:auth`; no email, phone, or
social provider is declared. The CLI does not disable remote provider drift, so production proof
must read back that anonymous sign-in is enabled and audit any other provider separately.
`firebase:deploy:firestore` is also intentionally separate and requires explicit owner approval
after emulator evidence and index review. `BASE_PATH` must be unset or `/` for Firebase Hosting.
Hosting sends `no-cache, no-store` for the shell and extensionless SPA routes, then overrides
content-hashed `/assets/` files with a one-year immutable cache policy.

`.github/workflows/deploy.yml` remains an optional GitHub Pages mirror and defaults to `apps/web`;
it is not the canonical production host. Unless the repository variable `PAGES_ENABLED` is exactly
`true`, the workflow reports a notice and skips the mirror without failing the `main` push. Opt in
only after enabling Pages with GitHub Actions as its publishing source in the repository settings.

For a production release, first pass the PR's full check and merge it. Fetch `origin/main`, record
its full SHA, and deploy from a clean worktree detached at that exact commit with
`bun run firebase:deploy:production`. Then load `https://snapmatch-b9c4d.web.app/` in a real browser and
verify HTTP 200, `Cache-Control: no-cache, no-store` on the shell response, the Snapmatch title, the
read-only Firestore connectivity marker, and no page errors. When domain synchronization is enabled
for the release, also verify that a generated `PLAYER.#####` alias replaces the placeholder and that
Join the Fight reaches its Game queue.
Keep these as separate proofs: a merge, each Firebase CLI release, and a live-site smoke are not
interchangeable. The optional Pages workflow—whether successful, failed, or skipped—is never
evidence that Firebase Hosting was released. `bun run check` and `bun run check:fast` enforce this
provider isolation through `scripts/check-deployment-policy.sh`.

## State ownership

Firestore is canonical for committed, active shared World/PlayerSession/Game state. IndexedDB is
the application-owned, session/game/auth-namespaced committed replica plus durable command outbox.
The current database is IDB version 5. Version 4 introduced compound `[namespaceKey, recordKey]`
keys for replica and tombstone rows, preserving the same canonical Firestore path independently in
concurrent lobby and Game lanes; version 5 adds a durable retirement-intent store. The v3-to-v4
upgrade validates and rekeys legacy rows, retaining malformed rows as typed quarantine evidence.
Shared Zod contracts require every namespace key to match its Auth/World/PlayerSession/Game-or-lobby
fields and bind committed entity IDs, values, and record keys to the canonical Firestore document
path. Hydration and runtime repairs compare the observed durable row again before deletion, so a
newer cross-tab replacement survives; only rows actually quarantined enter hydration issues, and
runtime quarantine retains its canonical namespace. Jotai is the reactive optimistic projection,
never an independent durable truth.

```text
local command → Zod parse → atomic IDB outbox/checkpoint → Jotai → Firestore
server-confirmed receipt/snapshot → Zod parse → atomic IDB reconcile → Jotai
exact invite read → Zod parse → atomic IDB lobby replica/checkpoint → Jotai
```

An intent is durable only after the IDB transaction commits, visible only after that commit is
published to Jotai, and acknowledged only by an exact immutable server-confirmed receipt. Cached or
pending-write Firestore snapshots cannot clear work. Firestore uses `memoryLocalCache()` so custom
IDB remains the sole durable browser cache. The replica BroadcastChannel carries post-commit
invalidations only; a separate session-claim channel exchanges bounded claim ownership metadata and
never publishes domain state.

Root hydration reads both version-5 retirement intents and the pre-commit sessionStorage marker. It
suppresses the retiring identity's pointers, domain rows, quarantine evidence, and hydration issues
before Jotai—even when an invalid row's owner must be recovered from its physical namespace key or
tab-claim hash. This filter remains active when production domain sync is false. The runtime then
restores the newest valid non-retiring session pointer. A session-scoped coordinator keeps the lobby
namespace active; a second coordinator starts only while the confirmed PlayerSession points at a
Game. Confirmed membership and return snapshots move that pointer between the lobby and Game
namespaces, so stale local routing cannot resurrect an ended Game. The session runtime
creates a UUID PlayerSession on first arrival, derives its `PLAYER.#####` display label, establishes
anonymous Auth, and caches a resumable same-tab claim. The same bootstrap runs for the title route
and an invite deep link; there is no login or naming form in this slice. It detects duplicate claims
through the claim channel and rotates the newer duplicate to a fresh anonymous principal,
PlayerSession, and claim without disturbing the older tab. It queues
create/heartbeat/abandon commands durably, sends a 30-second foreground heartbeat for the 90-second
lease, and retires all owned namespaces on accepted abandon, principal loss, or the immutable
24-hour binding limit. Retirement removes hydrateable/raw state and keeps only one sanitized,
non-rendered RecoveryRecord per retired namespace for one hour. The ownership scan covers every
namespace-bearing replica/evidence store, so a historical Game lane is retired even after its
pointer returned to lobby. Each pass attempts all owned namespaces even if one fails. Its durable
intent is removed only after every namespace succeeds; reload or a replacement-session start drains
unfinished intents before Auth bootstrap. Root hydration atomically removes expired dead letters,
terminal outbox rows, receipts, tombstones, and recovery records before publishing retained state.
Unexpired RecoveryRecords are also cleanup-only and never enter the Jotai projection.

Create-game and join intents are durable in their prospective Game namespace before delivery. A
bounded, projection-free prospective lane sends that establishment work while the confirmed player
remains in the lobby; it cannot publish the unconfirmed Game namespace to Jotai. Confirmed remote
membership performs a serialized handoff to the normal Game lane. The coordinator drains immutable
Game commands from server-confirmed query snapshots in rolling 50-document pages ordered by
`submittedAt` and document ID. The exact `QueryDocumentSnapshot` cursor exists only for the live page
drain; a restart replays oldest to tail, with exact immutable receipts making replay idempotent.

An invite route hydrates only its addressed Game through the repository boundary: exact Firestore
read, Zod validation, atomic lobby IDB replica/checkpoint commit, and then Jotai reconciliation. UI
components and routes consume atoms and application command/hydration facades; they never import or
call Firestore directly.

Hard identity teardown fails closed: it synchronously replaces the resumable stored claim with a
strict, sanitized `retirement-pending` marker, begins staging the version-5 intent, and starts
listener/flusher shutdown. It immediately clears the rendered pointer, in-memory session, and claim
ownership, publishes `rotation-required`, then awaits slow shutdown and retires every owned
namespace. The marker cannot resume and is removed only after the IDB intent and every lane retire.
A slow or failed stop cannot leave a stale identity rendered or let a replacement bootstrap past the
retry barrier.

Jotai derives the active World, current PlayerSession, open pending Games, active Game,
participants, role, phase, turn, deadline, media policy/status, own ballot, report, pending commands,
and recoverable error from the durable projection. Its 250 ms visible-page clock is memory-only and
never writes a per-second value to Firestore or IDB.

The MVP has one World (`main`), an automatically labeled browser-session PlayerSession without login
UI, UUID Games, and eight seats per room: exactly two performers and up to six audience voters. The
official lobby presents exactly eight virtual Game queues, visibly reports `N/8` occupancy, and
declines to create queue nine, producing a bounded 64-seat matchmaking surface. This browser-owned
bound is not a trusted global counter against custom or racing clients. A private session binding
lasts at most 24 hours while a 30-second heartbeat renews a 90-second presence lease. A pending Game
has an authoritative `pendingEndsAt` exactly 60 seconds after its accepted creation; the UI displays
elapsed queue time counting upward, then marks admission closed at that boundary. Active
PlayerSession, Game, Participant, and Vote documents receive non-null, pre-scheduled `purgeAt`
cleanup eligibility, so an abandoned room is still TTL-eligible. Accepted terminal transitions
reset `purgeAt` to exactly one hour after the logical end. Games remain ephemeral: report completion
returns sessions to the lobby, logical expiry is immediate, and TTL deletion is eventual cleanup
rather than game correctness.

Device settings/sample progress remain local-only and are never uploaded as profile/history. Native
camera/microphone objects and device identifiers are never persisted.

The browser coordinator is suitable for this non-adversarial MVP, not cheat-resistant arbitration.
Production domain sync is false, and domain Rules/indexes remain undeployed until the explicit
rollout checkpoint. The live Hosting deployment continues to exercise only the sentinel path.

## Architectural pillars

1. Storybook-first: every component has a sibling story.
2. Zod-first: schemas are the source of truth for boundary and persisted types.
3. Remote-first, locally resilient: Firestore owns committed shared state; IDB is the durable
   replica/outbox; Jotai is the reactive and optimistic projection.
4. CLI-gate-first: a change is complete only when the relevant zero-warning gate passes.
