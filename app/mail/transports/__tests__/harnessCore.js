/**
 * Test adapter: the Rust mail core's test harness (mail-core/src/bin/harness.rs)
 * as a `MailCore` (see ../native.js), over the harness's stdin and stdout.
 * The contract tests drive it through createNativeBridge and ipc.js, the
 * same path the phone apps take.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import readline from 'node:readline'

export const HARNESS = fileURLToPath(
  new URL('../../../../mail-core/target/debug/mail-core-harness', import.meta.url),
)

export const harnessBuilt = () => existsSync(HARNESS)

export function startHarness() {
  const child = spawn(HARNESS, [], { stdio: ['pipe', 'pipe', 'inherit'] })
  const pending = new Map()
  const listeners = new Set()
  let next = 1
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line)
    if (message.event) for (const l of listeners) l(JSON.stringify(message.event))
    else pending.get(message.id)?.(message.reply)
    pending.delete(message.id)
  })
  const request = (op, ...args) =>
    new Promise((resolve) => {
      const id = next++
      pending.set(id, resolve)
      child.stdin.write(`${JSON.stringify({ id, op, args })}\n`)
    })
  return {
    open: (config) => request('open', config),
    call: (id, method, args) => request('call', id, method, args),
    idle: (id, path) => request('idle', id, path),
    unidle: (id, idleId) => request('unidle', id, idleId),
    close: (id) => request('close', id),
    probeCertificate: (server) => request('probeCertificate', server),
    test: (config) => request('test', config),
    reachable: (server) => request('reachable', server),
    onEvent: (listener) => listeners.add(listener),
    stop: () => child.kill(),
  }
}
