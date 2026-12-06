#!/usr/bin/env bash
# Deploy the checked-out main to this Ubuntu server (AGENTS.md section 5). Template: finalised in Build Phase 0.
#
# Why it exists: one safe, repeatable update path for every release, whichever agent built it.
# Purpose: refuse unsafe states, back up the database, install, build, migrate, restart, health-check the exact
#          version, and roll the code back automatically when the new version does not come up healthy.
# Must never: run as root, deploy a branch other than main, deploy local changes, delete a backup it just made,
#             or roll the database back (migrations are additive; the previous release runs on the new schema).
# Dependencies: git, Node.js and npm (version in .nvmrc), pg_dump, systemd units getitall-api and getitall-worker,
#               settings in /etc/getitall/getitall.env (DATABASE_URL, PORT). Consumers: the owner, scripts/rollback.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
die() { echo "deploy: $*" >&2; exit 1; }
[[ $(id -u) != 0 ]] || die 'run as the repository user; sudo is asked for restarts.'

ENV_FILE=${GETITALL_ENV_FILE:-/etc/getitall/getitall.env}
STATE=${GETITALL_STATE_DIR:-/var/lib/getitall}
SERVICES=(getitall-api getitall-worker)
KEEP_BACKUPS=${GETITALL_KEEP_BACKUPS:-14}
[[ -r $ENV_FILE ]] || die "cannot read $ENV_FILE"
set -a; . "$ENV_FILE"; set +a
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:${PORT:-8080}/health}

exec 9>"$STATE/deploy.lock"; flock -n 9 || die 'another deploy or rollback is running.'

[[ $(git branch --show-current) == main ]] || die 'checkout is not on main.'
[[ -z $(git status --porcelain) ]] || die 'checkout has local changes.'
git fetch --quiet origin main
[[ $(git rev-parse HEAD) == $(git rev-parse origin/main) ]] || die 'checkout is not the tip of origin/main; run git pull --ff-only origin main.'

target=$(git rev-parse HEAD); version=$(tr -d '[:space:]' < VERSION)
previous=$(cat "$STATE/deployed-commit" 2>/dev/null || true)
echo "deploy: $version ($target), previous ${previous:-none}"

build_and_restart() {
  npm ci --no-audit --no-fund
  npm run build
  npm run migrate
  sudo systemctl restart "${SERVICES[@]}"
}
healthy() {
  local want=$1
  for _ in $(seq 1 30); do
    if curl -fsS --max-time 3 "$HEALTH_URL" 2>/dev/null | grep -q "\"version\":\"$want\""; then return 0; fi
    sleep 2
  done
  return 1
}

mkdir -p "$STATE/backups"
backup="$STATE/backups/getitall-$(date -u +%Y%m%dT%H%M%SZ)-$version.dump"
pg_dump --format=custom --file="$backup" "$DATABASE_URL"
echo "deploy: backup $backup"
ls -1t "$STATE"/backups/getitall-*.dump | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm --

if build_and_restart && healthy "$version"; then
  echo "$target" > "$STATE/deployed-commit"
  echo "$(date -u +%FT%TZ) deployed $version $target" >> "$STATE/deploy-history.log"
  echo "deploy: OK $version is live"
  exit 0
fi

echo "deploy: $version failed its health check; rolling the code back" >&2
[[ -n $previous ]] || die 'no previous release recorded; fix forward or restore by hand (see deploy-history.log).'
git reset --hard --quiet "$previous"
prev_version=$(tr -d '[:space:]' < VERSION)
if build_and_restart && healthy "$prev_version"; then
  echo "$(date -u +%FT%TZ) rolled back $version to $prev_version $previous" >> "$STATE/deploy-history.log"
  die "rolled back to $prev_version. The database keeps the new migrations (additive). Next: git switch main && git pull --ff-only origin main after a fix."
fi
die "rollback also failed. Check: journalctl -u getitall-api -n 200; backup is $backup"
