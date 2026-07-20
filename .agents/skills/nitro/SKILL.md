---
name: nitro
description: "Nitro v3 in Snapmatch — driven internally by TanStack Start, with Firebase Hosting as the canonical static target for `apps/<app>/dist/client` at `BASE_PATH=/` and GitHub Pages as an optional mirror."
license: MIT
---

Owns the static-build contract that emits `apps/<app>/dist/client/` for Firebase Hosting. **There is
no `apps/<app>/nitro.config.ts` file in Snapmatch** — Nitro v3 is driven internally by TanStack
Start's Vite plugin via `tanstackStart({ spa: …, prerender: … })`. Firebase Hosting is canonical;
GitHub Pages compatibility is an optional layer on the same artifact.

## When to invoke
- Touching `firebase.json`, a deploy workflow, `apps/<app>/package.json`'s `build` script, or
  `apps/<app>/vite.config.ts`'s `base` resolution.
- Adding or fixing the canonical `BASE_PATH=/` contract or an optional Pages mirror base path.
- Diagnosing a missing `404.html`, missing `.nojekyll`, or 404'd asset paths in the deployed site.
- Deciding which app in the monorepo gets published.

## Owns
- The `BASE_PATH` env contract — Firebase Hosting builds at `/`; only an optional Pages mirror uses a
  repository subpath.
- Root `firebase.json` Hosting configuration, including `public: apps/<app>/dist/client` and the SPA
  rewrite to `/index.html`.
- Optional post-build Pages compatibility files: `404.html` and `.nojekyll`. Firebase Hosting does
  not depend on either file.
- The deploy workflow's app selector, Turbo filter, artifact verification, and Hosting deploy step.
- The `prerender.failOnError: true` invariant — a missing prerender route fails CI (Pillar 4).

## Defers to
- `tanstack-start-spa-prerender` (Wave 3, forward) — for the *application-level* SPA + prerender switch (`tanstackStart({ spa: { enabled: true, prerender: { outputPath: "/index" } }, prerender: { enabled: true, crawlLinks: true } })`).
- `tanstack-router-pwa-deep-links` (Wave 3, forward) — for the Workbox navigation-fallback contract that resolves deep links offline against the prerendered shell.
- `vite` — for `vite.config.ts`'s `resolveBase()` helper that consumes `BASE_PATH`.
- `t3-env` — for public Firebase Web configuration and the build-time environment gate. Hosting CLI
  credentials are not browser env.
- `turborepo` — for `turbo run build --filter=@snapmatch/<app>` task ordering and the build cache.
- `bun-runtime` — for invoking `bun run build` and `bun install --frozen-lockfile` in CI.

## Snapmatch stack rules
- **There is no `apps/<app>/nitro.config.ts`.** TanStack Start's Vite plugin owns Nitro configuration. Don't introduce a standalone Nitro config — it duplicates and races with the framework-level config.
- **The static artifact lives at `apps/<app>/dist/client/`, NOT `.output/public/`.** Vite writes there
  directly via TanStack Start's SPA + prerender pipeline. Root `firebase.json` must point Hosting at
  this exact directory.
- **Pillar 4 (CLI-gate-first):** the build is part of `bun run build` and any prerender error MUST fail the gate (`tanstackStart({ prerender: { failOnError: true } })`).
- **Firebase Hosting is canonical and builds with `BASE_PATH=/`.** Hosting serves from a dedicated
  domain root and its SPA rewrite handles deep links. Never build the canonical artifact with a
  repository-name base path.
- An optional GitHub Pages mirror may drive `BASE_PATH` from
  `actions/configure-pages@v5`'s `base_path` output. That Pages value must never leak into the
  Firebase Hosting build.
- The optional Pages workflow runs only when the repository variable `PAGES_ENABLED` is exactly
  `true`, after Pages is configured with GitHub Actions as its publishing source. Otherwise it skips
  cleanly and must not fail a `main` push. Do not set `enablement: true` with the default
  `GITHUB_TOKEN`—the action requires a separate token with repository/Pages administration
  permission for enablement.
- The package is `nitro` (v3), not `nitropack` (v2). Imports come from `nitro` / `nitro/vite` / `nitro/storage` if you ever need them — but you generally won't, because TanStack Start mediates.
- The Hosting deploy publishes one selected app per run. Keep the workflow selector and
  `firebase.json.hosting.public` aligned; fail before deploy if that artifact does not exist.
- The default `firebase:deploy` is Hosting-only. Domain Rules/index deployment and
  `VITE_FIREBASE_DOMAIN_SYNC_ENABLED=true` are separate, explicit owner-approved rollout actions;
  never couple them to a static artifact publish.
- Firebase Hosting is static infrastructure, not an application backend. Do not add Nitro server
  handlers or claim that Auth, App Check, or Firestore reconciliation exists because Hosting works.
  Snapmatch's anonymous Auth/sync implementation is a separate browser boundary, not a Nitro feature.

## Patterns

### `apps/<app>/vite.config.ts` — base-path resolver
```ts
function resolveBase(): string {
  const raw = process.env.BASE_PATH;
  if (!raw || raw === "/") return "/";
  return raw.endsWith("/") ? raw : `${raw}/`;
}

export default defineConfig(async ({ mode }) => {
  Object.assign(process.env, loadEnv(mode, process.cwd(), ""));
  await import("./app/env");
  return {
    base: resolveBase(),
    plugins: [
      tanstackStart({
        srcDirectory: "app",
        spa: { enabled: true, prerender: { outputPath: "/index" } },
        prerender: {
          enabled: true,
          crawlLinks: true,
          autoSubfolderIndex: true,
          failOnError: true,
        },
      }),
      // ... VitePWA, Tailwind, etc.
    ],
  };
});
```
Local dev and canonical Firebase Hosting: `BASE_PATH=/` (or unset) → `/`. An optional GitHub Pages
mirror: `BASE_PATH=/snapmatch` → `/snapmatch/`.

### `apps/<app>/package.json` — build script
```json
"build": "vite build && cp dist/client/index.html dist/client/404.html && touch dist/client/.nojekyll"
```
The `cp` and `.nojekyll` marker keep the same artifact compatible with an optional GitHub Pages
mirror. Firebase Hosting ignores `.nojekyll` and uses the rewrite in `firebase.json`; neither file is
load-bearing for the canonical target.

### Root `firebase.json` — canonical Hosting target
```json
{
  "hosting": {
    "public": "apps/web/dist/client",
    "ignore": ["firebase.json", "**/.*", "**/node_modules/**"],
    "rewrites": [{ "source": "**", "destination": "/index.html" }]
  }
}
```
Use the selected app in place of `web`. The rewrite serves the SPA shell for a direct navigation;
static asset files still win before the rewrite. Keep Firestore rules/index config in the same root
Firebase configuration when Firestore is enabled.

### Canonical Firebase Hosting build and deploy
```yaml
env:
  APP: web

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version-file: ".nvmrc" }
      - uses: oven-sh/setup-bun@v2
        with: { bun-version-file: "package.json" }

      - run: bun install --frozen-lockfile
      - run: bunx playwright install --with-deps chromium
      - run: bun run check
      - name: Build ${{ env.APP }}
        env:
          BASE_PATH: /
        run: bun run build --filter=@snapmatch/${{ env.APP }}
      - run: test -f "apps/${APP}/dist/client/index.html"
      - run: bunx firebase deploy --only hosting --project "${{ vars.FIREBASE_PROJECT_ID }}"
        env:
          GOOGLE_APPLICATION_CREDENTIALS: ${{ runner.temp }}/firebase-service-account.json
```
This is the contract, not a complete credential bootstrap: create the temporary credentials file from
an encrypted CI secret (or use workload identity) in a preceding step and remove it afterward. Never
commit service-account JSON, put it in `VITE_*`, or print it. A local authenticated Firebase CLI may
deploy the same verified artifact. The project ID is public configuration; the credential is not.

### Optional GitHub Pages mirror

If the repository keeps a Pages mirror, run a separate build whose `BASE_PATH` comes from
`actions/configure-pages@v5`, then upload `apps/<app>/dist/client` with
`actions/upload-pages-artifact@v3` and deploy with `actions/deploy-pages@v4`. That workflow is
secondary; it must not redefine the canonical artifact path or Firebase root-base contract.

### Add a route to the prerender list
Crawled links from the home page are picked up automatically (`crawlLinks: true`). For routes the crawler can't reach (islands, dynamic links), pass them explicitly via TanStack Start's `prerender.routes`:
```ts
tanstackStart({
  prerender: {
    enabled: true,
    crawlLinks: true,
    failOnError: true,
    routes: ["/games/sample", "/games/sample/level-1"],
  },
});
```

### Custom domain

A Firebase Hosting custom domain still builds at `BASE_PATH=/`. Domain mapping is Hosting
infrastructure and does not require application code changes.

## Anti-patterns
- **Don't create `apps/<app>/nitro.config.ts`** — TanStack Start drives Nitro; a standalone config duplicates and races with framework-level config.
- **Don't reference `.output/public`** — that's the upstream Nitro doc default, but TanStack Start's SPA mode writes to `dist/client/` instead. The deploy workflow uploads from `apps/<app>/dist/client/`, not `.output/public/`.
- **Don't import from `nitropack`** — that's v2; v3 is `nitro` / `nitro/vite` / `nitro/storage`.
- **Don't hardcode `/snapmatch/` (or any repository name) into the canonical build.** Firebase Hosting
  uses `BASE_PATH=/`; a Pages-only build may receive a dynamic subpath.
- **Don't rely on `404.html` as Firebase's SPA fallback** — configure the Hosting rewrite to
  `/index.html`. Keep `404.html` only for the optional Pages mirror.
- **Don't introduce `serverHandlers`, `routeRules.cache`, `routeRules.swr`, `routeRules.proxy`, or
  `useStorage`** — Firebase Hosting serves static files; these need a deliberately authorized server
  runtime.
- **Don't set `prerender.failOnError: false`** to make a build pass — the missing route is the bug, fix the route.
- **Don't commit Firebase CLI credentials or service-account JSON.** `.firebaserc`, `firebase.json`,
  Firestore rules, indexes, and public web identifiers are configuration; credentials are not.

## Triggers on
nitro, firebase hosting, firebase.json, github_pages, BASE_PATH, baseURL, prerender, SPA fallback,
404.html, .nojekyll, dist/client, configure-pages, deploy-pages, upload-pages-artifact
