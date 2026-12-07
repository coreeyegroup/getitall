#!/usr/bin/env bash
# Publish the GETITALL platform (console and API) on a domain through Caddy with automatic HTTPS. Run through
# `bash ./getitall platform domain HOST` (or `platform domain remove HOST`), never directly.
#
# Why it exists: the console must be reachable at a real address such as https://console.getitall.in without an SSH
#   tunnel, and adding it must never break the sites Caddy already serves (the 0.16 storefront and admin).
# Purpose: write /etc/caddy/getitall.d/platform-HOST.caddy (reverse proxy to the platform's PORT), import it from
#   /etc/caddy/Caddyfile, validate the whole configuration before switching, keep a backup, reload Caddy and restore
#   the backup if the reload fails; then check https://HOST/health on this server.
# Must never: change or take over a host name that another Caddy site already serves, leave an invalid Caddy
#   configuration live, or touch the 0.16 build's files.
# Usage: sudo bash scripts/domain.sh HOST | sudo bash scripts/domain.sh remove HOST
# Dependencies: caddy (apt package), curl, the platform's /etc/getitall-platform/platform.env. Consumers: ./getitall.
set -euo pipefail

die() { echo "domain: $*" >&2; exit 1; }
[[ $EUID == 0 ]] || die 'run bash ./getitall platform domain HOST.'
action=add
if [[ "${1:-}" == remove ]]; then action=remove; shift; fi
[[ $# == 1 ]] || die 'usage: domain.sh HOST | domain.sh remove HOST'
host="${1,,}"
[[ "$host" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] || die "not a host name: $1"
command -v caddy >/dev/null || die 'Caddy is not installed: sudo apt install -y caddy'

main=/etc/caddy/Caddyfile
dir=/etc/caddy/getitall.d
site="$dir/platform-$host.caddy"
port="$(sed -n 's/^PORT=//p' /etc/getitall-platform/platform.env 2>/dev/null | tail -n 1)"
port="${port:-18990}"
[[ "$port" =~ ^[0-9]+$ ]] || die "PORT in /etc/getitall-platform/platform.env is not a number."
[[ -f "$main" ]] || die "$main is missing; is Caddy set up?"

install -d -m 0755 "$dir"
stage="$(mktemp /etc/caddy/.getitall-platform.XXXXXX)"
config="$(mktemp /etc/caddy/.getitall-site.XXXXXX)"
trap 'rm -f -- "$stage" "$config"' EXIT
cp -a "$main" "$stage"

if [[ $action == add ]]; then
  # Another site (for example the 0.16 storefront or admin) already answering for this host is never taken over.
  pattern="(^|[[:space:],/])${host//./\\.}([[:space:],:{]|\$)"
  others="$(grep -rnsE -e "$pattern" /etc/caddy 2>/dev/null | grep -vF "platform-$host.caddy" | grep -v '/\.getitall-' | cut -d: -f1 | sort -u | tr '\n' ' ' | sed 's/ $//' || true)"
  [[ -z "$others" ]] || die "$host already appears in: $others. Choose another name (for example console.getitall.in) or remove that site first."
  cat > "$config" <<SITE
# GETITALL platform (console and API), written by scripts/domain.sh. Remove with: bash ./getitall platform domain remove $host
$host {
	encode zstd gzip
	header {
		Strict-Transport-Security "max-age=31536000"
		-Server
	}
	reverse_proxy 127.0.0.1:$port
}
SITE
  grep -Fxq "import $site" "$stage" || printf '\nimport %s\n' "$site" >> "$stage"
else
  [[ -f "$site" ]] || die "no platform site for $host ($site)."
  grep -Fxv "import $site" "$main" > "$stage" || true
fi

# Validate the candidate with the new site file in place; put everything back if anything fails.
previous_site=''
if [[ -f "$site" ]]; then previous_site="$(mktemp /var/tmp/getitall-platform-site.XXXXXX)"; cp -a "$site" "$previous_site"; fi
backup="$(mktemp /var/tmp/Caddyfile.getitall-platform.XXXXXX)"
cp -a "$main" "$backup"
restore() {
  cp -a "$backup" "$main"
  if [[ -n "$previous_site" ]]; then cp -a "$previous_site" "$site"; else rm -f -- "$site"; fi
}
if [[ $action == add ]]; then install -m 0644 "$config" "$site"; fi
if ! caddy validate --config "$stage" --adapter caddyfile >/dev/null 2>&1; then
  caddy validate --config "$stage" --adapter caddyfile || true
  restore
  die 'the new Caddy configuration is invalid; nothing was changed.'
fi
install -m 0644 "$stage" "$main"
if [[ $action == remove ]]; then rm -f -- "$site"; fi
if ! systemctl reload caddy; then
  restore
  systemctl reload caddy || true
  die 'Caddy did not accept the change; the previous configuration is back.'
fi
echo "Caddy updated (backup of the previous Caddyfile: $backup)."
[[ $action == add ]] || { echo "Removed $host."; exit 0; }

echo "Checking https://$host/health on this server (Caddy may need a minute for the certificate) ..."
for attempt in {1..12}; do
  if curl --noproxy '*' --resolve "$host:443:127.0.0.1" -fsS --max-time 5 "https://$host/health" 2>/dev/null | grep -q '"project":"getitall-platform"'; then
    echo "OK: https://$host/console/ serves the GETITALL console."
    exit 0
  fi
  sleep 5
done
echo "Not answering over HTTPS yet. Check the DNS record for $host (DNS only while the certificate is issued) and: sudo journalctl -u caddy -n 40 --no-pager" >&2
exit 1
