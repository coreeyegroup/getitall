/**
 * account-cli.mjs · Command-line client for the private account control socket.
 *
 * Purpose: Forward an administrator's account command (password on stdin) to the running service.
 * Must never: accept a password as a command-line argument or print it.
 * Dependencies: node:http over the Unix socket. Consumers: ./getitall account.
 */
import { request } from 'node:http'
import { readFileSync } from 'node:fs'

const [action,first,second,...extra] = process.argv.slice(2)
const arity = { list:0,audit:0,provision:2,reset:1,disable:1,enable:1,revoke:1,'bind-access':2,'unbind-access':1 }
const used = process.argv.length - 3
if (!Object.hasOwn(arity,action) || used !== arity[action] || extra.length) {
  console.error('Usage: getitall account list|audit|provision ACTOR LOGIN|reset LOGIN|disable LOGIN|enable LOGIN|revoke LOGIN|bind-access LOGIN EMAIL|unbind-access LOGIN')
  process.exit(2)
}
const command = { action }
if (action === 'provision') Object.assign(command,{ actor:first,login:second })
else if (first) command.login = first
if (action === 'bind-access') command.email = second
if (['provision','reset'].includes(action)) command.password = readFileSync(0,'utf8')
const payload = JSON.stringify(command)
const remote = request({ socketPath:'/run/getitall/identity.sock',path:'/command',method:'POST',
  headers:{ 'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload) } },response => {
  let message = ''
  response.setEncoding('utf8')
  response.on('data',part => { message += part })
  response.on('end',() => {
    try {
      const result = JSON.parse(message)
      if (response.statusCode === 200) console.log(JSON.stringify(result.result,null,2))
      else {
        console.error(result.error)
        process.exitCode = 1
      }
    } catch {
      console.error('Account service returned an invalid response.')
      process.exitCode = 1
    }
  })
})
remote.setTimeout(10000,() => remote.destroy())
remote.on('error',() => {
  console.error('Account control socket is unavailable. Check that named-account mode is running.')
  process.exitCode = 1
})
remote.end(payload)
