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

## 4. Add the database (before Phase 1; optional for the Phase 0 hello world)

```bash
# PostgreSQL 18 and PostGIS from the PostgreSQL project's own apt repository
sudo apt install -y postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
sudo apt install -y postgresql-18 postgresql-18-postgis-3 postgresql-client-18

# Database and owner role (type a strong password when asked; keep it out of the repository and chat)
sudo -u postgres createuser --pwprompt getitall
sudo -u postgres createdb --owner getitall getitall

# Tell the platform (replace PASSWORD), then redeploy: the deploy backs up, migrates and checks the database
sudo nano /etc/getitall-platform/platform.env
#   DATABASE_URL=postgresql://getitall:PASSWORD@127.0.0.1:5432/getitall
#   DATABASE_REQUIRED=true
bash ./getitall platform update && bash ./getitall platform status
```

`status` should then show `"checks":{"database":"ok"}`. With `DATABASE_REQUIRED=true` a release whose database is
unreachable fails its health check and is rolled back.

## 5. Settings reference (`/etc/getitall-platform/platform.env`)

| Setting | Default | Meaning |
|---|---|---|
| `GETITALL_ENV` | `production` | `development`, `test`, `staging` or `production` |
| `HOST` | `127.0.0.1` | Listen address; keep localhost and publish through Caddy |
| `PORT` | `18990` | API port; must not be 18981 (0.16 build) |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |
| `DATABASE_URL` | unset | `postgresql://user:password@host:5432/db` |
| `DATABASE_REQUIRED` | `auto` | `true` from Phase 1; `auto` means required once `DATABASE_URL` is set |
| `WORKER_INTERVAL_MS` | `30000` | Worker heartbeat interval |

Change a setting, then `sudo systemctl restart getitall-api getitall-worker` (or run the update).

## 6. Backups and restore drill

The deploy writes a `pg_dump` custom-format backup before every migration. To restore one into a **scratch**
database and check it (the quality gate asks for one drill per phase):

```bash
sudo ls -1t /var/backups/getitall-platform/ | head
sudo -u postgres createdb --owner getitall getitall_restore_check
sudo pg_restore --no-owner --dbname=postgresql://getitall:PASSWORD@127.0.0.1:5432/getitall_restore_check \
  /var/backups/getitall-platform/<file>.dump
sudo -u postgres psql getitall_restore_check -c 'select * from platform_release_log order by id desc limit 5'
sudo -u postgres dropdb getitall_restore_check
```

Continuous archiving off the server (pgBackRest or WAL to S3-compatible storage in India) is set up in Phase 1
(ADR 0003, threat T18).

## 7. Publish through HTTPS (when a domain is ready)

```bash
sudo apt install -y caddy
# Copy infra/caddy/Caddyfile into /etc/caddy/Caddyfile (or add its block), replace api.example.com with the domain
sudo systemctl reload caddy
sudo ufw allow 80,443/tcp
```

## 8. Staging

Staging is a second server (recommended) set up with the same commands and `GETITALL_ENV=staging` in its
`platform.env`, its own database and domain. Releases go to staging first, then production.

## 9. Troubleshooting

```bash
journalctl -u getitall-api -u getitall-worker -n 100 --no-pager
cat /opt/getitall-platform/history.log
sudo systemd-analyze security getitall-api.service
```

Options kept open (each needs an ADR first): Docker Compose instead of systemd units, managed PostgreSQL, several
application servers behind a load balancer.
