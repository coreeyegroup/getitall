#!/usr/bin/env bash
set -euo pipefail

die() { echo "$*" >&2; exit 1; }
[[ $EUID == 0 ]] || die 'Run the repository install or update command.'
checkout="$1"
revision="$2"
[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || die 'Invalid release revision.'
. /etc/os-release
[[ "$ID" == ubuntu && "$VERSION_ID" =~ ^(22\.04|24\.04)$ ]] || die 'Supported Ubuntu releases: 22.04 and 24.04.'
[[ -d /run/systemd/system ]] || die 'A running systemd host is required.'
case "$(uname -m)" in
  x86_64) arch=x64; checksum=4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb ;;
  aarch64) arch=arm64; checksum=6e51a2ada00f0011cc266f65d98922b403d7ad88f809ca2aa615a5fe1ce6e86c ;;
  *) die 'Supported CPU architectures: x86_64 and aarch64.' ;;
esac

base=/opt/getitall
unit=/etc/systemd/system/getitall.service
service=getitall.service
node_version=24.22.3
runtime="$base/runtime/node-v$node_version"
release="$base/releases/$revision"
url=http://127.0.0.1:18981/health
exec 8>/run/lock/getitall-release.lock
flock -n 8 || die 'Another Get It All release is in progress.'

previous="$(readlink "$base/current" || true)"
if [[ -z "$previous" ]] && [[ -n "$(ss -H -ltn 'sport = :18981')" ]]; then
  die 'TCP 18981 is already in use.'
fi
if [[ -e "$unit" || -L "$unit" ]]; then
  [[ -n "$previous" && -f "$previous/getitall.service" ]] || die "Existing service is outside this installer: $unit"
  cmp -s "$unit" "$previous/getitall.service" || die "Existing service has local changes: $unit"
fi

packages=()
command -v curl >/dev/null || packages+=(curl ca-certificates)
command -v xz >/dev/null || packages+=(xz-utils)
if (("${#packages[@]}")); then
  apt-get update
  apt-get install -y --no-install-recommends "${packages[@]}"
fi
install -d -m 0755 "$base/runtime" "$base/releases"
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
  install -d -m 0755 "$work/release"
  install -m 0644 "$checkout/VERSION" "$checkout/app.mjs" "$checkout/style.css" "$checkout/ops/getitall.service" "$work/release/"
  printf '%s\n' "$revision" > "$work/release/REVISION"
  printf '#!/bin/sh\nexec "%s/bin/node" "%s/app.mjs"\n' "$runtime" "$release" > "$work/release/start"
  chmod 0755 "$work/release/start"
  "$runtime/bin/node" --check "$work/release/app.mjs"
  mv -T "$work/release" "$release"
fi

switch_release() {
  ln -s "$1" "$work/current" &&
    mv -Tf "$work/current" "$base/current"
}
healthy() {
  local expected="$1" attempt output
  for attempt in {1..15}; do
    if output="$(curl --noproxy '*' --fail --silent --max-time 2 "$url")" &&
       [[ "$output" == *'"project":"getitall"'* && "$output" == *'"revision":"'"$expected"'"'* ]]; then
      return 0
    fi
    sleep 1
  done
  return 1
}
if switch_release "$release" &&
   install -m 0644 "$release/getitall.service" "$unit" &&
   systemctl daemon-reload && systemctl restart "$service" &&
   healthy "$revision" && systemctl enable "$service"; then
  printf 'Get It All %s (%s) is healthy at %s\n' "$(cat "$release/VERSION")" "$revision" "$url"
  exit 0
fi

echo 'Activation failed. Restoring the previous release.' >&2
if [[ -n "$previous" ]]; then
  switch_release "$previous" &&
    install -m 0644 "$previous/getitall.service" "$unit" &&
    systemctl daemon-reload && systemctl restart "$service" &&
    healthy "${previous##*/}" || die 'Rollback verification failed. Check journalctl -u getitall.service.'
else
  systemctl disable --now "$service" >/dev/null 2>&1 || true
  rm -f -- "$unit" "$base/current"
  systemctl daemon-reload
fi
exit 1
