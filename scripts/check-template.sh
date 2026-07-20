#!/usr/bin/env bash
# Render the app through Turbo's real generator semantics, then lint and
# typecheck the result. This catches Handlebars rendering defects before they
# are copied into a real game app.
set -euo pipefail

DEST="apps/test-project"

cleanup() {
  rm -rf "$DEST"
  rmdir apps 2>/dev/null || true
}
trap cleanup EXIT

rm -rf "$DEST"
bunx turbo gen app --args test-project

bun x biome ci --vcs-use-ignore-file=false "$DEST"
if [[ ! -d apps/web/node_modules ]]; then
  echo "error: apps/web dependencies are missing; run bun install first" >&2
  exit 1
fi
ln -s ../web/node_modules "$DEST/node_modules"
bun x tsgo --noEmit -p "$DEST/tsconfig.json"
(
  cd "$DEST"
  bun test app/
)
