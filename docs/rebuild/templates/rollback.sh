#!/usr/bin/env bash
# Roll the running code back to the previous deployed release or a chosen tag (AGENTS.md section 5). Template:
# finalised in Build Phase 0.
#
# Why it exists: a release that passed its health check can still misbehave; the owner needs one command back.
# Purpose: check out an earlier release, build, restart and health-check it.
# Must never: roll the database back (restore from a backup is a separate, deliberate step), or run as root.
# Usage: bash scripts/rollback.sh            (the release before the current one, from deploy-history.log)
#        bash scripts/rollback.sh v0.18.0    (a tag)
# Dependencies: as scripts/deploy.sh. Consumers: the owner.
set -euo pipefail
cd "$(dirname "$0")/.."
die() { echo "rollback: $*" >&2; exit 1; }
[[ $(id -u) != 0 ]] || die 'run as the repository user.'
ENV_FILE=${GETITALL_ENV_FILE:-/etc/getitall/getitall.env}
STATE=${GETITALL_STATE_DIR:-/var/lib/getitall}
set -a; . "$ENV_FILE"; set +a
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:${PORT:-8080}/health}
exec 9>"$STATE/deploy.lock"; flock -n 9 || die 'another deploy or rollback is running.'
[[ -z $(git status --porcelain) ]] || die 'checkout has local changes.'

if [[ $# -ge 1 ]]; then
  git fetch --quiet --tags origin
  target=$(git rev-parse "$1^{commit}")
else
  target=$(grep ' deployed ' "$STATE/deploy-history.log" | tail -n 2 | head -n 1 | awk '{print $4}')
  [[ -n $target ]] || die 'no earlier release in deploy-history.log; give a tag.'
  [[ $target != "$(cat "$STATE/deployed-commit" 2>/dev/null)" ]] || die 'only one release recorded; give a tag.'
fi
git reset --hard --quiet "$target"
version=$(tr -d '[:space:]' < VERSION)
npm ci --no-audit --no-fund && npm run build
sudo systemctl restart getitall-api getitall-worker
for _ in $(seq 1 30); do
  if curl -fsS --max-time 3 "$HEALTH_URL" 2>/dev/null | grep -q "\"version\":\"$version\""; then
    echo "$target" > "$STATE/deployed-commit"
    echo "$(date -u +%FT%TZ) rolled back to $version $target" >> "$STATE/deploy-history.log"
    echo "rollback: OK $version is live. To return to the latest: git switch main && git pull --ff-only origin main && bash scripts/deploy.sh"
    exit 0
  fi
  sleep 2
done
die "$version did not become healthy. Check: journalctl -u getitall-api -n 200"
