#!/usr/bin/env bash
# GETITALL platform rollback (AGENTS.md section 5). Run through `bash ./getitall platform rollback [REVISION]`.
#
# Why it exists: a release that passed its health check can still misbehave; the owner needs one command back to
#   the release that ran before, without rebuilding anything.
# Purpose: switch `current` to an already-built release (the one deployed before the live one, or the revision
#   given), reinstall its systemd units, restart the API and worker, and verify /health reports that revision.
# Must never: roll the database back (migrations are additive, so the older release runs on the newer schema;
#   restoring a backup is a separate, deliberate step in SERVER_SETUP.md), rebuild, or touch the 0.16 build.
# Usage: sudo bash scripts/rollback.sh [40-character revision or unique prefix]
# Dependencies: releases built by scripts/deploy.sh, /opt/getitall-platform/history.log. Consumers: ./getitall.
set -euo pipefail

die() { echo "rollback: $*" >&2; exit 1; }
[[ $EUID == 0 ]] || die 'run bash ./getitall platform rollback.'
base=/opt/getitall-platform
units=(getitall-api.service getitall-worker.service)
exec 8>/run/lock/getitall-platform-release.lock
flock -n 8 || die 'another platform release is in progress.'
current="$(readlink "$base/current" || true)"
[[ -n "$current" ]] || die 'the platform is not installed.'
live="${current##*/}"

if [[ $# -ge 1 ]]; then
  matches=("$base"/releases/"$1"*)
  [[ ${#matches[@]} == 1 && -d "${matches[0]}" ]] || die "no single built release matches $1. Built: $(ls "$base/releases" | tr '\n' ' ')"
  target="${matches[0]##*/}"
else
  # The newest release recorded as deployed (or restored) before the live one, and still on disk.
  target="$(awk -v live="$live" '($2=="deployed"||$2=="restored"||$2=="rolled-back") && $3!=live {t=$3} END {print t}' "$base/history.log" 2>/dev/null || true)"
  [[ -n "$target" && -d "$base/releases/$target" ]] || die 'no earlier release recorded; give a revision.'
fi
[[ "$target" != "$live" ]] || die "$target is already live."

set -a; . /etc/getitall-platform/platform.env; set +a
host="${HOST:-127.0.0.1}"
[[ "$host" == 0.0.0.0 || "$host" == '::' ]] && host=127.0.0.1
url="http://$host:${PORT:-18990}/health"
release="$base/releases/$target"

ln -sfn "$release" "$base/.current.tmp" && mv -Tf "$base/.current.tmp" "$base/current"
for unit in "${units[@]}"; do install -m 0644 "$release/infra/systemd/$unit" "/etc/systemd/system/$unit"; done
systemctl daemon-reload
systemctl restart "${units[@]}"
for attempt in {1..30}; do
  if output="$(curl --noproxy '*' --fail --silent --max-time 2 "$url")" && [[ "$output" == *'"revision":"'"$target"'"'* ]]; then
    printf '%s rolled-back %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$target" "$(cat "$release/VERSION")" >> "$base/history.log"
    printf 'GETITALL platform rolled back to %s (%s); it is healthy at %s\n' "$(cat "$release/VERSION")" "$target" "$url"
    exit 0
  fi
  sleep 1
done
die "release $target did not become healthy. Check journalctl -u getitall-api -u getitall-worker."
