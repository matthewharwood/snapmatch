# AGENTS.md

Guidance for coding agents working in the Snapmatch repository.

## Project context

Snapmatch is a multiplayer browser game built for fast iteration on desktop and iPad. `apps/web` is
the active app; `turbo/generators/templates/app` is the reusable app source. Production is a static
Firebase Hosting deployment, with a browser-only Firebase/Firestore boundary and no application
server runtime.

The repository implements the ephemeral World/PlayerSession/Game protocol, Security Rules,
application-owned replica/outbox, browser-session lifecycle, exact-receipt reconciliation, and
browser-only synchronization boundary. The isolated Rules suite passes 35 of 35 cases; the live Web
SDK emulator suite passes its full three-principal flow with 1 test, 0 failures, and 280 assertions.
The repository default remains `VITE_FIREBASE_DOMAIN_SYNC_ENABLED=false`, while approved production
releases build with it set to `true`. Domain Rules and the required Game composite index are live;
anonymous Auth is declared as a separate enable-only deployment and must be read back after release.
Billing-disabled TTL field overrides remain unapplied; logical deadlines continue to own correctness
and TTL remains eventual cleanup only.

`STATE_ARCHITECTURE.md` is the durable protocol decision and `WIREFRAMES.md` maps that protocol to
the reviewed low-fi lobby-to-report screen contract; it does not prove shipped UI.

## Linear MCP

- Workspace: **harwood**
- Default team: **Arenic** (`ARE`), ID `b60a8e55-867c-4666-9c48-78cc95533dab`
- Default project: **Snapmatch**, ID `6d6a2b91-115f-4baa-88c1-9e7be8503bbc`
- Project URL: https://linear.app/harwood/project/snapmatch-55dcafbc7dec

When using the Linear MCP tools for this repository, always scope issue searches, creation, and
updates to the Snapmatch project unless the user explicitly names another project. Pass the project
ID above rather than relying on name matching, and pass the Arenic team ID when creating an issue so
work cannot silently land in another team or project.

## Stack

- Bun 1.3.13 for package management, scripts, and unit tests
- Node 25 for tooling that requires Node
- Turborepo workspaces
- TypeScript 7 through `@typescript/native-preview` (`tsgo`)
- React 19 with the React Compiler
- TanStack Start in SPA mode with full prerendering
- Vite, Tailwind CSS, Storybook, and Playwright
- Firebase 12 Web SDK, Firestore with memory-only SDK cache, Firebase Hosting, and Firebase CLI 15
- Jotai for reactive state and IndexedDB through `idb` for the durable local replica/outbox
- Zod 4 for runtime schemas and inferred TypeScript types
- anime.js 4 for DOM motion and PixiJS 8 for canvas rendering
- Biome, Stylelint, SonarJS, React Doctor, and Fallow for quality checks

Do not introduce a server runtime or a second state-management system without explicit approval.
Firebase is the approved remote boundary; expand it only through Zod contracts, repository-owned
Security Rules, and the existing remote-first Linear plan.

## Four pillars

### 1. Storybook-first

Every `*.tsx` component ships with a sibling `*.stories.tsx`. Build and verify the smallest useful
component in Storybook before composing it into a route. Each story must have a Playwright story
test in the generated app.

### 2. Zod-first

Schemas are the source of truth for component props, persisted records, environment values, route
params, and boundary inputs. Derive types with `z.infer`; do not duplicate schema shapes as manual
types. Parse boundary input and durable state before use.

### 3. Remote-first, locally resilient

Firestore is the source of truth for committed shared game state. IDB is the application-owned
durable replica and pending-command outbox; Jotai is the reactive and optimistic in-memory
projection. The implemented choreography is:

1. Remote snapshot → Zod boundary parse → revision-aware reconciliation → atomic IDB commit → Jotai.
2. Local command → Zod parse → atomic IDB outbox/projection-checkpoint commit → optimistic Jotai
   publication → Firestore.
3. Server-confirmed receipt/snapshot → exact command/revision reconciliation → atomic IDB commit →
   Jotai and post-commit replica BroadcastChannel invalidation.

An invite deep link follows the same ingress boundary: exact Game document read → Zod parse →
atomic IDB lobby-replica/checkpoint commit → Jotai reconciliation. Routes and components may ask
the repository-owned command/hydration boundary to create or join a Game, but they never import or
call Firestore directly.

Firestore must use `memoryLocalCache()` so it does not create a second durable IndexedDB cache.
The current IDB database is version 5. Version 4 introduced compound `[namespaceKey, recordKey]`
physical keys for replica and tombstone stores so the same canonical Firestore path can coexist in
the active lobby and Game lanes without aliasing; version 5 adds the durable retirement-intent
barrier. The v3-to-v4 upgrade validates every legacy row before rekeying it and preserves malformed
rows as typed quarantine evidence. Every durable wrapper must use the exact namespace derived from
Auth UID, World, PlayerSession, and Game-or-lobby identity. Committed replicas and tombstones must
also bind their entity ID, parsed value, and canonical Firestore document path; mismatched aliases
are invalid durable state. Hydration and runtime repairs compare the observed row again inside the
repair transaction, so a newer cross-tab replacement is never deleted; only rows actually moved to
quarantine enter published hydration issues. Runtime quarantine retains the canonical namespace that
owns the invalid row.

Ephemeral focus, hover, connection labels, and animation state may use React state. Persistent or
shared state must not bypass the Firestore/IDB/Jotai choreography. Firestore listener snapshots with
`hasPendingWrites` or `fromCache` are provisional and never acknowledge an outbox entry; only an
exact immutable receipt does. Device settings and the generated sample progress record remain
IDB-local and must never be uploaded as a player profile or match history.

The replica BroadcastChannel carries only post-commit invalidation metadata. The separate
session-claim channel carries bounded probe/ownership/release metadata for duplicate-tab detection;
neither channel publishes trusted domain state.

Root hydration unions version-5 retirement intents with any pre-commit sessionStorage
`retirement-pending` marker and suppresses every owned pointer, domain row, quarantine row, and
hydration issue before Jotai publication. For invalid rows it recovers ownership from compound
physical keys, checkpoint keys, or the pointer's tab-claim hash, so corruption cannot make a
retiring identity render. This local fail-closed filter runs even when domain synchronization is
disabled. After that filter, restore only the newest validated ActiveSessionPointer. Keep the lobby
session lane active and start a Game lane only while the confirmed PlayerSession has a
currentGameId. Confirmed membership and return snapshots own lobby/Game pointer transitions.
Session commands must enter the durable outbox before network send or optimistic publication;
pointer changes must commit to IDB before publication or lane transition. A stale local pointer
never recreates remote membership.

Create-game and join commands use a bounded, projection-free prospective Game egress lane while the
confirmed PlayerSession still belongs to the lobby. That lane may send only its durable
establishment outbox; it never publishes the unconfirmed Game namespace to Jotai. A confirmed
membership snapshot performs the serialized handoff to the normal Game lane. The active coordinator
drains immutable Game commands from server-confirmed query snapshots in rolling pages of 50,
ordered by `submittedAt` and document ID. Its `QueryDocumentSnapshot` cursor is ephemeral to the live
drain; restart replays from the oldest page, and exact immutable receipts provide idempotence.

### 4. CLI-gate-first

`bun run check` is the full release gate and `bun run check:fast` is the pre-push gate. Any warning is
a failure. Do not bypass lint, type, test, build, offline, or dead-code failures with blanket ignores
or skipped tests. Both gates run `scripts/check-deployment-policy.sh`; do not remove the exact
`PAGES_ENABLED=true` guard, let a Pages job bypass its gated build, or couple Firestore to the
default Hosting deploy.

## Architecture rules

- Keep render functions pure. anime.js and PixiJS are side channels and belong in effects, lifecycle
  helpers, or event handlers.
- Do not add `useMemo`, `useCallback`, or `React.memo` by default; the React Compiler owns routine
  memoization.
- Honor `prefers-reduced-motion` in every animation and Pixi ticker.
- Generated apps are static SPAs. Do not add server functions, server loaders, or runtime server code.
- Firebase Hosting serves `apps/web/dist/client` with `BASE_PATH=/`; Firestore access is browser-only.
- Firebase Hosting header rules match the original request path before the SPA rewrite. Keep the
  broad `no-cache, no-store` shell rule before the one-year immutable `/assets/` override so `/` and
  extensionless deep links cannot serve an obsolete application shell.
- `.github/workflows/deploy.yml` is the `optional-github-pages` mirror, not Firebase deployment
  automation. Diagnose deploy reports from the exact workflow, job, step, event, and SHA before
  naming the failed provider. A green or skipped Pages run never proves Firebase Hosting is live.
- Keep Firebase Web config in validated public `VITE_*` values. Never expose Admin/service-account
  credentials, private keys, `FIREBASE_TOKEN`, or server secrets to the browser.
- Keep the anonymous Auth enablement declaration, Hosting, Firestore Rules, and indexes
  repository-owned in `firebase.json`, `.firebaserc`, `firestore.rules`, and
  `firestore.indexes.json`. The Auth target is enable-only and does not reconcile remote provider
  drift. Deploy Auth, Hosting, and Firestore through their separate commands. Rules are
  deny-by-default; do not weaken them to make a client check pass.
- The MVP has one World (`main`), browser-session anonymous Auth, one PlayerSession per tab, eight
  visible matchmaking queues, and eight seats per room (exactly two performers and up to six
  audience members). The official client therefore exposes a 64-seat matchmaking surface and does
  not create queue nine; this is not an adversarial global counter. On first arrival, including an
  invite deep link, the browser creates a UUID PlayerSession and derives a `PLAYER.#####` display
  label, caches the resumable same-tab identity, and submits the session through the existing durable
  command boundary. There is no login or naming form in this slice.
- A valid same-tab resume preserves its principal and PlayerSession. A duplicated claim rotates the
  newer tab to a fresh anonymous principal, PlayerSession, and claim; the older tab stays active.
- Accepted abandon, binding expiry, or principal loss stages a durable retirement intent and
  enumerates every namespace owned by the Auth/World/PlayerSession across all namespace stores,
  including historical Game lanes after a lobby return. A retirement pass attempts every namespace
  even when another attempt fails. The intent is removed only after all owned namespaces retire, so
  reload and replacement-session bootstrap retry unfinished cleanup before acquiring a principal.
  Retire each namespace by deleting pointers, replicas, outbox, receipts, tombstones, quarantine,
  and prior recovery rows, then retain exactly one sanitized typed RecoveryRecord for one hour.
  Hydration deletes expired dead letters, terminal outbox rows, receipts, tombstones, and recovery
  records before Jotai publication; unexpired RecoveryRecords remain cleanup-only and are never
  published. Hard teardown synchronously replaces the resumable stored claim with a strict,
  sanitized `retirement-pending` marker, begins IDB intent staging and the stop barrier, clears the
  rendered pointer, in-memory session, and claim ownership, and publishes `rotation-required`
  before it awaits slow listener shutdown. The marker cannot resume a session and is removed only
  after the version-5 intent and all owned lanes retire.
- Private session bindings are immutable and expire after at most 24 hours; 30-second heartbeats
  renew the public 90-second presence lease, never the binding.
- The browser coordinator is a non-adversarial synchronizer constrained by schemas, transactions,
  and Rules. It is not a trusted competitive arbiter; competitive stakes require a trusted reducer.
- Persist only serializable media policy/consent/status. Never persist `MediaStream`, tracks, device
  IDs, frames, sockets, or provider credentials in Firestore, IDB, or Jotai.
- A pending Game has an authoritative `pendingEndsAt` exactly 60 seconds after its accepted
  `createdAt`. Join/start admission at or beyond that boundary fails even if TTL has not run;
  leave/abort cleanup remains available.
- Logical `pendingEndsAt`/`endedAt`/`expiresAt` state controls behavior immediately. Active
  PlayerSession, Game, Participant, and Vote documents receive a non-null, pre-scheduled `purgeAt`
  so an abandoned room cannot live forever. Accepted terminal transitions replace `purgeAt` with
  exactly one hour after the logical end. Firestore TTL is eventual cleanup and must never be used
  for correctness.
- Keep the repository default for domain synchronization disabled. Production enablement is an
  explicit release environment setting and does not couple Auth, Hosting, or Firestore deployments.
- Keep TanStack Router error and not-found boundaries wired at both the root route and router levels.
- During prerender, error boundaries must rethrow so build-time failures cannot become static error
  pages.
- A future service worker may own assets only. It must not read or write application IndexedDB state.
- Internal workspace dependencies use `workspace:*` and the `@snapmatch/*` scope.
- Keep shared configuration in `packages/` and app-specific code in `apps/<name>`.

## Generator workflow

The source of truth for a new app is `turbo/generators/templates/app/`.

```bash
bun run gen:app
bun install
bun run check
```

When a foundational app convention changes, update the generator template and the owning skill or
documentation in the same change. `scripts/check-template.sh` renders a disposable
`apps/test-project` through the real Turbo generator, then lints, typechecks, and unit-tests it; that
directory is ignored and must never be committed.

Remote-state runtime and test files stay byte-identical between the active app and template except
for four app-scope `{{name}}` substitutions: the IDB database, replica invalidation channel,
session-claim storage key, and session-claim channel. A rendered `test-project` must use
`@snapmatch/test-project` for all four.

Root `dev` resolves `SNAPMATCH_APP_FILTER`, then `SNAPMATCH_APP`, then the only app workspace. It
fails with a helpful message when no app exists or several apps exist without an explicit choice.

## Testing

- Unit-test pure logic with `bun:test`, colocated as `*.test.ts`.
- Use Playwright story tests for component behavior.
- Use Playwright app tests for route-level workflows and persistence.
- Use the offline Playwright project when service-worker and deep-link behavior is enabled.
- Use real IndexedDB in browser tests; do not replace it with a mock.
- Exercise Firestore Rules and convergence against the Auth/Firestore Emulator Suite before domain
  writes ship; retain a bounded production smoke check because the emulator is not a complete
  production model.
- The isolated Rules suite currently passes 35 of 35 cases. The live Web SDK emulator suite passes
  its full three-principal flow with 1 test, 0 failures, and 280 assertions.
- In that Web SDK suite, admin bypass may only seed World main and advance fixed deadlines. Sessions,
  commands, role offers, votes, receipts, reports, and cleanup must use real anonymous clients.
- No new browser Playwright convergence tests have been added for this rollout because the required
  ASK-FIRST feature-owner approval is still absent.
- Prefer role-based selectors and web-first assertions.
- Keep reduced motion enabled by default in Playwright.

Ask the feature owner before adding or materially changing Playwright coverage so the test tier,
state fixture, selectors, network mode, and assertions are deliberate.

## Deployment evidence

Release production only from a clean worktree at the freshly fetched `origin/main` SHA. Require the
PR's full check, record the full merged SHA, run the Hosting-only deploy, and then load
`https://snapmatch-b9c4d.web.app/` in a real browser. Deployment is proven only when Firebase reports
the Hosting release, the canonical URL returns HTTP 200 with `Cache-Control: no-cache, no-store` and
the Snapmatch title, the read-only `connectionChecks/web` marker renders, and the page has no runtime
errors. Report missing evidence as unverified. Never deploy Firestore Rules/indexes as part of this
release proof.

## Commands

```bash
bun run gen:app       # scaffold apps/<name>
bun run dev           # run the selected app and its watch tasks
bun run build         # build all current app workspaces
bash scripts/check-deployment-policy.sh # enforce Hosting/Pages isolation
bun run check:fast    # local/pre-push gate
bun run check         # full release gate
bun run firebase:emulators         # local Auth + Firestore + Hosting (requires Java 21)
bun run test:rules                 # isolated demo-project Rules suite (35/35 passing)
bun run test:runtime-emulator      # live Web SDK three-principal flow (1 test, 280 assertions)
bun run firebase:deploy            # build and deploy Hosting only
bun run firebase:deploy:auth       # provision only the anonymous Auth provider
bun run firebase:deploy:firestore  # explicit, owner-approved Rules/index rollout only
bun run firebase:deploy:production # Hosting with production domain synchronization enabled
```

Use the focused skills under `.agents/skills/` for stack-specific implementation details. Treat
their `apps/<name>` paths as placeholders for the selected application workspace.
