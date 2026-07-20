---
name: five-phase-pass
description: "Propagate a foundational Snapmatch change through an existing app, the generator template, template validation, documentation, and a final cross-surface audit."
---

# Five-phase pass

Use this workflow when a shared app convention must remain aligned between a generated app and
`turbo/generators/templates/app/`. If no real app exists yet, skip phase 1 and treat the generator
template as the implementation source of truth.

## Phase 1 — current app

Resolve the selected workspace with `bun scripts/resolve-app-filter.ts`. Implement and validate the
change in that `apps/<name>` workspace. Do not assume a canonical app directory.

## Phase 2 — generator template

Apply the reusable form of the change under `turbo/generators/templates/app/`. Keep domain mechanics,
content, branding, and app-specific assets out of the template.

## Phase 3 — rendered template

Run:

```bash
bash scripts/check-template.sh
```

The script renders an ignored `apps/test-project`, substitutes generator tokens, runs Biome, and
removes the generated directory. Never commit `apps/test-project`.

When the change affects dependencies, generate a temporary app, run `bun install`, and validate its
typecheck and relevant tests before deleting the temporary workspace and restoring `bun.lock` to the
real workspace set.

## Phase 4 — owning documentation

Update the README, AGENTS.md, and the focused skill that owns the changed convention. Examples must
use `apps/<name>` or a clearly generic sample app and the `@snapmatch/*` scope.

## Phase 5 — audit and gate

Search for stale names, deleted workspace references, and drift between the real app and template.
Then run the appropriate gate:

```bash
bun run check:fast
bun run check
```

Report any intentionally app-only or template-only differences. Do not copy game rules or content
into the reusable template merely to make trees identical.

