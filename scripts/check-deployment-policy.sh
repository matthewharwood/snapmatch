#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "deployment policy audit failed: $1" >&2
  exit 1
}

require_literal() {
  local file="$1"
  local literal="$2"
  local message="$3"

  grep -F -q -- "$literal" "$file" || fail "$message"
}

require_regex() {
  local file="$1"
  local pattern="$2"
  local message="$3"

  grep -E -q -- "$pattern" "$file" || fail "$message"
}

job_body() {
  local job="$1"

  awk -v job="$job" '
    $0 == "  " job ":" { inside = 1; next }
    inside && /^  [[:alnum:]_-]+:[[:space:]]*$/ { exit }
    inside { print }
  ' "$pages_workflow"
}

pages_workflow=".github/workflows/deploy.yml"
prepare_body="$(job_body prepare)"
build_body="$(job_body build)"
deploy_body="$(job_body deploy)"

require_literal "$pages_workflow" "name: optional-github-pages" \
  "the secondary Pages workflow must be named optional-github-pages"
require_literal /dev/stdin 'pages_enabled: ${{ steps.pages.outputs.enabled }}' \
  "the prepare job must publish the Pages opt-in decision" <<<"$prepare_body"
require_literal /dev/stdin 'PAGES_ENABLED: ${{ vars.PAGES_ENABLED }}' \
  "the Pages mirror must read the explicit PAGES_ENABLED repository variable" <<<"$prepare_body"
require_literal /dev/stdin 'if [ "$PAGES_ENABLED" = "true" ]; then' \
  "only the exact PAGES_ENABLED=true value may enable the mirror" <<<"$prepare_body"
require_literal /dev/stdin 'echo "enabled=false" >> "$GITHUB_OUTPUT"' \
  "the disabled Pages path must publish enabled=false" <<<"$prepare_body"

if grep -E -q 'actions/(configure-pages|upload-pages-artifact|deploy-pages)@' <<<"$prepare_body"; then
  fail "the always-running prepare job must not execute a Pages action"
fi

require_literal /dev/stdin \
  "if: needs.prepare.outputs.app_exists == 'true' && needs.prepare.outputs.pages_enabled == 'true'" \
  "the Pages build must stay behind both app-exists and explicit opt-in gates" <<<"$build_body"
require_literal /dev/stdin "uses: actions/configure-pages@v5" \
  "the gated build must configure the reviewed Pages target" <<<"$build_body"
require_literal /dev/stdin "uses: actions/upload-pages-artifact@v3" \
  "the gated build must upload the Pages artifact" <<<"$build_body"

require_literal /dev/stdin "needs: build" \
  "the Pages deploy must depend on the gated build" <<<"$deploy_body"
require_literal /dev/stdin "uses: actions/deploy-pages@v4" \
  "the deploy job must use the reviewed Pages deploy action" <<<"$deploy_body"

if grep -E -q 'always[[:space:]]*\(' <<<"$deploy_body"; then
  fail "the Pages deploy must not bypass a skipped build with always()"
fi

if grep -E -q '^[[:space:]]*enablement:[[:space:]]*true[[:space:]]*$' "$pages_workflow"; then
  fail "do not auto-enable Pages with configure-pages; configure the publishing source explicitly"
fi

if grep -F -q -- "firebase deploy" "$pages_workflow"; then
  fail "the optional Pages workflow must never masquerade as or invoke Firebase Hosting"
fi

require_regex package.json \
  '"firebase:deploy"[[:space:]]*:[[:space:]]*"firebase deploy --only hosting --project snapmatch-b9c4d"' \
  "the default Firebase deploy must remain Hosting-only"
require_regex package.json \
  '"firebase:deploy:auth"[[:space:]]*:[[:space:]]*"firebase deploy --only auth --project snapmatch-b9c4d"' \
  "Auth deployment must remain a separate explicit command"
require_regex package.json \
  '"firebase:deploy:hosting"[[:space:]]*:[[:space:]]*"firebase deploy --only hosting --project snapmatch-b9c4d"' \
  "the explicit Hosting deploy must remain Hosting-only"
require_regex package.json \
  '"firebase:deploy:production"[[:space:]]*:[[:space:]]*"VITE_FIREBASE_DOMAIN_SYNC_ENABLED=true firebase deploy --only hosting --project snapmatch-b9c4d"' \
  "the production Hosting deploy must explicitly enable domain synchronization"
require_regex package.json \
  '"firebase:deploy:firestore"[[:space:]]*:[[:space:]]*"firebase deploy --only firestore --project snapmatch-b9c4d"' \
  "Firestore deployment must remain a separate owner-approved command"

if ! bun -e '
  const config = await Bun.file("firebase.json").json();
  const providers = config.auth?.providers;
  if (!providers || providers.anonymous !== true || Object.keys(providers).length !== 1) {
    process.exit(1);
  }
'; then
  fail "Firebase Auth must declare only the anonymous provider under auth.providers"
fi
require_regex firebase.json \
  '"public"[[:space:]]*:[[:space:]]*"apps/web/dist/client"' \
  "Firebase Hosting must publish the built web client artifact"
require_regex firebase.json \
  '"predeploy"[[:space:]]*:[[:space:]]*\[[[:space:]]*"bun run build"[[:space:]]*\]' \
  "Firebase Hosting must build before release"
require_regex firebase.json \
  '"destination"[[:space:]]*:[[:space:]]*"/index.html"' \
  "Firebase Hosting must retain the SPA rewrite"

if ! bun -e '
  const config = await Bun.file("firebase.json").json();
  const rules = config.hosting?.headers;
  if (!Array.isArray(rules)) process.exit(1);

  const headerMap = (rule) =>
    new Map((rule.headers ?? []).map((header) => [header.key, header.value]));
  const cacheRules = rules.flatMap((rule) =>
    (rule.headers ?? [])
      .filter((header) => header.key === "Cache-Control")
      .map((header) => ({ source: rule.source, value: header.value })),
  );
  const expectedCacheRules = [
    { source: "**", value: "no-cache, no-store" },
    {
      source: "**/assets/**",
      value: "public,max-age=31536000,immutable",
    },
  ];
  const shellRuleIndex = rules.findIndex((rule) => {
    const headers = headerMap(rule);
    return (
      rule.source === "**" &&
      headers.get("Cache-Control") === "no-cache, no-store" &&
      headers.get("X-Content-Type-Options") === "nosniff" &&
      headers.get("Referrer-Policy") === "strict-origin-when-cross-origin"
    );
  });
  const assetRuleIndex = rules.findIndex((rule) => {
    const headers = headerMap(rule);
    return (
      rule.source === "**/assets/**" &&
      headers.get("Cache-Control") === "public,max-age=31536000,immutable"
    );
  });

  if (
    JSON.stringify(cacheRules) !== JSON.stringify(expectedCacheRules) ||
    shellRuleIndex < 0 ||
    assetRuleIndex <= shellRuleIndex
  ) {
    process.exit(1);
  }
'; then
  fail "Firebase Hosting must disable caching for extensionless SPA routes before overriding hashed assets as immutable"
fi

require_literal .agents/skills/nitro/SKILL.md \
  'There is no Firebase Hosting deploy workflow under `.github/workflows/` today.' \
  "the Nitro skill must distinguish the Pages workflow from Firebase deployment"
require_literal .agents/skills/nitro/SKILL.md \
  'use a clean temporary worktree detached at that' \
  "the Nitro skill must require deployment from freshly fetched origin/main"
require_literal .agents/skills/five-phase-pass/SKILL.md \
  'scripts/check-deployment-policy.sh' \
  "the five-phase pass must preserve the deployment policy gate"

for mirror in nitro five-phase-pass; do
  if ! cmp -s ".agents/skills/$mirror/SKILL.md" ".claude/skills/$mirror/SKILL.md"; then
    fail "$mirror skill mirrors must remain byte-identical"
  fi
done

if ! cmp -s .agents/skills/_OWNERSHIP_MATRIX.md .claude/skills/_OWNERSHIP_MATRIX.md; then
  fail "skill ownership-matrix mirrors must remain byte-identical"
fi

echo "deployment policy audit passed"
