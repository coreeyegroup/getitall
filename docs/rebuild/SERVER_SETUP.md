# GETITALL — first setup of an Ubuntu server

Run once on a fresh Ubuntu Server LTS (26.04 recommended). Afterwards every update is the one command in
`AGENTS.md` section 5. Commands marked `sudo` need an administrator. This is a template for the new application, finalised in Build Phase 0 when the stack is confirmed; until then the
server keeps running the 0.16 build with `bash ./getitall update`. The `scripts/` and `deploy/` files it names are
in `docs/rebuild/templates/` until Phase 0 moves them into place.

```bash
# 1. System packages
sudo apt update && sudo apt -y upgrade
sudo apt -y install git curl ca-certificates build-essential postgresql postgresql-contrib caddy ufw unattended-upgrades

# 2. Firewall: SSH and HTTPS only
sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw --force enable

# 3. Repository user and Node.js (the LTS version pinned in .nvmrc, installed with nvm for that user)
sudo adduser --disabled-password --gecos '' coreeye
sudo -iu coreeye bash -c 'curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash'
sudo -iu coreeye bash -lc 'git clone https://github.com/coreeyegroup/getitall.git && cd getitall && nvm install && nvm alias default "$(cat .nvmrc)"'

# 4. Database (choose a strong password; keep it out of the repository)
sudo -u postgres createuser --pwprompt getitall
sudo -u postgres createdb --owner getitall getitall

# 5. Settings and state folders
sudo install -d -m 0750 -o root -g coreeye /etc/getitall
sudo install -d -m 0750 -o coreeye -g coreeye /var/lib/getitall
sudo tee /etc/getitall/getitall.env >/dev/null <<'ENV'
NODE_ENV=production
PORT=8080
DATABASE_URL=postgresql://getitall:CHANGE_ME@127.0.0.1:5432/getitall
ENV
sudo chmod 0640 /etc/getitall/getitall.env

# 6. Services and web server
cd /home/coreeye/getitall
sudo cp deploy/getitall-api.service deploy/getitall-worker.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable getitall-api getitall-worker
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile   # edit the domain names first
sudo systemctl reload caddy

# 7. Let the repository user restart only these services without a password
echo 'coreeye ALL=(root) NOPASSWD: /usr/bin/systemctl restart getitall-api getitall-worker' | sudo tee /etc/sudoers.d/getitall
sudo chmod 0440 /etc/sudoers.d/getitall

# 8. First deploy (same command as every later update)
sudo -iu coreeye bash -lc 'cd ~/getitall && bash scripts/deploy.sh'
```

Optional, kept open: Docker Compose instead of systemd units, a managed PostgreSQL instead of the local one, a second
application server behind a load balancer. Each is a decision record before it is used.
