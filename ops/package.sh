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
# Every root module except tests is runtime code; every numbered migration ships (migrate.mjs applies them in order).
shopt -s nullglob
modules=()
for file in "$checkout"/*.mjs; do
  [[ "$file" == *.test.mjs ]] || modules+=("$file")
done
migrations=("$checkout"/db/[0-9][0-9][0-9]-*.sql)
(("${#modules[@]}")) && (("${#migrations[@]}")) || { echo 'Release sources are missing.' >&2; exit 1; }
install -m 0644 "$checkout/VERSION" "${modules[@]}" "$checkout/style.css" "$checkout/ops/getitall.service" "$stage/"
install -m 0644 "${migrations[@]}" "$stage/db/"
printf '%s\n' "$revision" > "$stage/REVISION"
printf '#!/bin/bash\nexec %q %q\n' "$node" "$release/app.mjs" > "$stage/start"
printf '#!/bin/bash\nexec %q %q "$@"\n' "$node" "$release/account-cli.mjs" > "$stage/account"
chmod 0755 "$stage/start" "$stage/account"
for file in "${modules[@]}"; do
  "$node" --check "$stage/${file##*/}"
done
