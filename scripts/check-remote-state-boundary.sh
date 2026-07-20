#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "remote-state boundary audit failed: $1" >&2
  exit 1
}

direct_imports="$({ rg -n "from [\"']firebase/" \
  apps/*/app turbo/generators/templates/app/app \
  --glob '*.{ts,tsx}' \
  --glob '!**/state/remote/**' || true; })"
[[ -z "$direct_imports" ]] || {
  echo "$direct_imports" >&2
  fail "Firebase SDK imports must stay under app/state/remote"
}

if rg -n 'persistentLocalCache|persistentMultipleTabManager' \
  apps/*/app turbo/generators/templates/app/app >/dev/null; then
  fail "Firestore persistence must remain memory-only; custom IDB owns durability"
fi

rg -q 'memoryLocalCache\(\)' apps/web/app/state/remote/firebase-client.ts ||
  fail "the current app must initialize Firestore with memoryLocalCache()"
rg -q 'memoryLocalCache\(\)' \
  turbo/generators/templates/app/app/state/remote/firebase-client.ts ||
  fail "the app template must initialize Firestore with memoryLocalCache()"

rg -q 'metadata\.fromCache || metadata\.hasPendingWrites' \
  apps/web/app/state/remote/firestore-listener.ts ||
  fail "authoritative listeners must reject cached and latency-compensated snapshots"

rg -q 'submittedAt: serverTimestamp\(\)' \
  apps/web/app/state/remote/snapmatch-command-transport.ts ||
  fail "remote commands must replace only submittedAt with a server timestamp"

rg -q 'ownReceiptDocumentPath' \
  apps/web/app/state/remote/snapmatch-command-transport.ts ||
  fail "outbox acknowledgement must subscribe to the issuer's exact receipt path"

if rg -n 'setDoc|addDoc|updateDoc|deleteDoc|writeBatch|runTransaction' \
  apps/web/app/state/remote/connection-check.ts \
  turbo/generators/templates/app/app/state/remote/connection-check.ts >/dev/null; then
  fail "the connectionChecks/web sentinel is read-only from browser code"
fi

rg -q '^VITE_FIREBASE_DOMAIN_SYNC_ENABLED=false$' apps/web/.env ||
  fail "production-backed app configuration must keep domain sync behind the rollout flag"
rg -q '^VITE_FIREBASE_DOMAIN_SYNC_ENABLED=false$' \
  turbo/generators/templates/app/.env ||
  fail "generated apps must default domain sync to disabled"

if rg -n 'firebase-admin|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|service_account' \
  apps packages turbo \
  --glob '!**/node_modules/**' >/dev/null; then
  fail "Admin SDK or private credential material entered a browser/repository surface"
fi

echo "remote-state boundary audit passed"
