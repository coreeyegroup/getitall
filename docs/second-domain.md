# Same site on a second domain

`www.abcxyz.in` (or any other domain) can serve exactly the same site as `www.getitall.in`: same server, same
database, same pages, not a redirect. Decision: DEC-38. Replace `abcxyz.in` below with the real domain.

## 1. DNS (at the registrar or Cloudflare zone for the new domain)

| Type | Name | Value | Proxy |
|---|---|---|---|
| A | `@` (abcxyz.in) | the same IPv4 address as the `getitall.in` A record | DNS only (grey cloud) |
| A | `www` | the same IPv4 address | DNS only (grey cloud) |

Copy the `AAAA` record too if `getitall.in` has one. Keep **DNS only** until step 2 reports OK, because Caddy needs
to reach Let's Encrypt directly for the certificate. After that, Cloudflare's proxy (orange cloud) may be turned on
with SSL mode **Full (strict)**. Check with `dig +short abcxyz.in` and `dig +short www.abcxyz.in`.

## 2. Server (core-node)

```bash
cd ~/getitall && git switch main && git pull --ff-only
bash ./getitall alias list
bash ./getitall alias add abcxyz.in www.abcxyz.in
```

`alias add` adds the names to the Caddy block that already serves `getitall.in`, validates the whole configuration,
keeps a backup, reloads Caddy (restoring the backup if anything fails) and checks `https://HOST/` for each name.
`bash ./getitall alias remove abcxyz.in www.abcxyz.in` undoes it. If the public site is found under another name,
add `--like THAT_NAME` before `add`.

## 3. Check from any computer

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://www.abcxyz.in/products
curl -sS -o /dev/null -w '%{http_code}\n' https://abcxyz.in/
```

Both should print `200`. Data added through the admin or console shows on both domains at once.

## Search engines

Two domains with the same pages are duplicates: Google indexes one and hides the other; there is no penalty. If one
domain should rank, ask for a canonical (a `Link: <https://www.getitall.in/...>; rel="canonical"` header on the copy).
If both are separate brands meant to rank on their own, leave it as it is and add each domain to Google Search Console.

## What a copy does not change

Sign-in stays on `admin.getitall.in` and `console.getitall.in`. When the new platform's shop goes live, its allowed
hosts, cookie domain and payment return addresses must list every public domain (DEC-38).
