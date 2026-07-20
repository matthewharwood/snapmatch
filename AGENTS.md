# AGENTS.md

Guidance for coding agents working in the Snapmatch repository.

## Project context

Snapmatch is a local-first browser game built for fast iteration on desktop and iPad. It has no
backend: runtime state is stored in the browser, and production is a static GitHub Pages deployment.
The repository is generator-first and intentionally has no application workspace until
`bun run gen:app` creates one under `apps/<name>`.

## Stack

- Bun 1.3.13 for package management, scripts, and unit tests
- Node 25 for tooling that requires Node
- Turborepo workspaces
- TypeScript 7 through `@typescript/native-preview` (`tsgo`)
- React 19 with the React Compiler
- TanStack Start in SPA mode with full prerendering
- Vite, Tailwind CSS, Storybook, and Playwright
- Jotai for state and IndexedDB through `idb` for persistence
- Zod 4 for runtime schemas and inferred TypeScript types
- anime.js 4 for DOM motion and PixiJS 8 for canvas rendering
- Vite PWA/Workbox for offline installation
- Biome, Stylelint, SonarJS, React Doctor, and Fallow for quality checks

Do not introduce a backend or a second state-management system without explicit approval.

## Four pillars

### 1. Storybook-first

Every `*.tsx` component ships with a sibling `*.stories.tsx`. Build and verify the smallest useful
component in Storybook before composing it into a route. Each story must have a Playwright story
test in the generated app.

### 2. Zod-first

Schemas are the source of truth for component props, persisted records, environment values, route
params, and boundary inputs. Derive types with `z.infer`; do not duplicate schema shapes as manual
types. Parse boundary input and durable state before use.

### 3. IDB-first

IndexedDB is the source of truth for durable game state. Jotai is the reactive in-memory view.
Generated apps hydrate persisted state once at the root, validate every write, debounce IDB writes,
and use `BroadcastChannel` to refresh other tabs. Ephemeral focus, hover, and animation state may use
React state; progress, settings, content, and other player-visible state may not.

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
- Keep TanStack Router error and not-found boundaries wired at both the root route and router levels.
- During prerender, error boundaries must rethrow so build-time failures cannot become static error
  pages.
- The service worker owns assets only. It must not read or write application IndexedDB state.
- Precache the app shell and test offline deep links with Playwright.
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
`apps/test-project` and lints it; that directory is ignored and must never be committed.

Root `dev` resolves `SNAPMATCH_APP_FILTER`, then `SNAPMATCH_APP`, then the only app workspace. It
fails with a helpful message when no app exists or several apps exist without an explicit choice.

## Testing

- Unit-test pure logic with `bun:test`, colocated as `*.test.ts`.
- Use Playwright story tests for component behavior.
- Use Playwright app tests for route-level workflows and persistence.
- Use the offline Playwright project for service-worker and deep-link behavior.
- Use real IndexedDB in browser tests; do not replace it with a mock.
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
```

Use the focused skills under `.agents/skills/` for stack-specific implementation details. Treat
their `apps/<name>` paths as placeholders for the selected application workspace.

