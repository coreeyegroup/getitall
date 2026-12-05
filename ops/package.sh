#!/usr/bin/env bash
set -euo pipefail

checkout="$1"
stage="$2"
release="$3"
node="$4"
revision="$5"

[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid release revision.' >&2; exit 1; }
mkdir -- "$stage"
install -d -m 0755 "$stage/db"
install -m 0644 "$checkout/VERSION" "$checkout/app.mjs" "$checkout/store.mjs" \
  "$checkout/backup.mjs" "$checkout/product-pilot.mjs" "$checkout/product-pages.mjs" \
  "$checkout/service-pilot.mjs" "$checkout/service-pages.mjs" \
  "$checkout/access-gateway.mjs" "$checkout/accounts.mjs" "$checkout/account-control.mjs" "$checkout/account-cli.mjs" \
  "$checkout/rollout.mjs" "$checkout/dashboard-data.mjs" "$checkout/dashboard-pages.mjs" "$checkout/style.css" "$checkout/ops/getitall.service" "$stage/"
install -m 0644 "$checkout/db/001-foundation.sql" "$checkout/db/002-product-pilot.sql" "$checkout/db/003-service-pilot.sql" "$checkout/db/004-city-rollout.sql" "$checkout/db/005-named-access.sql" "$checkout/db/006-admin-access.sql" "$stage/db/"
printf '%s\n' "$revision" > "$stage/REVISION"
printf '#!/bin/bash\nexec %q %q\n' "$node" "$release/app.mjs" > "$stage/start"
printf '#!/bin/bash\nexec %q %q "$@"\n' "$node" "$release/account-cli.mjs" > "$stage/account"
chmod 0755 "$stage/start" "$stage/account"
"$node" --check "$stage/app.mjs"
"$node" --check "$stage/store.mjs"
"$node" --check "$stage/backup.mjs"
"$node" --check "$stage/product-pilot.mjs"
"$node" --check "$stage/product-pages.mjs"
"$node" --check "$stage/service-pilot.mjs"
"$node" --check "$stage/service-pages.mjs"
"$node" --check "$stage/rollout.mjs"
"$node" --check "$stage/dashboard-data.mjs"
"$node" --check "$stage/dashboard-pages.mjs"
"$node" --check "$stage/accounts.mjs"
"$node" --check "$stage/account-control.mjs"
"$node" --check "$stage/account-cli.mjs"
"$node" --check "$stage/access-gateway.mjs"
