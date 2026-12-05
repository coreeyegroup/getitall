/**
 * account-control.mjs · Private Unix-socket control server for account administration.
 *
 * Purpose: Accept provision/reset/disable/list commands from the root-only account CLI.
 * Must never: listen on a TCP port or accept requests from outside the 0600 socket.
 * Dependencies: accounts.mjs. Consumers: app.mjs.
 */
import { createServer } from 'node:http'

export function createAccountControl(accounts) {
  const server = createServer({ headersTimeout:5000, requestTimeout:8000 },async (request,response) => {
    const send = (status,data) => {
      response.writeHead(status,{ 'Content-Type':'application/json','Cache-Control':'no-store' })
      response.end(JSON.stringify(data))
    }
    if (request.method !== 'POST' || request.url !== '/command') return send(404,{ error:'Account command endpoint not found.' })
    try {
      let size = 0
      const parts = []
      for await (const chunk of request) {
        size += chunk.length
        if (size > 4096) return send(413,{ error:'Account command is too large.' })
        parts.push(chunk)
      }
      let fields
      try { fields = JSON.parse(Buffer.concat(parts).toString('utf8')) } catch {}
      if (!fields || Array.isArray(fields) || typeof fields !== 'object') return send(400,{ error:'Invalid account command.' })
      return send(200,{ result:await accounts.manage(fields) })
    } catch (error) {
      if (Number.isInteger(error.status)) return send(error.status,{ error:error.message })
      return send(500,{ error:'Account command failed.' })
    }
  })
  server.maxConnections = 4
  return server
}
