# GETITALL platform: server setup and operations

The new platform (Build Phase 0 onwards) runs **next to** the 0.16 build on the same Ubuntu server, sharing
nothing but the checkout and the pinned Node.js runtime:

| | 0.16 build | New platform |
|---|---|---|
| Command | `bash ./getitall update` | `bash ./getitall platform update` |
| Services | `getitall.service` | `getitall-api.service`, `getitall-worker.service` |
| Port (localhost) | 18981 | 18990 (`PORT` in settings) |
| Releases | `/opt/getitall/releases/<revision>` | `/opt/getitall-platform/releases/<revision>` |
| Settings | `/etc/getitall/*.env` | `/etc/getitall-platform/platform.env` (root only) |
| History | – | `/opt/getitall-platform/history.log` |
| Database backups | – | `/var/backups/getitall-platform/` (14 kept, one before every migration) |

Supported: Ubuntu 22.04, 24.04 and 26.04 LTS with systemd, x86_64 or aarch64. Run every command as the repository
user (`coreeye` on core-node) from `~/getitall`; the scripts ask for `sudo` themselves.

## 1. First install (hello world, no database yet)

```bash
cd ~/getitall && git switch main && bash ./getitall platform update
bash ./getitall platform status
```

The first run creates `/etc/getitall-platform/platform.env` with safe defaults, downloads nothing new if the 0.16
deploy already installed Node.js 24.22.3, builds the release (needs access to registry.npmjs.org), starts both
services and keeps the release only if `/health` reports its exact revision. Expected last line:
`GETITALL platform 0.18.0 (<revision>) is healthy at http://127.0.0.1:18990/health`.

## 2. Every later update

```bash
cd ~/getitall && git switch main && bash ./getitall platform update && bash ./getitall platform status
```

The 0.16 build still updates with `bash ./getitall update`; run both when a release touches both.

## 3. Rollback

```bash
bash ./getitall platform rollback            # back to the release deployed before the live one
bash ./getitall platform rollback 5f888ba    # or a specific built release (revision prefix)
```

Rollback switches code only; the database stays as it is (migrations are additive, so the older release runs on
it). To restore data, see section 6.

## 4. Add the database (required from 0.19.0, Build Phase 1)

GETITALL gets its **own PostgreSQL 18 cluster on port 5435**, so it never shares settings, upgrades or restarts with
other projects' databases on the same server (core-node also runs a PostgreSQL 14 cluster on 5432 and other 18
clusters on 5433 and 5434). Check what exists first with `pg_lsclusters`.

```bash
# PostgreSQL 18, its client tools and PostGIS from the PostgreSQL project's apt repository (skip if installed)
sudo apt install -y postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
sudo apt install -y postgresql-18 postgresql-client-18 postgresql-18-postgis-3

# A dedicated cluster "getitall" on port 5435, started now and at boot
sudo pg_createcluster 18 getitall --port 5435 --start
sudo systemctl enable postgresql@18-getitall
pg_lsclusters                                   # 18 getitall 5435 online

# Owner role and database inside that cluster. Type a strong password when asked (letters and digits keep the URL
# simple); keep it out of the repository and chats.
sudo -u postgres createuser -p 5435 --pwprompt getitall
sudo -u postgres createdb -p 5435 --owner getitall getitall
sudo -u postgres psql -p 5435 -d getitall -c 'create extension if not exists postgis;'

# Tell the platform: add these two lines (replace PASSWORD), then save
sudo nano /etc/getitall-platform/platform.env
#   DATABASE_URL=postgresql://getitall:PASSWORD@127.0.0.1:5435/getitall
#   DATABASE_REQUIRED=true

# Redeploy: backs up with the pg_dump of the server's own version, applies the migrations, checks the database
bash ./getitall platform update && bash ./getitall platform status
```

`status` should then show `"checks":{"database":"ok"}`. With `DATABASE_REQUIRED=true` a release whose database is
unreachable fails its health check and is rolled back. The deploy asks the server for its major version and uses
`/usr/lib/postgresql/<major>/bin/pg_dump`; if that client is missing it stops before changing anything and names the
package to install (`postgresql-client-<major>`).

## 4a. First owner and logging in (once)

```bash
bash ./getitall platform admin bootstrap-owner "Your Full Name" 9876543210
bash ./getitall platform admin set-login 9876543210 your.user.id      # asks for your password twice (12+ characters)
```

Then open the console at its domain, for example `https://console.getitall.in/console/` (section 7 publishes it).
Before a domain is set up, an SSH tunnel from your own computer works too (use the server's IP address or a name
your computer can resolve): `ssh -L 18990:127.0.0.1:18990 coreeye@SERVER_IP`, then `http://localhost:18990/console/`.

Log in with your **user ID and password** (0.21.0: the main login method, DEC-32). Login with a mobile code stays
available as the setting **Log in with a mobile code** (off until an SMS provider is connected, section 4b); email
login comes later. If every method is switched off, user ID login stays on so nobody is locked out.

The authenticator app is optional since 0.22.0 (DEC-33). Anyone can add one under **Change password ›
Authenticator** (scan the QR code with Google Authenticator, Microsoft Authenticator or 1Password and enter the 6
digits); once added, every login asks for a fresh code. To require it, change the settings **Authenticator required
for all staff** or **Authenticator required for these roles** (risky: they need a second person, or the server command
below while you are the only administrator).
Staff get their user ID from an administrator (People and access › Set user ID, with a first password they must
replace at their first login). Forgotten password: an administrator uses **Reset password** there, or on the
server `bash ./getitall platform admin set-login PHONE USER_ID`. The same steps work through the API for other
clients (`POST /api/v1/auth/password/login`, `/auth/mfa/enrol`, `/auth/mfa/verify`). Other server-only commands:

```bash
bash ./getitall platform admin staff                               # who holds which role
bash ./getitall platform admin grant 9876500000 platform_admin     # break-glass grant (audited); normally use approvals
bash ./getitall platform admin reset-mfa 9876543210                # lost authenticator
bash ./getitall platform admin login-code 9876543210               # a mobile code, only when that method is on
bash ./getitall platform admin setting identity.staff_mfa_required             # show a setting
bash ./getitall platform admin setting identity.staff_mfa_required true        # change it (audited break-glass, no approval)
bash ./getitall platform admin setting buyers.business_enabled true PLACE_ID   # change it for one place
```

A second person is needed for every grant, role-permission change and risky setting (maker-checker). Add your
second administrator once: in the console under **People and access › Add person**, then on the server
`bash ./getitall platform admin grant THEIR_NUMBER platform_admin`. Afterwards grants go through **Approvals**.

## 4b. Text messages (login codes)

Until a provider is connected, `MESSAGING_PROVIDER=log` delivers nothing and logs only "not delivered" with a masked
number (codes never reach a log); staff get codes on the server with `bash ./getitall platform admin login-code PHONE`. To send real SMS or WhatsApp, run a small relay (or an automation tool) that receives a
signed JSON request and calls your provider (MSG91, Gupshup, Twilio, Meta), then set in `platform.env`:

```
MESSAGING_PROVIDER=webhook
MESSAGING_WEBHOOK_URL=https://relay.example.com/getitall/messages
MESSAGING_WEBHOOK_SECRET=<at least 32 random characters>
```

Each request carries `x-getitall-timestamp` and `x-getitall-signature: sha256=HMAC(secret, timestamp + "." + body)`.
Direct provider adapters can be added later behind the same contract.

## 5. Settings reference (`/etc/getitall-platform/platform.env`)

| Setting | Default | Meaning |
|---|---|---|
| `GETITALL_ENV` | `production` | `development`, `test`, `staging` or `production` |
| `HOST` | `127.0.0.1` | Listen address; keep localhost and publish through Caddy |
| `PORT` | `18990` | API port; must not be 18981 (0.16 build) |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |
| `DATABASE_URL` | unset | `postgresql://user:password@127.0.0.1:5435/getitall` |
| `DATABASE_REQUIRED` | `auto` | `true` from Phase 1; `auto` means required once `DATABASE_URL` is set |
| `WORKER_INTERVAL_MS` | `30000` | Worker heartbeat interval |
| `GETITALL_SECRET_KEY` | created by the 0.19.0 deploy | 32 random bytes (base64) that encrypt authenticator secrets; back it up with the database |
| `MESSAGING_PROVIDER` | `log` | `log` (no delivery; use `admin login-code`) or `webhook` (section 4b) |
| `MESSAGING_WEBHOOK_URL`, `MESSAGING_WEBHOOK_SECRET` | unset | For `webhook` |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | unset | Razorpay keys (all three together); webhook URL `https://<console domain>/api/v1/payments/webhooks/razorpay`, events `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`, `refund.failed` |
| `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY`, `CASHFREE_ENV` | unset, `sandbox` | Cashfree keys; `CASHFREE_ENV=production` for live money; webhook URL `https://<console domain>/api/v1/payments/webhooks/cashfree`, events payment success and failure and refund status |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | unset | Optional since 0.30.0: prefer the console page **Support channels**. WhatsApp Cloud API (all four together; see `docs/rebuild/SUPPORT.md`): permanent system-user token, the number's ID, the Meta app secret, and a verify token you choose (16+ characters). Webhook URL `https://<console domain>/api/v1/conversations/webhooks/whatsapp`, field `messages` |
| `WHATSAPP_GRAPH_VERSION` | `v26.0` | Graph API version for WhatsApp calls |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_BOT_USERNAME` | unset | Optional since 0.30.0: prefer **Support channels** in the console. Telegram bot from BotFather; the secret (`openssl rand -hex 32`) is sent as `secret_token` in `setWebhook` to `https://<console domain>/api/v1/conversations/webhooks/telegram`; the username makes one-tap link codes |
| `AI_PROVIDER`, `ANTHROPIC_API_KEY` | `off`, unset | `anthropic` lets the support bot answer free text with Claude (also needs the setting `support.ai_enabled`) |

Change a setting, then `sudo systemctl restart getitall-api getitall-worker` (or run the update).

## 6. Backups and restore drill

The deploy writes a `pg_dump` custom-format backup before every migration. To restore one into a **scratch**
database and check it (the quality gate asks for one drill per phase):

```bash
sudo ls -1t /var/backups/getitall-platform/ | head
sudo -u postgres createdb -p 5435 --owner getitall getitall_restore_check
# The backup folder stays root-only (0700): root reads the file and pipes it to pg_restore running as postgres.
sudo cat /var/backups/getitall-platform/<file>.dump \
  | sudo -u postgres /usr/lib/postgresql/18/bin/pg_restore -p 5435 --no-owner --role=getitall --dbname=getitall_restore_check
sudo -u postgres psql -p 5435 getitall_restore_check -c 'select * from platform_release_log order by id desc limit 5'
sudo -u postgres dropdb -p 5435 getitall_restore_check
```

Continuous archiving off the server (pgBackRest or WAL to S3-compatible storage in India) is set up in Phase 1
(ADR 0003, threat T18).

## 7. Publish the console on a domain (HTTPS)

The API serves the console at `/console`, so one host name carries both, for example `console.getitall.in`. It sits
beside the 0.16 sites (`getitall.in`, `admin.getitall.in`) and never replaces them: the command below refuses a
name another Caddy site already serves.

1. **DNS** (Cloudflare, zone `getitall.in`): add an **A** record named `console` pointing to the same IPv4 address
   as the `getitall.in` record. Set it to **DNS only** (grey cloud) so Caddy can obtain the certificate.
2. **On the server:**

   ```bash
   cd ~/getitall && bash ./getitall platform domain console.getitall.in
   ```

   It writes `/etc/caddy/getitall.d/platform-console.getitall.in.caddy`, imports it, validates the whole Caddy
   configuration first, keeps a backup, reloads Caddy (restoring the backup if the reload fails) and checks
   `https://console.getitall.in/health`. Remove it with `bash ./getitall platform domain remove console.getitall.in`.
   No Caddy yet: `sudo apt install -y caddy && sudo ufw allow 80,443/tcp`.
3. **Then** switch the `console` record to **Proxied** (orange cloud) with SSL/TLS **Full (strict)**, so Cloudflare
   shields the server. Open `https://console.getitall.in/`.

Over HTTPS the login cookie is also marked Secure. Login still needs the phone code and the authenticator. Options
kept open: Cloudflare Access in front of the console host (an email check before the login page, as the 0.16 admin
uses; `docs/admin-https.md`), a different host name, or the console on the same host as a future public API.
While the record is Proxied, the audit log records Cloudflare's address as the request IP until Caddy is told to
trust Cloudflare's ranges (pre-pilot hardening).

## 8. Staging

Staging is a second server (recommended) set up with the same commands and `GETITALL_ENV=staging` in its
`platform.env`, its own database and domain. Releases go to staging first, then production.

## 9. Troubleshooting

After editing `/etc/getitall-platform/platform.env` (for example a new database password), reload it with
`bash ./getitall platform restart`. `bash ./getitall platform status` shows the health answer even when it is 503,
for example `"checks":{"database":"error"}` when the password in `DATABASE_URL` no longer matches.

```bash
journalctl -u getitall-api -u getitall-worker -n 100 --no-pager
cat /opt/getitall-platform/history.log
sudo systemd-analyze security getitall-api.service
```

Options kept open (each needs an ADR first): Docker Compose instead of systemd units, managed PostgreSQL, several
application servers behind a load balancer.
