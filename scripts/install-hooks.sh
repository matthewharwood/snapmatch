#!/usr/bin/env bash
# Install repo git hooks. Idempotent — safe to re-run on every `bun install`.
# Pillar 4: pre-push runs `bun run check:fast` (everything except the
# app/app-offline Playwright projects, which need a fresh build to be
# meaningful — those run in CI). Skip with `git push --no-verify` only
# when intentionally pushing a WIP branch.
set -euo pipefail

# Skip if not a git working tree (e.g. tarball install).
if [ ! -d .git ] && [ ! -f .git ]; then
  exit 0
fi

GIT_DIR=$(git rev-parse --git-dir 2>/dev/null || echo .git)
HOOKS_DIR="$GIT_DIR/hooks"
mkdir -p "$HOOKS_DIR"

cat > "$HOOKS_DIR/pre-push" <<'HOOK'
#!/usr/bin/env bash
# Auto-managed by scripts/install-hooks.sh — re-run `bun install` to update.
exec bun run check:fast
HOOK
chmod +x "$HOOKS_DIR/pre-push"

echo "✓ pre-push hook installed → $HOOKS_DIR/pre-push"

# Install Chromium from the first generated app that has Playwright available.
# A brand-new generator-only repository has no app yet, so this safely no-ops.
for manifest in apps/*/package.json; do
  [ -f "$manifest" ] || continue
  app_dir=$(dirname "$manifest")
  if [ -d "$app_dir/node_modules/@playwright/test" ] || [ -d node_modules/@playwright/test ]; then
    (cd "$app_dir" && bun x --bun playwright install chromium) || \
      echo "⚠ Playwright browser install failed — run \`cd $app_dir && bun x playwright install chromium\` manually before pushing"
    break
  fi
done
