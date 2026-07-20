# Snapmatch

Snapmatch is a generator-first monorepo for a local-first browser game. The repository starts
without an application workspace on purpose: create the game app when its name and first playable
slice are ready.

The template is optimized for rapid browser and iPad iteration, static deployment to GitHub Pages,
offline support, and persistent IndexedDB state. See [AGENTS.md](./AGENTS.md) for the architectural
rules that apply to generated apps.

## Toolchain

- Bun 1.3.13 and Node 25
- Turborepo
- TypeScript 7 through `@typescript/native-preview` (`tsgo`)
- React 19 and TanStack Start in SPA/prerender mode
- Tailwind CSS, Storybook, Playwright, Biome, and Stylelint
- Jotai, IndexedDB, and Zod
- anime.js and PixiJS for motion and canvas rendering
- Vite PWA for offline installation

## Repository state

There is currently no `apps/` workspace. Shared packages and the reusable app generator live in:

```text
packages/
  biome-config/       shared Biome rules
  schemas/            game-agnostic persisted-state examples
  stylelint-config/   shared Stylelint rules
  tsconfig/           shared strict TypeScript configuration
turbo/
  generators/         `bun run gen:app` source and app template
```

## Setup

```bash
nvm install
nvm use
bun install
```

The install step also installs the repository pre-push hook. Once an app exists, it installs the
Chromium binary used by that app's Playwright suite.

## Create the game app

Run the interactive generator:

```bash
bun run gen:app
```

Or pass a name directly:

```bash
bunx turbo gen app -- --args name=snapmatch
```

This creates `apps/<name>/` with the complete React, Storybook, Playwright, PWA, IndexedDB, and
GitHub Pages setup. Run `bun install` after generation so the new workspace is added to `bun.lock`.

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

## Quality gates

```bash
bun run check:fast
bun run check
```

Both gates verify the lockfile, render and lint the generator template, run Biome and Stylelint,
and execute the applicable workspace typechecks and tests. The full gate builds generated apps and
runs their complete Playwright suites; the fast gate runs their Storybook project only. Warnings are
treated as failures.

The pre-push hook runs `bun run check:fast`.

## Deployment

The Pages workflow reads the app name from the `PAGES_APP` repository variable and defaults to
`snapmatch`. If that workspace does not exist yet, the deployment job exits successfully without
publishing. Once `apps/<name>/package.json` exists, the workflow builds
`@snapmatch/<name>` and publishes `apps/<name>/dist/client`.

Optional repository variables:

- `PAGES_APP`
- `VITE_GAME_TITLE`
- `VITE_SITE_URL`
- `VITE_SITE_DESCRIPTION`
- `VITE_OG_IMAGE`
- `VITE_AUTHOR_NAME`
- `VITE_AUTHOR_URL`
- `VITE_TWITTER_HANDLE`

## Architectural pillars

1. Storybook-first: every component has a sibling story.
2. Zod-first: schemas are the source of truth for boundary and persisted types.
3. IDB-first: durable game state lives in IndexedDB, with Jotai as the in-memory view.
4. CLI-gate-first: a change is complete only when the relevant zero-warning gate passes.

