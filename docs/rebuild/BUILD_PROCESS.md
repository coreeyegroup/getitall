# GETITALL build process: Git to merge to Ubuntu update (any AI model or person)

6 Dec 2026 · Core Eye Group · Live document: https://claude.ai/artifact/Wj5f5KwadKiYb5MSiq4VwU

GETITALL is built exactly like COREI-OS-MINI: any AI model (Claude, ChatGPT/Codex, Gemini, Copilot, Cursor) or person
builds on a branch, opens a pull request, CI and the owner check it, it merges to `main`, and one command updates the
Ubuntu server. The rules are in `AGENTS.md`; every AI tool's own file (`CLAUDE.md`, `GEMINI.md`,
`.github/copilot-instructions.md`, `.cursor/rules/getitall.mdc`) points to it.

## Steps

1. **Owner gives the task** as a GitHub issue (template "Work item").
2. **Agent claims it** with the label `claimed:<agent>` and comments with its branch name.
3. **Agent branches from the latest main:** `git fetch origin && git switch -c <agent>/<topic> origin/main`.
4. **Agent builds one thin slice with tests** and runs the whole suite.
5. **Agent merges main again and takes numbers last** (version, `DEC-n`, `MW-n`, migration), writes the
   `CHANGELOG.md` entry, and runs the release check until it prints `OK`.
6. **Agent opens the pull request** with the template filled in.
7. **CI and review.** Protected areas (`.github/CODEOWNERS`) wait for the owner.
8. **Squash and merge** when green and current; CI tags `v<version>`.
9. **Owner updates the server** with the command in `AGENTS.md` section 5.
10. **Owner confirms** the printed version and health answer; a bad release rolls back automatically.

## Transition from the 0.16 build

| Item | Until Build Phase 0 lands the new app | From Phase 0 |
|---|---|---|
| Code that runs on the server | 0.16 build (root `*.mjs`, `db/`, `ops/`) | New application (`apps/`, `modules/`, `packages/`) next to the 0.16 build until it replaces it |
| CI | `.github/workflows/sandbox.yml`, `node ops/release-check.mjs` | `.github/workflows/platform.yml` and `scripts/release-check.mjs` (in place since 0.18.0; both workflows run until the 0.16 build is removed) |
| Server update | `bash ./getitall update` | `bash ./getitall platform update` → `scripts/deploy.sh` (backup, migrate, health check, rollback) |
| Release tags | `v0.17.0` onwards by `release-tag.yml` | Same |

The 0.16 code is removed only when the new application has replaced what the server runs, in its own pull request
approved by the owner. Version plan: 0.17.0 opens the rebuild, each phase or slice raises the MINOR number, and 1.0.0
is the pilot launch (Phase 7).

## Owner settings in GitHub (once)

- Branch protection for `main`: require a pull request, require the CI check, require the branch to be up to date,
  require review from code owners.
- Labels: `work-item`, `claimed:claude`, `claimed:codex`, `claimed:gemini` (more as tools join).
