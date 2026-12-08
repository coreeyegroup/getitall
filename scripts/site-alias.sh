#!/usr/bin/env bash
# Serve the public site on more domains (full copies, not redirects) through Caddy with automatic HTTPS. Run through
# `bash ./getitall alias add HOST...` (or `alias remove HOST...`, `alias list`), never directly.
#
# Why it exists: the owner runs the same site, server and database on a second domain (for example www.abcxyz.in
#   beside www.getitall.in). The public site's Caddy block already holds everything that makes it work (the fixed
#   Host header the 0.16 app expects, headers, compression), so the safest copy is to add the new names to that same
#   block instead of writing a second block that could drift from it.
# Purpose: find the Caddy site block that serves the existing public domain (default getitall.in or www.getitall.in,
#   or --like HOST), add or remove host names on its address line, validate the whole configuration before switching,
#   keep a backup, reload Caddy and restore the backup if the reload fails; then check https://HOST/ on this server.
# Must never: take over a host name that another Caddy site already serves, touch the admin or console sites, change
#   anything inside the site block other than its address line, remove the domain used to find the block, or leave an
#   invalid Caddy configuration live.
# Usage: sudo bash scripts/site-alias.sh [--like HOST] add|remove HOST... | sudo bash scripts/site-alias.sh list
# Dependencies: caddy (apt package), curl, systemctl. CADDY_ETC overrides /etc/caddy (tests only).
# Consumers: ./getitall.
set -euo pipefail

die() { echo "alias: $*" >&2; exit 1; }
[[ $EUID == 0 ]] || die 'run bash ./getitall alias add HOST...'
etc="${CADDY_ETC:-/etc/caddy}"
like=''
if [[ "${1:-}" == --like ]]; then like="${2:-}"; shift 2 || true; fi
action="${1:-}"; shift || true
case "$action" in
  add|remove) [[ $# -ge 1 ]] || die "usage: alias $action HOST..." ;;
  list) [[ $# == 0 ]] || die 'usage: alias list' ;;
  *) die 'usage: alias add HOST... | alias remove HOST... | alias list  (optional first: --like EXISTING_HOST)' ;;
esac
valid='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
hosts=()
for raw in "$@"; do
  host="${raw,,}"; host="${host#https://}"; host="${host%/}"
  [[ "$host" =~ $valid ]] || die "not a host name: $raw"
  hosts+=("$host")
done
[[ -z "$like" ]] || { like="${like,,}"; [[ "$like" =~ $valid ]] || die "not a host name: $like"; }
command -v caddy >/dev/null || die 'Caddy is not installed: sudo apt install -y caddy'
main="$etc/Caddyfile"
[[ -f "$main" ]] || die "$main is missing; is Caddy set up?"

# A site address line starts at column one, ends with "{" and lists addresses separated by commas or spaces.
# Each address may carry a scheme or a port (https://getitall.in, getitall.in:443); only the host name is compared.
addresses() { sed -E 's/\{[[:space:]]*$//; s/,/ /g' <<<"$1" | tr -s ' \t' '\n' | sed -E 's#^[a-z]+://##; s#:[0-9]+$##; s#/.*$##' | grep -v '^$' || true; }
serves() { addresses "$1" | grep -Fxq -- "$2"; }

files=("$main")
shopt -s nullglob
files+=("$etc"/getitall.d/*.caddy)
shopt -u nullglob

# Find the one block that serves the existing public site.
anchors=("$like")
[[ -n "$like" ]] || anchors=(getitall.in www.getitall.in)
site='' line_no=''
for file in "${files[@]}"; do
  while IFS=: read -r number text; do
    for candidate in "${anchors[@]}"; do
      if serves "$text" "$candidate"; then
        if [[ -n "$site" && ( "$site" != "$file" || "$line_no" != "$number" ) ]]; then
          die "more than one Caddy site serves ${anchors[*]} ($site:$line_no and $file:$number). Pick one with --like HOST."
        fi
        site="$file" line_no="$number"
      fi
    done
  done < <(grep -nE '^[^#[:space:]][^#]*\{[[:space:]]*$' "$file" || true)
done
[[ -n "$site" ]] || die "no Caddy site serves ${anchors[*]} in $main or $etc/getitall.d/. Name the existing public domain with --like HOST."
current="$(sed -n "${line_no}p" "$site")"

if [[ $action == list ]]; then
  echo "Public site block: $site (line $line_no)"
  addresses "$current" | sed 's/^/  /'
  exit 0
fi

updated="$current"
if [[ $action == add ]]; then
  for host in "${hosts[@]}"; do
    if serves "$updated" "$host"; then echo "$host is already served by this site."; continue; fi
    # Another site (admin, console, anything else) already answering for this host is never taken over.
    for file in "${files[@]}"; do
      while IFS=: read -r number text; do
        [[ "$file" == "$site" && "$number" == "$line_no" ]] && continue
        serves "$text" "$host" && die "$host is already served by $file (line $number). Remove that site first."
      done < <(grep -nE '^[^#[:space:]][^#]*\{[[:space:]]*$' "$file" || true)
    done
    updated="$(sed -E "s/[[:space:]]*\{[[:space:]]*$//" <<<"$updated"), $host {"
  done
else
  for host in "${hosts[@]}"; do
    for protected in "${anchors[@]}"; do
      [[ "$host" != "$protected" ]] || die "$host is a main domain this block is found by; it is never removed here."
    done
    serves "$updated" "$host" || { echo "$host is not served by this site."; continue; }
    kept=()
    while IFS= read -r token; do
      [[ -n "$token" ]] || continue
      name="$(sed -E 's#^[a-z]+://##; s#:[0-9]+$##; s#/.*$##' <<<"$token")"
      [[ "$name" == "$host" ]] || kept+=("$token")
    done < <(sed -E 's/\{[[:space:]]*$//; s/,/ /g' <<<"$updated" | tr -s ' \t' '\n')
    updated="$(printf '%s, ' "${kept[@]}")"; updated="${updated%, } {"
  done
fi
if [[ "$updated" == "$current" ]]; then echo 'Nothing to change.'; exit 0; fi

# Stage the change, validate the whole configuration with it in place, and put everything back if anything fails.
backup="$(mktemp /var/tmp/getitall-alias.XXXXXX)"
cp -a "$site" "$backup"
restore() { cp -a "$backup" "$site"; }
stage="$(mktemp "$etc/.getitall-alias.XXXXXX")"
trap 'rm -f -- "$stage"' EXIT
cp -a "$site" "$stage"
awk -v n="$line_no" -v text="$updated" 'NR == n { print text; next } { print }' "$site" > "$stage"
install -m "$(stat -c %a "$site")" "$stage" "$site"
if ! caddy validate --config "$main" --adapter caddyfile >/dev/null 2>&1; then
  caddy validate --config "$main" --adapter caddyfile || true
  restore
  die 'the new Caddy configuration is invalid; nothing was changed.'
fi
if ! systemctl reload caddy; then
  restore
  systemctl reload caddy || true
  die 'Caddy did not accept the change; the previous configuration is back.'
fi
echo "Caddy updated: $site line $line_no is now: $updated"
echo "(Backup of the previous file: $backup)"
[[ $action == add ]] || exit 0

status=0
for host in "${hosts[@]}"; do
  echo "Checking https://$host/ on this server (Caddy may need a minute for the certificate) ..."
  ok=''
  for attempt in {1..12}; do
    code="$(curl --noproxy '*' --resolve "$host:443:127.0.0.1" -sS -o /dev/null -w '%{http_code}' --max-time 5 "https://$host/" 2>/dev/null || true)"
    if [[ "$code" =~ ^(2|3)[0-9][0-9]$ ]]; then ok=1; break; fi
    sleep 5
  done
  if [[ -n "$ok" ]]; then echo "OK: https://$host/ answers ($code)."
  else
    echo "Not answering over HTTPS yet. Check the DNS A record for $host points to this server (DNS only / grey cloud while the certificate is issued) and: sudo journalctl -u caddy -n 40 --no-pager" >&2
    status=1
  fi
done
exit $status
