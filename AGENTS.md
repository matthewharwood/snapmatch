# AGENTS.md

Guidance for coding agents working in the Snapmatch repository.

## Project context

Snapmatch is a multiplayer browser game built for fast iteration on desktop and iPad. `apps/web` is
the active app; `turbo/generators/templates/app` is the reusable app source. Production is a static
Firebase Hosting deployment, with a browser-only Firebase/Firestore boundary and no application
server runtime.

The current Firebase bootstrap proves connectivity only through the immutable
`connectionChecks/web` sentinel. It does not yet synchronize player, world, game, round, vote, or
report state. Keep that distinction explicit until the remote-state Linear issues are implemented.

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
projection. The intended choreography is:

1. Remote snapshot → Zod boundary parse → revision-aware reconciliation → atomic IDB commit → Jotai.
2. Local command → Zod parse → optimistic Jotai projection → atomic IDB outbox write → Firestore.
3. Remote acknowledgement/rejection → reconcile by command ID and revision → IDB → Jotai.

Firestore must use `memoryLocalCache()` so it does not create a second durable IndexedDB cache.
Ephemeral focus, hover, connection labels, and animation state may use React state. Persistent or
shared state must not bypass the Firestore/IDB/Jotai choreography once its owning issues land.

Current exception: the generated sample progress/settings implementation is still local IDB seed
code, and the only live remote operation is the connection sentinel. Do not claim full remote-first
state is implemented until Auth, Rules, domain collections, outbox, listeners, and conflict tests
exist.

### 4. CLI-gate-first

`bun run check` is the full release gate and `bun run check:fast` is the pre-push gate. Any warning is
a failure. Do not bypass lint, type, test, build, offline, or dead-code failures with blanket ignores
or skipped tests.

## Architecture rules

- Keep render functions pure. anime.js and PixiJS are side channels and belong in effects, lifecycle
  helpers, or event handlers.
- Do not add `useMemo`, `useCallback`, or `React.memo` by default; the React Compiler owns routine
  memoization.
- Honor `prefers-reduced-motion` in every animation and Pixi ticker.
- Generated apps are static SPAs. Do not add server functions, server loaders, or runtime server code.
- Firebase Hosting serves `apps/web/dist/client` with `BASE_PATH=/`; Firestore access is browser-only.
- Keep Firebase Web config in validated public `VITE_*` values. Never expose Admin/service-account
  credentials, private keys, `FIREBASE_TOKEN`, or server secrets to the browser.
- Keep `firebase.json`, `.firebaserc`, `firestore.rules`, and `firestore.indexes.json` authoritative in
  the repository. Rules are deny-by-default; do not weaken them to make a client check pass.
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
`apps/test-project` through the real Turbo generator, then lints and typechecks it; that directory is
ignored and must never be committed.

Root `dev` resolves `SNAPMATCH_APP_FILTER`, then `SNAPMATCH_APP`, then the only app workspace. It
fails with a helpful message when no app exists or several apps exist without an explicit choice.

## Testing

- Unit-test pure logic with `bun:test`, colocated as `*.test.ts`.
- Use Playwright story tests for component behavior.
- Use Playwright app tests for route-level workflows and persistence.
- Use the offline Playwright project when service-worker and deep-link behavior is enabled.
- Use real IndexedDB in browser tests; do not replace it with a mock.
- Exercise Firestore Rules and convergence against the Emulator Suite before domain writes ship;
  retain a bounded production smoke check because the emulator is not a complete production model.
- Prefer role-based selectors and web-first assertions.
- Keep reduced motion enabled by default in Playwright.

Ask the feature owner before adding or materially changing Playwright coverage so the test tier,
state fixture, selectors, network mode, and assertions are deliberate.

## Commands

```bash
bun run gen:app       # scaffold apps/<name>
bun run dev           # run the selected app and its watch tasks
bun run build         # build all current app workspaces
bun run check:fast    # local/pre-push gate
bun run check         # full release gate
bun run firebase:emulators  # local Firestore + Hosting (requires Java)
bun run firebase:deploy     # build, then deploy Rules/indexes + Hosting
```

Use the focused skills under `.agents/skills/` for stack-specific implementation details. Treat
their `apps/<name>` paths as placeholders for the selected application workspace.
