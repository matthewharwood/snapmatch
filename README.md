# Snapmatch

Snapmatch is a generator-first monorepo for a multiplayer browser game. The active app is
`apps/web`; the same conventions remain reusable through `turbo/generators/templates/app`.

The app is a prerendered static SPA hosted on Firebase Hosting. Firebase is connected through a
small browser-only boundary, and Firestore currently contains only an immutable connectivity
sentinel. The complete Firestore-authoritative game-state and reconciliation flow is designed in
the Snapmatch Linear project but is not implemented by this bootstrap.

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
  schemas/            game-agnostic persisted-state examples
  stylelint-config/   shared Stylelint rules
  tsconfig/           shared strict TypeScript configuration
turbo/
  generators/         `bun run gen:app` source and app template
firebase.json         Hosting, Firestore, and Emulator Suite configuration
firestore.rules       deny-by-default production Rules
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
Firebase browser boundary. Run `bun install` after generation so the workspace enters `bun.lock`.
The template is Firebase-disabled by default; project-specific configuration belongs in the real
app, never in the reusable template.

## Firebase configuration

The Snapmatch Web SDK configuration is committed as `VITE_FIREBASE_*` values in `apps/web/.env` and
validated by t3-env/Zod during Vite config loading. These browser values identify the Firebase
project and are public by design; Firestore Security Rules provide authorization.

Never put service-account JSON, Admin SDK credentials, `FIREBASE_TOKEN`, private keys, or any other
secret in a `VITE_*` variable or committed `.env*` file. Local overrides belong in
`apps/web/.env.local`, which is ignored.

On page load, the home route performs a bounded Firestore proof:

- read `connectionChecks/web` directly;
- create it once with only a server timestamp if it does not exist;
- re-read and display the connected Firebase project;
- deny list, update, delete, every other document, and every other write in `firestore.rules`.

This sentinel is not authentication and does not authorize player or game state. Anonymous Auth,
App Check, domain collections, revisions, commands, and reconciliation remain later work.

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

To use the local Firestore/Hosting emulators, start the suite in one terminal and point the browser
SDK at it in another:

```bash
bun run firebase:emulators
VITE_FIREBASE_USE_EMULATORS=true VITE_FIREBASE_PROJECT_ID=demo-snapmatch bun run dev
```

The Firestore emulator requires Java. The `demo-snapmatch` project ID prevents accidental fallback
to live resources.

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

Firebase Hosting is canonical and serves `apps/web/dist/client` at
`https://snapmatch-b9c4d.web.app/`. Deploy repository-owned Rules/indexes and the static artifact:

```bash
bun run firebase:deploy
```

The Hosting predeploy hook runs the production build. Use the focused
`firebase:deploy:firestore` or `firebase:deploy:hosting` scripts when isolating a deployment.
`BASE_PATH` must be unset or `/` for Firebase Hosting.

`.github/workflows/deploy.yml` remains an optional GitHub Pages mirror and defaults to `apps/web`;
it is not the canonical production host.

## State ownership

The target state flow is Firestore remote authority → validated IDB replica → Jotai projection.
Local commands optimistically update Jotai, persist to an IDB outbox, synchronize to Firestore, and
then reconcile the acknowledged remote revision back through IDB and Jotai. Firestore's transport
cache remains memory-only so it does not compete with the application-owned IDB replica.

Today, only the Firebase boundary and connectivity sentinel exist. The sample progress/settings
atoms are still local IDB scaffolding; do not describe them as synchronized remote state.

## Architectural pillars

1. Storybook-first: every component has a sibling story.
2. Zod-first: schemas are the source of truth for boundary and persisted types.
3. Remote-first, locally resilient: Firestore owns committed shared state; IDB is the durable
   replica/outbox; Jotai is the reactive and optimistic projection.
4. CLI-gate-first: a change is complete only when the relevant zero-warning gate passes.
