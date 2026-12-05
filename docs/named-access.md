# Named sandbox access

Release 0.7.0 adds individual sign-in for the four dashboards and the mobile customer app. Ubuntu administrators assign a login to each existing sandbox actor. That actor's dashboard, city, organization and permissions carry over. Account commands run on a private Unix socket. Public visitors continue to browse the catalog.

## 1. Update Ubuntu

```bash
cd ~/getitall &&
bash ./getitall update &&
systemctl is-active getitall.service &&
curl --noproxy '*' -fsS http://127.0.0.1:18981/health
```

Expect `active` and version `0.7.1`. After the update the default demo access code still works, if one was previously configured.

## 2. Enable named sign-in

Run once on Ubuntu. The first command creates a root-only file and generates the session key inside it. Existing shared-code sessions end when named mode starts. If the named-access file already exists, the command leaves it intact.

```bash
sudo bash -c 'set -euC; umask 077; mkdir -p /etc/getitall; key=$(openssl rand -hex 32); printf "GETITALL_ACCESS_MODE=account\nGETITALL_SESSION_KEY=%s\n" "$key" > /etc/getitall/account.env' &&
sudo systemctl restart getitall.service &&
systemctl is-active getitall.service &&
curl --noproxy '*' -fsS http://127.0.0.1:18981/api/v1/sign-in
```

Expected sign-in status includes `"accessMode":"account"` and `"actors":[]`. Entries are managed on the server. The browser asks for login name and password. The response includes the minimum length for new passwords.

## 3. Provision dashboard logins

```bash
cd ~/getitall
bash ./getitall account list
bash ./getitall account provision operator owner-admin
bash ./getitall account provision seller cedar-distributor
bash ./getitall account provision provider bengaluru-provider
bash ./getitall account provision customer buyer-test
```

Each command prompts once for a password. The private development sandbox defaults to a minimum of 6 characters. The terminal hides the input. The first argument is the actor ID shown by `account list`. The second is the new login name. The command keeps the existing city and organization permissions. To assign Mysuru and finance testers, use the actor IDs shown by `account list`, such as `operator-two`, `launch-review`, `finance`, and `finance-review`. Use a distinct login and passphrase for each.

For stricter access, set `GETITALL_PASSWORD_MIN_LENGTH=15` in `/etc/getitall/account.env` and restart `getitall.service`. The setting accepts 6–128 characters and applies to new or reset passwords. Existing passwords continue to work. Add `--confirm` to `account provision` or `account reset` when you want to enter the password twice.

## 4. Sign in and verify

On your workstation, start the SSH tunnel, then open [private sign-in](http://localhost:18981/sign-in).

```bash
ssh -N -L 18981:127.0.0.1:18981 coreeye@core-node
```

Verify that `owner-admin` opens Main Admin, `cedar-distributor` opens Product Distributor, `bengaluru-provider` opens Service Provider, and `buyer-test` opens Customer Dashboard. A customer is denied access to Main Admin. For the Android or iOS test app, rebuild from version 0.7.0 and sign in as a provisioned customer. See [mobile setup](mobile-pilot.md).

## 5. Operate account access

```bash
bash ./getitall account audit
bash ./getitall account revoke buyer-test
bash ./getitall account reset buyer-test
bash ./getitall account disable buyer-test
bash ./getitall account enable buyer-test
```

Use the command that matches the situation. **Revoke** ends existing web and mobile sessions without changing the passphrase. **Reset** changes the passphrase and ends sessions. **Disable** blocks sign-in and ends sessions. **Enable** allows sign-in again. Five incorrect named-account attempts lock the login for 15 minutes. A reset clears the lock. The audit lists sign-in and account-management events without credentials.

**Recovery.** A database restore preserves provisioned accounts and clears both browser and mobile sessions. Keep backups private. Use the same root-managed session configuration on the recovered sandbox when testing. If the service rolls back to a version with the demo flow, the database keeps shared-code sessions blocked until named access is restored or the newer release is explicitly switched back to demo mode.

**Release boundary.** Named accounts replace the shared sandbox code when enabled. The app remains a private sandbox. Public account registration, MFA, identity verification, real payment and provider onboarding, and a live launch have separate approval and verification work. The shorter default is for the private development sandbox. Review the stronger password policy and MFA requirements before public access. [NIST SP 800-63B](https://pages.nist.gov/800-63-4/sp800-63b.html) · [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
