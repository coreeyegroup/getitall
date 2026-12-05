/**
 * access-gateway.mjs · Cloudflare Access verification for the Main Admin HTTPS host.
 *
 * Purpose: Verify the Access JWT signature, issuer, audience and expiry before the admin dashboard is served.
 * Must never: accept an unsigned or expired assertion, or fall back to anonymous access when verification is unavailable.
 * Dependencies: node:crypto, fetch. Consumers: app.mjs.
 */
import { createPublicKey, verify } from 'node:crypto'

export function accessEmail(value) {
  if (typeof value !== 'string') return null
  const email = value.trim().toLowerCase()
  return email.length <= 254 && /^[^\s@\u0000-\u001f\u007f]+@[^\s@\u0000-\u001f\u007f]+\.[^\s@\u0000-\u001f\u007f]+$/u.test(email) ? email : null
}

export function createAccessGateway({ host, issuer, audience, fetchKeys = fetch, now = Date.now }, named) {
  if ([host,issuer,audience].every(value => value === undefined)) return null
  if (!named || !/^(?:admin\.)[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host ?? '') || host.length > 253 ||
      !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer ?? '') || !/^[a-f0-9]{64}$/.test(audience ?? '')) {
    throw new Error('Admin HTTPS requires account mode and valid GETITALL_ADMIN_HOST, GETITALL_ACCESS_ISSUER and GETITALL_ACCESS_AUD.')
  }

  let keys = new Map()
  let expires = 0
  let refreshAfter = 0
  let pending
  let unavailable = false
  async function refreshKeys() {
    const time = now()
    if (time < refreshAfter) return
    refreshAfter = time + 30000
    try {
      const response = await fetchKeys(issuer + '/cdn-cgi/access/certs', {
        redirect:'error', signal:AbortSignal.timeout(5000),
      })
      if (!response.ok) throw new Error('Access key request failed.')
      const body = await response.json()
      if (!Array.isArray(body.keys) || body.keys.length > 32) throw new Error('Invalid Access key set.')
      const next = new Map()
      for (const key of body.keys) {
        if (key?.kty !== 'RSA' || !/^[A-Za-z0-9_-]{1,128}$/.test(key.kid ?? '') ||
            (key.alg && key.alg !== 'RS256') || (key.use && key.use !== 'sig')) continue
        const publicKey = createPublicKey({ key,format:'jwk' })
        if (publicKey.asymmetricKeyDetails.modulusLength >= 2048) next.set(key.kid,publicKey)
      }
      if (!next.size) throw new Error('No Access signing keys.')
      keys = next
      expires = now() + 600000
      unavailable = false
    } catch {
      unavailable = true
    }
  }

  async function authenticate(token) {
    if (typeof token !== 'string' || token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return {}
    const [encodedHeader,encodedClaims,signature] = token.split('.')
    let header, claims
    try {
      header = JSON.parse(Buffer.from(encodedHeader,'base64url').toString())
      claims = JSON.parse(Buffer.from(encodedClaims,'base64url').toString())
    } catch {
      return {}
    }
    const validClaims = () => {
      const seconds = Math.floor(now() / 1000)
      return claims?.type === 'app' && claims.iss === issuer && (Array.isArray(claims.aud) ? claims.aud.includes(audience) : claims.aud === audience) &&
        Number.isSafeInteger(claims.exp) && claims.exp > seconds &&
        (claims.nbf === undefined || (Number.isSafeInteger(claims.nbf) && claims.nbf <= seconds)) &&
        typeof claims.sub === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(claims.sub)
    }
    if (header?.alg !== 'RS256' || typeof header.kid !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(header.kid) || !validClaims()) return {}
    const email = accessEmail(claims.email)
    if (!email) return {}
    if (now() >= expires || !keys.has(header.kid)) {
      pending ??= refreshKeys().finally(() => { pending = undefined })
      await pending
    }
    if (now() >= expires) return { unavailable }
    const key = keys.get(header.kid)
    if (!key || !validClaims() ||
        !verify('RSA-SHA256',Buffer.from(encodedHeader + '.' + encodedClaims),key,Buffer.from(signature,'base64url'))) return {}
    return { email,subject:claims.sub }
  }

  return { host,origin:'https://' + host,authenticate }
}
