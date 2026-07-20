---
name: five-phase-pass
description: "Propagate a foundational Snapmatch change through the current app, generator template, rendered-template validation, root platform configuration, documentation, and a final cross-surface audit."
---

# Five-phase pass

Use this workflow when a shared app convention must remain aligned between a generated app and
`turbo/generators/templates/app/`. If no real app exists yet, skip phase 1 and treat the generator
template as the implementation source of truth.

Classify the change before editing. A remote-boundary change (Firebase SDK/configuration, Firestore
schemas or rules, synchronization, hosting, or deploy credentials) crosses app, template, root
platform, and documentation surfaces. It is not complete when only the working app passes.

## Phase 1 — current app

Resolve the selected workspace with `bun scripts/resolve-app-filter.ts`. Implement and validate the
change in that `apps/<name>` workspace. Do not assume a canonical app directory.

## Phase 2 — generator template

Apply the reusable form of the change under `turbo/generators/templates/app/`. Keep domain mechanics,
content, branding, and app-specific assets out of the template.

Update root-owned platform files in the same phase when the convention needs them. For Firebase work,
audit `firebase.json`, `.firebaserc`, `firestore.rules`, `firestore.indexes.json`, root scripts,
`.gitignore`, and CI/deploy workflows. Firebase Hosting is the canonical static target and must serve
the selected app's `apps/<app>/dist/client` artifact at `BASE_PATH=/`; GitHub Pages may remain an
optional secondary mirror.

## Phase 3 — rendered template

Run:

```bash
bash scripts/check-template.sh
```

The script renders an ignored `apps/test-project` through Turbo's real generator semantics, runs
Biome and TypeScript, then removes the generated directory. Never commit `apps/test-project`.

When invoking Turbo directly, the generator receives positional answers after `--args`:

```bash
bunx turbo gen app --args test-project
```

Do not use the stale `-- --args name=test-project` form; Turbo treats it as a different argument
shape. Prefer `bash scripts/check-template.sh` for the disposable validation render.

When the change affects dependencies, generate a temporary app, run `bun install`, and validate its
typecheck and relevant tests before deleting the temporary workspace and restoring `bun.lock` to the
real workspace set.

## Phase 4 — owning documentation

Update the README, AGENTS.md, and the focused skill that owns the changed convention. Examples must
use `apps/<name>` or a clearly generic sample app and the `@snapmatch/*` scope.

For remote-state changes, audit at least the `t3-env`, `idb`, `jotai`, `nitro`, and
`five-phase-pass` skills and their mirrors. State what is implemented now separately from the target
architecture. The current Firebase bootstrap proves connectivity through `connectionChecks/web`;
it does not by itself implement authentication, App Check, a Firestore-authoritative game model,
outbox delivery, or reconciliation.

## Phase 5 — audit and gate

Search for stale names, deleted workspace references, and drift between the real app and template.
For a remote boundary, also compare Firebase client initialization, public env schemas, Firestore
paths and rules, Hosting artifact paths, build-time env injection, emulator/deploy scripts, and
secret-ignore policy across every owning surface. Render the template and verify that it builds
without inheriting app-specific Firebase identifiers.
Then run the appropriate gate:

```bash
bun run check:fast
bun run check
```

Report any intentionally app-only or template-only differences. Do not copy game rules or content
into the reusable template merely to make trees identical. App-specific public Firebase project
identifiers may live in the selected app; the template must default to Firebase disabled and document
the required `VITE_FIREBASE_*` values. Admin SDK credentials and service-account material never
belong in either tree.
