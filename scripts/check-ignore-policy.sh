#!/usr/bin/env bash
set -euo pipefail

required_ignored_paths=(
  ".idea/workspace.xml"
  ".firebase/hosting.cache"
  ".firebase-emulator-data/firestore_export/metadata"
  "apps/web/.env.local"
  "apps/web/.env.production.local"
  "firebase-debug.log"
  "firestore-debug.log"
  "service-account.json"
  "firebase-adminsdk-example.json"
  "application_default_credentials.json"
  "credentials/firebase.json"
  "secrets/firebase-token.txt"
  "private-key.pem"
)

for candidate in "${required_ignored_paths[@]}"; do
  if ! git check-ignore --quiet --no-index "$candidate"; then
    echo "ignore policy missing for $candidate" >&2
    exit 1
  fi
done

if command -v rg >/dev/null 2>&1; then
  forbidden_tracked="$({ git ls-files | rg \
    '(^|/)(\.idea|\.firebase|\.firebase-emulator-data|credentials|secrets)(/|$)|(^|/)(service-account[^/]*|firebase-adminsdk-[^/]*|application_default_credentials|credentials)\.json$|\.(pem|key|p12|pfx)$' || true; })"
else
  forbidden_tracked="$({ git ls-files | grep -E \
    '(^|/)(\.idea|\.firebase|\.firebase-emulator-data|credentials|secrets)(/|$)|(^|/)(service-account[^/]*|firebase-adminsdk-[^/]*|application_default_credentials|credentials)\.json$|\.(pem|key|p12|pfx)$' || true; })"
fi

if [[ -n "$forbidden_tracked" ]]; then
  echo "forbidden local or credential material is tracked:" >&2
  echo "$forbidden_tracked" >&2
  exit 1
fi

echo "ignore and credential policy passed"
