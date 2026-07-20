#!/usr/bin/env bash
# Render the app generator into an ignored workspace and lint the result.
# This catches syntax, formatting, and Biome regressions before they are copied
# into a real game app. Type, SonarJS, and Playwright checks run once an app
# workspace exists and its dependencies are installed.
set -euo pipefail

TEMPLATE_SRC="turbo/generators/templates/app"
DEST="apps/test-project"

cleanup() {
  rm -rf "$DEST"
  rmdir apps 2>/dev/null || true
}
trap cleanup EXIT

rm -rf "$DEST"
mkdir -p apps
cp -R "$TEMPLATE_SRC" "$DEST"

find "$DEST" -type f \( \
  -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.mjs' \
  -o -name '*.json' -o -name '*.jsonc' -o -name '*.html' -o -name '*.svg' \
  -o -name '*.txt' -o -name '.env' -o -name '.env.example' \
\) -print0 | while IFS= read -r -d '' file; do
  bun -e '
    const fs = require("fs");
    const path = process.argv[1];
    let source = fs.readFileSync(path, "utf8");
    source = source.replaceAll("{{name}}", "test-project")
      .replaceAll("{{{{raw}}}}", "")
      .replaceAll("{{{{/raw}}}}", "");
    fs.writeFileSync(path, source);
  ' "$file"
done

bun x biome ci --vcs-use-ignore-file=false "$DEST"

