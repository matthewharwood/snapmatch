#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "remote-state boundary audit failed: $1" >&2
  exit 1
}

quiet_search() {
  local pattern="$1"
  shift

  if command -v rg >/dev/null 2>&1; then
    rg -q "$pattern" "$@"
  else
    grep -R -q -E "$pattern" "$@"
  fi
}

line_search() {
  local pattern="$1"
  shift

  if command -v rg >/dev/null 2>&1; then
    rg -n "$pattern" "$@"
  else
    grep -R -n -E "$pattern" "$@"
  fi
}

if command -v rg >/dev/null 2>&1; then
  direct_imports="$({ rg -n "from [\"']firebase/" \
    apps/*/app turbo/generators/templates/app/app \
    --glob '*.{ts,tsx}' \
    --glob '!**/state/remote/**' || true; })"
else
  direct_imports="$({ grep -R -n -E \
    --include='*.ts' \
    --include='*.tsx' \
    --exclude-dir='remote' \
    "from [\"']firebase/" \
    apps/*/app turbo/generators/templates/app/app || true; })"
fi
[[ -z "$direct_imports" ]] || {
  echo "$direct_imports" >&2
  fail "Firebase SDK imports must stay under app/state/remote"
}

if line_search 'persistentLocalCache|persistentMultipleTabManager' \
  apps/*/app turbo/generators/templates/app/app >/dev/null; then
  fail "Firestore persistence must remain memory-only; custom IDB owns durability"
fi

quiet_search 'memoryLocalCache\(\)' apps/web/app/state/remote/firebase-client.ts ||
  fail "the current app must initialize Firestore with memoryLocalCache()"
quiet_search 'memoryLocalCache\(\)' \
  turbo/generators/templates/app/app/state/remote/firebase-client.ts ||
  fail "the app template must initialize Firestore with memoryLocalCache()"

quiet_search 'MAX_GAME_PARTICIPANTS = 8' packages/schemas/src/domain.ts ||
  fail "the MVP room contract must remain capped at eight participants"
quiet_search 'MAX_GAME_AUDIENCE = MAX_GAME_PARTICIPANTS - 2' packages/schemas/src/domain.ts ||
  fail "the eight-seat room must reserve exactly two performer seats"
quiet_search 'PENDING_GAME_DURATION_MS = 60_000' packages/schemas/src/domain.ts ||
  fail "pending Games must keep the authoritative 60-second deadline"
quiet_search 'timestampMilliseconds\(session\.purgeAt\) <= leaseExpiresAt' \
  packages/schemas/src/domain.ts ||
  fail "active PlayerSessions must keep a non-null purge schedule beyond their lease"
quiet_search 'Active Game cleanup must remain later than its deadline and latest update' \
  packages/schemas/src/domain.ts ||
  fail "active Games must keep a purge schedule beyond pendingEndsAt"
quiet_search 'PLAYER\.\$\{suffix\}' apps/web/app/state/remote/snapmatch-session-runtime.ts ||
  fail "the current app must derive the automatic PLAYER.##### session label"
quiet_search 'PLAYER\.\$\{suffix\}' \
  turbo/generators/templates/app/app/state/remote/snapmatch-session-runtime.ts ||
  fail "the app template must derive the automatic PLAYER.##### session label"

quiet_search 'metadata\.fromCache \|\| metadata\.hasPendingWrites' \
  apps/web/app/state/remote/firestore-listener.ts ||
  fail "authoritative listeners must reject cached and latency-compensated snapshots"

quiet_search 'submittedAt: serverTimestamp\(\)' \
  apps/web/app/state/remote/snapmatch-command-transport.ts ||
  fail "remote commands must replace only submittedAt with a server timestamp"

quiet_search 'ownReceiptDocumentPath' \
  apps/web/app/state/remote/snapmatch-command-transport.ts ||
  fail "outbox acknowledgement must subscribe to the issuer's exact receipt path"

if line_search 'setDoc|addDoc|updateDoc|deleteDoc|writeBatch|runTransaction' \
  apps/web/app/state/remote/connection-check.ts \
  turbo/generators/templates/app/app/state/remote/connection-check.ts >/dev/null; then
  fail "the connectionChecks/web sentinel is read-only from browser code"
fi

quiet_search '^VITE_FIREBASE_DOMAIN_SYNC_ENABLED=false$' apps/web/.env ||
  fail "production-backed app configuration must keep domain sync behind the rollout flag"
quiet_search '^VITE_FIREBASE_DOMAIN_SYNC_ENABLED=false$' \
  turbo/generators/templates/app/.env ||
  fail "generated apps must default domain sync to disabled"

if command -v rg >/dev/null 2>&1; then
  credential_material="$({ rg -n \
    'firebase-admin|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|service_account' \
    apps packages turbo \
    --glob '!**/node_modules/**' || true; })"
else
  credential_material="$({ grep -R -n -E \
    --exclude-dir='node_modules' \
    'firebase-admin|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|service_account' \
    apps packages turbo || true; })"
fi

if [[ -n "$credential_material" ]]; then
  echo "$credential_material" >&2
  fail "Admin SDK or private credential material entered a browser/repository surface"
fi

echo "remote-state boundary audit passed"
