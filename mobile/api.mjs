const sessionKey = 'getitall.session.v1'
const uuidSource = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}'
const locations = { product: 'product-orders', service: 'service-bookings', legacy: 'activity' }
const mobilePrefix = '/api/v1/mobile'
const pendingKey = actor => 'getitall.pending.' + actor
const preferenceKey = actor => 'getitall.alerts.' + actor

export class MobileError extends Error {
  constructor(message, status = 0) {
    super(message)
    this.status = status
  }
}

export function parseReturnLink(url) {
  if (typeof url !== 'string') return null
  const match = url.match(new RegExp('^getitall-sandbox://return\\?kind=(product|service|legacy)&id=(' + uuidSource + ')$'))
  return match ? '/' + locations[match[1]] + '/' + match[2] : null
}

function isSession(value) {
  return value?.contract === 1 && /^[a-z0-9-]{1,50}$/.test(value?.actor ?? '') &&
    /^[a-f0-9]{64}$/.test(value?.token ?? '') && /^[a-f0-9]{64}$/.test(value?.csrf ?? '')
}

export function detailPath(kind, id) {
  return Object.hasOwn(locations, kind) && new RegExp('^' + uuidSource + '$').test(id)
    ? '/' + locations[kind] + '/' + id : null
}

export function createMobileClient({ origin, vault, uuid, fetcher = fetch, timeout = 12000 }) {
  const host = /^http:\/\/(127\.0\.0\.1|localhost):([0-9]{4,5})$/.exec(origin)
  if (!host || Number(host[2]) < 1024 || Number(host[2]) > 65535) throw new MobileError('Use the private loopback tunnel address.')
  let session
  let writing = false

  async function request(path, fields, credential = session) {
    const headers = { Accept: 'application/json' }
    if (credential) {
      headers.Authorization = 'Bearer ' + credential.token
      headers['X-CSRF-Token'] = credential.csrf
    }
    if (fields) headers['Content-Type'] = 'application/json'
    const signal = new AbortController()
    const timer = setTimeout(() => signal.abort(), timeout)
    try {
      const response = await fetcher(origin + mobilePrefix + path, {
        method: fields ? 'POST' : 'GET', headers, signal: signal.signal,
        credentials: 'omit', redirect: 'error', body: fields ? JSON.stringify(fields) : undefined,
      })
      const result = await response.json().catch(() => null)
      if (!response.ok) {
        if (response.status === 401 && credential?.token && session?.token === credential.token) {
          session = undefined
          await vault.remove(sessionKey)
        }
        const message = response.status === 404 && ['/sign-in','/session'].includes(path)
          ? 'This server does not support the mobile sandbox. Update Get It All on Ubuntu.'
          : result?.error ?? 'Server returned HTTP ' + response.status + '.'
        throw new MobileError(message, response.status)
      }
      if (!result || typeof result !== 'object') throw new MobileError('The server response could not be read. Try again.')
      return result
    } catch (error) {
      if (error instanceof MobileError) throw error
      throw new MobileError(signal.signal.aborted ? 'The server timed out. Try again.' : 'Could not reach the private server. Check the tunnel and try again.')
    } finally {
      clearTimeout(timer)
    }
  }

  async function savedPending() {
    if (!session) return null
    const content = await vault.get(pendingKey(session.actor))
    if (!content) return null
    try {
      const pending = JSON.parse(content)
      if (['/product-action','/service-action','/checkout'].includes(pending.path) && pending.fields &&
          !Array.isArray(pending.fields) && Object.values(pending.fields).every(field => typeof field === 'string')) {
        return pending
      }
    } catch {}
    throw new MobileError('Saved action cannot be read. Sign out and clear sandbox app data before trying again.')
  }

  async function submit(pending) {
    if (!session) throw new MobileError('Sign in to send your action.', 401)
    const account = session
    const key = pendingKey(account.actor)
    try {
      const result = await request(pending.path, pending.fields, account)
      await vault.remove(key)
      return result
    } catch (error) {
      if (error.status >= 400 && error.status < 500 && ![401,408,429].includes(error.status)) await vault.remove(key)
      throw error
    }
  }

  async function write(action) {
    if (writing) throw new MobileError('An action is already being sent.')
    writing = true
    try {
      return await action()
    } finally {
      writing = false
    }
  }

  return {
    get account() { return session ? { actor: session.actor, name: session.name } : null },
    accounts: () => request('/sign-in'),
    async restore() {
      const saved = await vault.get(sessionKey)
      if (!saved) return null
      try { session = JSON.parse(saved) } catch {}
      if (!isSession(session)) {
        session = undefined
        await vault.remove(sessionKey)
        return null
      }
      await request('/session')
      return this.account
    },
    async signIn(identity, credential, accessMode = 'demo') {
      const fields = accessMode === 'account' ? { login:identity, password:credential } : { actor:identity,code:credential }
      const result = await request('/sign-in', fields)
      if (!isSession(result)) throw new MobileError('The sandbox returned an unsupported sign-in response.')
      await vault.set(sessionKey, JSON.stringify(result))
      session = result
      return this.account
    },
    async signOut() {
      const credential = session
      session = undefined
      await vault.remove(sessionKey)
      if (!credential) return true
      try {
        await request('/sign-out', {}, credential)
        return true
      } catch (error) {
        return error.status === 401
      }
    },
    get: path => request(path),
    pending: savedPending,
    command(path, fields) {
      return write(async () => {
        if (!session) throw new MobileError('Sign in to send your action.', 401)
        if (!['/product-action','/service-action','/checkout'].includes(path)) throw new MobileError('Unsupported mobile action.')
        if (await savedPending()) throw new MobileError('Retry the saved action before sending another.')
        const pending = { path, fields: { ...fields, [path === '/checkout' ? 'key' : 'commandId']: uuid() } }
        await vault.set(pendingKey(session.actor), JSON.stringify(pending))
        return submit(pending)
      })
    },
    retry() {
      return write(async () => {
        const pending = await savedPending()
        if (!pending) throw new MobileError('There is no saved action to retry.')
        return submit(pending)
      })
    },
    async alertsPreference() {
      return session ? await vault.get(preferenceKey(session.actor)) === 'yes' : false
    },
    async setAlertsPreference(value) {
      if (!session) throw new MobileError('Sign in to update preferences.', 401)
      await vault.set(preferenceKey(session.actor), value ? 'yes' : 'no')
    },
  }
}
