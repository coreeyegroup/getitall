/**
 * accounts.mjs · Named accounts: logins, password verifiers, lockout, sessions and admin access binding.
 *
 * Purpose: Own named_* and identity_* tables; switch between demo and account mode.
 * Must never: store or log a plain password, or allow shared demo sessions in account mode.
 * Dependencies: node:crypto (scrypt). Consumers: store.mjs, account-control.mjs.
 */
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { accessEmail } from './access-gateway.mjs'

const derive = promisify(scrypt)
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 }
const loginPattern = /^[a-z][a-z0-9._-]{2,47}$/
const lifetime = 8 * 3600000
const accountLock = 15 * 60000
const secret = () => randomBytes(32).toString('hex')

function normalizePassword(value, minimum = 1) {
  if (typeof value !== 'string' || value.length > 256) return null
  const v = value.normalize('NFC')
  const length = [...v].length
  return length >= minimum && length <= 128 && !/[\0\r\n]/.test(v) ? v : null
}

export function createAccounts({ get, all, run, transaction, key, fail, now, minPasswordLength, adminEligible }) {
  let verifying = 0
  const placeholderSalt = secret()
  const digest = (token, channel, scope) => createHmac('sha256', key)
    .update(scope ? JSON.stringify(['admin',scope,token]) : 'account:' + channel + ':' + token).digest('hex')
  const accessActor = email => {
    const binding = get(`SELECT n.actor_id FROM named_access_binding b
      JOIN named_account n ON n.actor_id=b.actor_id WHERE b.email=? AND n.enabled=1`,email)
    return binding && adminEligible(binding.actor_id) ? binding.actor_id : undefined
  }
  const mode = () => get('SELECT mode FROM identity_mode WHERE id=1').mode
  const event = (actor, login, action) =>
    run('INSERT INTO identity_event(actor_id,login,event,recorded) VALUES (?,?,?,?)', actor, login, action, now())
  const revoke = actor => run('DELETE FROM named_session WHERE actor_id=?',actor).changes

  function setMode(requested) {
    if (!['demo','account'].includes(requested)) throw new Error('GETITALL_ACCESS_MODE must be demo or account.')
    transaction(() => {
      if (mode() === requested) return
      // Revoke old credentials when crossing the sandbox sign-in boundary.
      run('DELETE FROM session')
      run('DELETE FROM named_session')
      run('UPDATE identity_mode SET mode=? WHERE id=1', requested)
    })
  }

  async function signIn(login, password, channel, allowed, scope) {
    if (mode() !== 'account' || !['web','mobile'].includes(channel)) fail(401, 'Sign-in failed.')
    const name = typeof login === 'string' ? login.toLowerCase().trim() : ''
    const supplied = normalizePassword(password)
    if (!loginPattern.test(name) || !supplied) fail(401, 'Sign-in failed.')
    if (verifying >= 2) fail(429, 'Sign-in is busy. Try again shortly.')
    const account = get('SELECT * FROM named_account WHERE login=?', name)
    if (scope && (!account || !allowed(account.actor_id))) fail(401, 'Sign-in failed.')
    if (account?.locked_until > now()) fail(401, 'Sign-in failed.')
    let matches
    verifying += 1
    try {
      const actual = await derive(supplied, Buffer.from(account?.salt ?? placeholderSalt,'hex'),32,scryptOptions)
      const expected = Buffer.from(account?.verifier ?? '0'.repeat(64),'hex')
      matches = timingSafeEqual(actual,expected)
    } finally {
      verifying -= 1
    }

    const signedIn = transaction(() => {
      const current = get('SELECT * FROM named_account WHERE login=?',name)
      if (!current?.enabled || current.salt !== account?.salt || current.locked_until > now() || mode() !== 'account') return null
      if (scope && !allowed(current.actor_id)) return null
      if (!matches || (!scope && !allowed(current.actor_id))) {
        const count = (current.locked_until && current.locked_until <= now() ? 0 : current.failed_attempts) + 1
        run('UPDATE named_account SET failed_attempts=?,locked_until=? WHERE actor_id=?',
          count,count >= 5 ? now()+accountLock : 0,current.actor_id)
        event(current.actor_id,name,'sign_in_failed')
        return null
      }
      run('UPDATE named_account SET failed_attempts=0,locked_until=0 WHERE actor_id=?',current.actor_id)
      run('DELETE FROM named_session WHERE expires<=?',now())
      const token = secret()
      const csrf = secret()
      run('INSERT INTO named_session VALUES (?,?,?,?,?)',digest(token,channel,scope),current.actor_id,channel,csrf,now()+lifetime)
      event(current.actor_id,name,'sign_in_' + channel)
      return { token,csrf,actor:current.actor_id }
    })
    if (!signedIn) fail(401, 'Sign-in failed.')
    return signedIn
  }

  function session(token, channel, scope) {
    return get(`SELECT s.actor_id,s.csrf,a.name,n.login FROM named_session s JOIN actor a ON a.id=s.actor_id
      JOIN named_account n ON n.actor_id=s.actor_id
      WHERE s.digest=? AND s.channel=? AND n.enabled=1 AND s.expires>? AND (SELECT mode FROM identity_mode WHERE id=1)='account'`,
    digest(token,channel,scope),channel,now())
  }

  async function manage({ action, actor, login, password, email }) {
    if (mode() !== 'account') fail(409, 'Named-account mode is disabled.')
    if (action === 'list') return all(`SELECT a.id AS actor,a.name,n.login,n.enabled,n.locked_until,b.email AS access_email,
      (SELECT group_concat(g.role || '@' || g.city_id ||
        CASE WHEN g.org_id='' THEN '' ELSE ':' || g.org_id END, ', ')
          FROM grant_scope g WHERE g.actor_id=a.id) AS scope
      FROM actor a LEFT JOIN named_account n ON n.actor_id=a.id
      LEFT JOIN named_access_binding b ON b.actor_id=n.actor_id ORDER BY a.id`)
    if (action === 'audit') return all('SELECT actor_id,login,event,recorded FROM identity_event ORDER BY id DESC LIMIT 50')
    if (!['provision','reset','disable','enable','revoke','bind-access','unbind-access'].includes(action)) fail(400, 'Unknown account command.')
    const name = typeof login === 'string' ? login.toLowerCase().trim() : ''
    if (!loginPattern.test(name)) fail(400, 'Use a login name with 3–48 letters, digits, dots, hyphens or underscores.')
    let salt, verifier
    if (action === 'provision' || action === 'reset') {
      const value = normalizePassword(password,minPasswordLength)
      if (!value) fail(400, `Choose a password of ${minPasswordLength}–128 characters.`)
      salt = secret()
      verifier = (await derive(value,Buffer.from(salt,'hex'),32,scryptOptions)).toString('hex')
    }
    return transaction(() => {
      if (mode() !== 'account') fail(409, 'Named-account mode is disabled.')
      const account = get('SELECT actor_id,enabled FROM named_account WHERE login=?',name)
      if (action === 'provision') {
        if (typeof actor !== 'string' || !get('SELECT 1 FROM actor WHERE id=?',actor)) fail(404, 'Actor does not exist.')
        if (account || get('SELECT 1 FROM named_account WHERE actor_id=?',actor)) fail(409, 'Login or actor already has an account.')
        run('INSERT INTO named_account(actor_id,login,salt,verifier) VALUES (?,?,?,?)',actor,name,salt,verifier)
        event(actor,name,action)
        return { action,actor,login:name }
      }
      if (!account) fail(404, 'Named account not found.')
      if (action === 'bind-access') {
        const normalized = accessEmail(email)
        if (!normalized) fail(400, 'Enter the email used for Cloudflare Access.')
        if (!adminEligible(account.actor_id)) fail(403, 'This account needs an admin dashboard role.')
        const previous = get('SELECT actor_id FROM named_access_binding WHERE email=?',normalized)
        if (previous?.actor_id === account.actor_id) return { action,actor:account.actor_id,login:name,revoked:0 }
        if (previous) fail(409, 'This Access email already belongs to another account.')
        run(`INSERT INTO named_access_binding(actor_id,email) VALUES (?,?)
          ON CONFLICT(actor_id) DO UPDATE SET email=excluded.email`,account.actor_id,normalized)
      } else if (action === 'unbind-access') {
        run('DELETE FROM named_access_binding WHERE actor_id=?',account.actor_id)
      } else if (action === 'reset') {
        run('UPDATE named_account SET salt=?,verifier=?,failed_attempts=0,locked_until=0 WHERE actor_id=?',
          salt,verifier,account.actor_id)
      } else if (action === 'disable' || action === 'enable') {
        run('UPDATE named_account SET enabled=?,failed_attempts=0,locked_until=0 WHERE actor_id=?',
          action === 'enable' ? 1 : 0,account.actor_id)
      }
      const revoked = revoke(account.actor_id)
      event(account.actor_id,name,action)
      return { action,actor:account.actor_id,login:name,revoked }
    })
  }

  return {
    setMode, signIn, session, manage, accessActor,
    signOut: (token,channel,scope) => run('DELETE FROM named_session WHERE digest=? AND channel=?',digest(token,channel,scope),channel),
  }
}
