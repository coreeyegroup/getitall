# Admin access over HTTPS

The Main Admin dashboard can run at `https://admin.getitall.in` with Cloudflare Access and your named Get It All account. Configure it once on core-node. Daily sign-in and operations run in the browser. The public storefront continues at `https://getitall.in/`.

## 1. Update on core-node

```bash
cd ~/getitall && bash ./getitall update
curl --noproxy '*' -fsS http://127.0.0.1:18981/health && printf '\n'
```

Expect version 0.8.0 or later. These commands assume the existing account mode and the `owner-admin` login. To check account names, run `bash ./getitall account list`.

## 2. Set up Cloudflare Access

1. Open **Cloudflare Zero Trust → Access controls → Applications → Create new application → Self-hosted and private**.
2. Use `admin.getitall.in` as the public hostname, with no path. Add an **Allow** policy with **Include → Emails** and your exact admin email. Select a configured identity provider or One-time PIN for email sign-in. Save the application.
3. Open the application and copy its **Application Audience (AUD) Tag**. Find your team domain in **Reusable components → Custom pages → Team domain**. Use the origin `https://YOUR-TEAM.cloudflareaccess.com`, with no trailing slash.
4. In the Cloudflare DNS settings for `getitall.in`, create an **A** record named `admin` pointing to the same origin IPv4 as the storefront. Set it to **DNS only** while Caddy obtains its certificate in step 4. If that record exists, check its target before editing it.

[Cloudflare self-hosted application setup](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) · [Application AUD and team domain](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)

## 3. Enable the app host and link your account

Enter the team domain, AUD tag and email when prompted. The email must match the Cloudflare Access policy.

```bash
cd ~/getitall
bash <<'SETUP_ADMIN'
set -euo pipefail
read -rp 'Cloudflare team domain (e.g. https://team.cloudflareaccess.com): ' issuer </dev/tty
read -rp 'Application AUD tag: ' audience </dev/tty
read -rp 'Allowed Cloudflare email: ' email </dev/tty
[[ $issuer =~ ^https://[a-z0-9-]+[.]cloudflareaccess[.]com$ && $audience =~ ^[a-f0-9]{64}$ ]] || {
    echo 'Check the team domain and the 64-character AUD tag.' >&2
    exit 1
}
bash ./getitall account bind-access owner-admin "$email"
sudo install -d /etc/getitall
sudo bash -c 'umask 077; set -o noclobber; cat > /etc/getitall/admin.env' <<CONFIG
GETITALL_ADMIN_HOST=admin.getitall.in
GETITALL_ACCESS_ISSUER=$issuer
GETITALL_ACCESS_AUD=$audience
CONFIG
sudo systemctl restart getitall.service
curl --noproxy '*' -fsS --retry 10 --retry-connrefused --retry-delay 1 \
  http://127.0.0.1:18981/health
printf '\n'
SETUP_ADMIN
```

If `/etc/getitall/admin.env` already exists, edit it with `sudoedit /etc/getitall/admin.env` and restart `getitall.service`. The bind command revokes active app sessions for that login when the email changes. Unbinding also clears that login’s active Get It All sessions.

## 4. Add the Caddy site

Your existing storefront file sits in `/etc/caddy/getitall.d/`. This adds a separate file and import for the admin hostname. The main Caddyfile is backed up before it changes.

```bash
sudo bash <<'CADDY_ADMIN'
set -euo pipefail
main=/etc/caddy/Caddyfile
site=/etc/caddy/getitall.d/admin.caddy
install -d -m 0755 /etc/caddy/getitall.d
config=$(mktemp /etc/caddy/.getitall-admin.XXXXXX)
candidate=$(mktemp /etc/caddy/.getitall-stage.XXXXXX)
trap 'rm -f -- "$config" "$candidate"' EXIT
cat > "$config" <<'SITE'
admin.getitall.in {
    reverse_proxy 127.0.0.1:18981 {
        header_up Host admin.getitall.in
    }
}
SITE
if ! test -e "$site"; then
    (umask 022; set -o noclobber; cat "$config" > "$site")
else
    cmp -s "$config" "$site" || { echo "Different admin site already exists at $site" >&2; exit 1; }
fi
cp -a "$main" "$candidate"
if ! grep -Fxq "import $site" "$main"; then
    printf '\nimport %s\n' "$site" >> "$candidate"
fi
caddy validate --config "$candidate" --adapter caddyfile
backup=$(mktemp /var/tmp/Caddyfile.getitall-admin.XXXXXX)
cp -a "$main" "$backup"
mv -T "$candidate" "$main"
if ! systemctl reload caddy; then
    cp -a "$backup" "$main"
    systemctl reload caddy
    exit 1
fi
printf 'Caddy backup %s\n' "$backup"
CADDY_ADMIN

curl --noproxy '*' --resolve admin.getitall.in:443:127.0.0.1 \
  -sS -o /dev/null -w 'Direct origin admin: %{http_code}\n' \
  https://admin.getitall.in/dashboard/admin
```

The direct origin must return **403**. If Caddy is still obtaining its certificate, check `sudo journalctl -u caddy -n 40 --no-pager` and retry the curl command. After **403**, switch the `admin` DNS record to **Proxied**. Use **Full (strict)** encryption for this hostname. Review any zone-wide setting change for other hosts before applying it. [Cloudflare Full (strict)](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/full-strict/)

## 5. Sign in and verify

- Open [Admin sign-in](https://admin.getitall.in/sign-in) in a private browser window. Complete the Cloudflare check with your allowed email, then enter `owner-admin` and your existing Get It All password. The landing page should be **Main Admin**.
- Open [the public storefront](https://getitall.in/) and confirm it loads normally. The Main Admin path on the storefront should return **404**.
- To remove browser access for an account, remove its email from the Cloudflare allow policy and run `cd ~/getitall && bash ./getitall account unbind-access owner-admin` on core-node. The app binding is checked on each hosted request. Get It All **Sign out** ends the app session. To also end the Cloudflare session, visit `https://admin.getitall.in/cdn-cgi/access/logout`.
