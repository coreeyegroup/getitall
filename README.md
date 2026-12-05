# Get It All

Get It All is a Core Eye Group marketplace for buying products and booking local services. The first release is a loopback-only Ubuntu sandbox with a home page, sample product and service lists, and a release health endpoint. Bengaluru is an illustrative seed location for this release.

## Project blueprint

[Phase 0](docs/phase-0/README.md) covers architecture, workflow contracts, the implementation sequence and launch decisions.

## Ubuntu first install

On Ubuntu 22.04 or 24.04 with Git, systemd and sudo access, use your normal repository user. The existing `~/getitall` directory should be empty or a checkout on `main` of this repository.

```bash
cd ~/getitall && { test -d .git || git clone --branch main https://github.com/coreeyegroup/getitall.git .; } && git pull --ff-only origin main && bash ./getitall install
```

The installer provisions a checksum-verified project-local Node runtime and starts `getitall.service` on `127.0.0.1:18981`. Missing downloader dependencies come from the configured Ubuntu package repositories. The sandbox uses its own `/opt/getitall` directory and systemd service. It requires no database, credentials, DNS changes, or Caddy configuration.

## Ubuntu update

```bash
cd ~/getitall && bash ./getitall update
```

The command fetches `origin/main` and advances only by fast-forward. It stages the exact Git revision, activates it, and verifies that the running process reports that revision. A failed activation restores and checks the previous running release where one exists. The Git checkout stays at the fetched revision so the command can retry it or fetch a corrected revision.

Verify from Ubuntu:

```bash
curl --noproxy '*' -fsS http://127.0.0.1:18981/health
systemctl is-active getitall.service
```

To see the sandbox from a workstation, create an SSH tunnel using the same SSH destination you normally use for core-node. For example, if core-node is configured in SSH:

```bash
ssh -N -L 18981:127.0.0.1:18981 coreeye@core-node
```

Open http://localhost:18981. The sample lists support browsing. Identity, database-backed catalog and booking, checkout, partner dashboards, and public HTTPS are later milestones.

## Development

Run `node app.mjs` to start the sandbox under Node 24. Run `node --test` to verify HTTP behavior and `bash -n getitall && bash -n ops/deploy.sh` to check the deployment scripts. Run public deployment through a separate approved release.
