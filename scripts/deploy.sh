#!/usr/bin/env bash
# GETITALL platform deploy (AGENTS.md section 5). Run through `bash ./getitall platform update`, never directly.
#
# Why it exists: the owner updates the server with one command, and a bad release must never stay live.
# Purpose: build an immutable release (API, worker and the static console) of one main revision under /opt/getitall-platform/releases/<revision>;
#   back up and migrate the database when one is configured; switch the `current` link; restart the API and worker;
#   keep the release only if /health reports that exact revision and the worker is running, otherwise restore the
#   previous release automatically.
# Must never: touch the 0.16 build (/opt/getitall/current, getitall.service, port 18981), roll the database back,
#   print secrets, or leave a release live that failed its health check.
# Usage: sudo bash scripts/deploy.sh <checkout> <40-character revision>
# Dependencies: Ubuntu 22.04/24.04/26.04 with systemd, git, curl, tar, xz; when DATABASE_URL is set, the PostgreSQL
#   client of the server's major version (/usr/lib/postgresql/<major>/bin/pg_dump, package postgresql-client-<major>); npm
#   registry access while building. Consumers: ./getitall platform update.
set -euo pipefail

die() { echo "deploy: $*" >&2; exit 1; }
[[ $EUID == 0 ]] || die 'run bash ./getitall platform update.'
[[ $# == 2 ]] || die 'usage: deploy.sh <checkout> <revision>'
checkout="$1"
revision="$2"
[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || die 'invalid release revision.'
. /etc/os-release
[[ "$ID" == ubuntu && "$VERSION_ID" =~ ^(22\.04|24\.04|26\.04)$ ]] || die 'supported Ubuntu releases: 22.04, 24.04 and 26.04.'
[[ -d /run/systemd/system ]] || die 'a running systemd host is required.'
case "$(uname -m)" in
  x86_64) arch=x64; checksum=4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb ;;
  aarch64) arch=arm64; checksum=6e51a2ada00f0011cc266f65d98922b403d7ad88f809ca2aa615a5fe1ce6e86c ;;
  *) die 'supported CPU architectures: x86_64 and aarch64.' ;;
esac

base=/opt/getitall-platform
settings_dir=/etc/getitall-platform
settings="$settings_dir/platform.env"
backups=/var/backups/getitall-platform
units=(getitall-api.service getitall-worker.service)
node_version="$(tr -d '[:space:]' < "$checkout/.nvmrc")"
[[ "$node_version" == 24.22.3 ]] || die ".nvmrc asks for Node $node_version; add its checksums to scripts/deploy.sh first."
# Shared with the 0.16 build's deploy (same pinned version and checksum), so it is downloaded once per server.
runtime="/opt/getitall/runtime/node-v$node_version"
release="$base/releases/$revision"
exec 8>/run/lock/getitall-platform-release.lock
flock -n 8 || die 'another platform release is in progress.'

# First run: create the settings file with safe defaults. The database is added later (SERVER_SETUP.md).
if [[ ! -f "$settings" ]]; then
  install -d -m 0750 "$settings_dir"
  umask 077
  cat > "$settings" <<'ENV'
# GETITALL platform settings (read by systemd; root only). See docs/rebuild/SERVER_SETUP.md.
GETITALL_ENV=production
HOST=127.0.0.1
PORT=18990
LOG_LEVEL=info
# DATABASE_URL=postgresql://getitall:PASSWORD@127.0.0.1:5435/getitall
# DATABASE_REQUIRED=auto
ENV
  umask 022
  echo "Created $settings with defaults (no database yet)."
fi
# Phase 1: a 32-byte key encrypts staff authenticator secrets and peppers login codes. Created once, never printed;
# losing it means every staff member sets up their authenticator again (bash ./getitall platform admin reset-mfa).
if ! grep -q '^GETITALL_SECRET_KEY=' "$settings"; then
  printf '\n# Added by the 0.19.0 deploy. Keep secret; back it up with the database backups.\nGETITALL_SECRET_KEY=%s\n' "$(head -c 32 /dev/urandom | base64 -w0)" >> "$settings"
  echo "Added GETITALL_SECRET_KEY to $settings."
fi
set -a; . "$settings"; set +a
port="${PORT:-18990}"
host="${HOST:-127.0.0.1}"
[[ "$host" == 0.0.0.0 || "$host" == '::' ]] && host=127.0.0.1
url="http://$host:$port/health"
[[ "$port" != 18981 ]] || die 'PORT 18981 belongs to the 0.16 build; choose another in platform.env.'

previous="$(readlink "$base/current" || true)"
if [[ -z "$previous" ]] && [[ -n "$(ss -H -ltn "sport = :$port")" ]]; then
  die "TCP $port is already in use; set another PORT in $settings."
fi
for unit in "${units[@]}"; do
  if [[ -e "/etc/systemd/system/$unit" ]]; then
    [[ -n "$previous" && -f "$previous/infra/systemd/$unit" ]] || die "existing $unit is outside this installer."
    cmp -s "/etc/systemd/system/$unit" "$previous/infra/systemd/$unit" || die "/etc/systemd/system/$unit has local changes."
  fi
done

packages=()
command -v curl >/dev/null || packages+=(curl ca-certificates)
command -v xz >/dev/null || packages+=(xz-utils)
if (("${#packages[@]}")); then apt-get update && apt-get install -y --no-install-recommends "${packages[@]}"; fi
install -d -m 0755 "$base" "$base/releases" /opt/getitall/runtime
work="$(mktemp -d "$base/.release.XXXXXX")"
trap 'rm -rf -- "$work"' EXIT

if [[ ! -x "$runtime/bin/node" ]]; then
  archive="node-v$node_version-linux-$arch"
  curl --fail --silent --show-error --location --proto '=https' --max-time 120 \
    "https://nodejs.org/dist/v$node_version/$archive.tar.xz" --output "$work/$archive.tar.xz"
  (cd "$work" && printf '%s  %s.tar.xz\n' "$checksum" "$archive" | sha256sum --check)
  tar -xJf "$work/$archive.tar.xz" -C "$work" --no-same-owner --no-same-permissions
  [[ "$("$work/$archive/bin/node" --version)" == "v$node_version" ]] || die 'Node version check failed.'
  mv -T "$work/$archive" "$runtime"
fi

if [[ ! -d "$release" ]]; then
  echo "Building release $revision ..."
  stage="$work/release"
  mkdir "$stage"
  git -c safe.directory="$checkout" -C "$checkout" archive --format=tar "$revision" | tar -x -C "$stage"
  printf '%s\n' "$revision" > "$stage/REVISION"
  (
    cd "$stage"
    export PATH="$runtime/bin:$PATH" npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false NEXT_TELEMETRY_DISABLED=1
    npm ci --ignore-scripts --no-audit --no-fund --loglevel=error
    npm run --silent build
    npm prune --omit=dev --ignore-scripts --loglevel=error
    rm -rf apps/console/.next
  )
  # 0.20.0: the API serves the built console at /console; a release without it is incomplete.
  [[ -f "$stage/apps/console/out/index.html" ]] || die 'the console build is missing (apps/console/out).'
  install -d -m 0755 "$stage/bin"
  for app in api worker; do
    printf '#!/bin/bash\nexport GETITALL_RELEASE_DIR=%q\nexec %q %q\n' "$release" "$runtime/bin/node" "$release/apps/$app/dist/main.js" > "$stage/bin/$app"
    chmod 0755 "$stage/bin/$app"
  done
  printf '#!/bin/bash\nexport GETITALL_RELEASE_DIR=%q\nexec %q %q "$@"\n' "$release" "$runtime/bin/node" "$release/packages/db/dist/cli.js" > "$stage/bin/db"
  # Server administration (bootstrap the first owner, break-glass grants); reads the settings file, so root only.
  printf '#!/bin/bash\nset -a; . %q; set +a\nexport GETITALL_RELEASE_DIR=%q\nexec %q %q "$@"\n' "$settings" "$release" "$runtime/bin/node" "$release/apps/api/dist/admin.js" > "$stage/bin/admin"
  chmod 0755 "$stage/bin/db"
  for unit in "${units[@]}"; do [[ -f "$stage/infra/systemd/$unit" ]] || die "release has no infra/systemd/$unit."; done
  chmod -R go-w,a+rX "$stage"
  chmod 0700 "$stage/bin/admin"
  mv -T "$stage" "$release"
fi
version="$(cat "$release/VERSION")"

if [[ -n "${DATABASE_URL:-}" ]]; then
  # pg_dump refuses a newer server, and Ubuntu's wrapper may pick an older installed version, so use the client
  # of exactly the server's major version.
  major="$("$release/bin/db" server-major)" || die 'cannot reach the database in DATABASE_URL; nothing was changed.'
  [[ "$major" =~ ^[0-9]+$ ]] || die "unexpected PostgreSQL version answer: $major"
  pg_dump="/usr/lib/postgresql/$major/bin/pg_dump"
  [[ -x "$pg_dump" ]] || die "the database runs PostgreSQL $major but $pg_dump is missing: sudo apt install postgresql-client-$major"
  install -d -m 0700 "$backups"
  dump="$backups/$(date -u +%Y%m%dT%H%M%SZ)-before-$version.dump"
  echo "Backing up the database to $dump ..."
  # pg_dump gets the connection as PG* variables parsed the way the application parses DATABASE_URL, so passwords
  # with "@", "#", "/" and the like work without percent-encoding (0.20.1). The values never reach the terminal.
  pg_env="$("$release/bin/db" libpq-env)" || die 'cannot read DATABASE_URL; nothing was changed.'
  ( eval "$pg_env"; exec "$pg_dump" --format=custom --no-owner --file="$dump" ) || die 'database backup failed; nothing was changed.'
  unset pg_env
  ls -1t "$backups"/*.dump 2>/dev/null | tail -n +15 | xargs -r rm -f --
  echo 'Applying migrations ...'
  "$release/bin/db" migrate || die "migrations failed; the running release is unchanged. Backup: $dump"
fi

switch_release() {
  ln -sfn "$1" "$work/current" && mv -Tf "$work/current" "$base/current"
}
activate() {
  local target="$1" unit
  switch_release "$target" || return 1
  for unit in "${units[@]}"; do install -m 0644 "$target/infra/systemd/$unit" "/etc/systemd/system/$unit" || return 1; done
  systemctl daemon-reload && systemctl restart "${units[@]}"
}
healthy() {
  local expected="$1" attempt output
  for attempt in {1..30}; do
    if output="$(curl --noproxy '*' --fail --silent --max-time 2 "$url")" &&
       [[ "$output" == *'"project":"getitall-platform"'* && "$output" == *'"revision":"'"$expected"'"'* ]]; then
      sleep 2
      systemctl is-active --quiet getitall-worker.service && return 0
      echo 'deploy: the worker is not running.' >&2
      return 1
    fi
    sleep 1
  done
  return 1
}
record() { printf '%s %s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" "$3" >> "$base/history.log"; }

if activate "$release" && healthy "$revision" && systemctl enable --quiet "${units[@]}"; then
  record deployed "$revision" "$version"
  printf 'GETITALL platform %s (%s) is healthy at %s\n' "$version" "$revision" "$url"
  exit 0
fi

echo 'Activation failed. Restoring the previous release.' >&2
journalctl -u getitall-api.service -u getitall-worker.service -n 30 --no-pager >&2 || true
record failed "$revision" "$version"
if [[ -n "$previous" ]]; then
  activate "$previous" && healthy "${previous##*/}" || die 'rollback verification failed. Check journalctl -u getitall-api -u getitall-worker.'
  record restored "${previous##*/}" "$(cat "$previous/VERSION")"
else
  systemctl disable --now "${units[@]}" >/dev/null 2>&1 || true
  for unit in "${units[@]}"; do rm -f -- "/etc/systemd/system/$unit"; done
  rm -f -- "$base/current"
  systemctl daemon-reload
fi
exit 1
