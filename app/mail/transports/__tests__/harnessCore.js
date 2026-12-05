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
import { createNativeBridge } from '../native.js'
import { createCoreHttp } from '../coreHttp.js'

export const HARNESS = fileURLToPath(
  new URL('../../../../mail-core/target/debug/mail-core-harness', import.meta.url),
)

export const harnessBuilt = () => existsSync(HARNESS)

let shared = null
/**
 * The core's HTTPS for a server, as the phones' JMAP and EWS get it
 * (coreHttp.js), over one harness per test file. The harness exits when
 * the test process does (its stdin closes).
 */
export function coreHttpFor(server) {
  shared ??= createNativeBridge(startHarness())
  return createCoreHttp(shared, server)
}

/**
 * The harness as the MailCore Capacitor plugin (native/): `{ … }` in,
 * `{ reply }` out, events to `addListener('event')`, so createPhoneMail can
 * be tested end to end. `extras` adds the platform's own methods
 * (authorize, buildInfo, resolve).
 */
export function harnessPlugin(core, extras = {}) {
  const reply = async (promise) => ({ reply: await promise })
  return {
    open: ({ config }) => reply(core.open(config)),
    call: ({ sessionId, method, args }) => reply(core.call(sessionId, method, args)),
    idle: ({ sessionId, path }) => reply(core.idle(sessionId, path)),
    unidle: ({ sessionId, idleId }) => reply(core.unidle(sessionId, idleId)),
    close: ({ sessionId }) => reply(core.close(sessionId)),
    probeCertificate: ({ server }) => reply(core.probeCertificate(server)),
    test: ({ config }) => reply(core.test(config)),
    reachable: ({ server }) => reply(core.reachable(server)),
    httpOpen: ({ options }) => reply(core.httpOpen(options)),
    httpRequest: ({ httpId, request }) => reply(core.httpRequest(httpId, request)),
    httpStream: ({ httpId, streamId, request }) =>
      reply(core.httpStream(httpId, streamId, request)),
    httpUnstream: ({ httpId, streamId }) => reply(core.httpUnstream(httpId, streamId)),
    httpClose: ({ httpId }) => reply(core.httpClose(httpId)),
    oauthExchange: ({ request }) => reply(core.oauthExchange(request)),
    checkInbox: ({ config, state }) => reply(core.checkInbox(config, state)),
    addListener: (event, listener) => {
      if (event === 'event') core.onEvent((payload) => listener({ payload }))
    },
    resolve: async () => ({ records: [] }),
    buildInfo: async () => ({ debug: false }),
    ...extras,
  }
}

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
    httpOpen: (options) => request('httpOpen', options),
    httpRequest: (id, req) => request('httpRequest', id, req),
    httpStream: (id, streamId, req) => request('httpStream', id, streamId, req),
    httpUnstream: (id, streamId) => request('httpUnstream', id, streamId),
    httpClose: (id) => request('httpClose', id),
    oauthExchange: (req) => request('oauthExchange', req),
    checkInbox: (config, state) => request('checkInbox', config, state),
    onEvent: (listener) => listeners.add(listener),
    stop: () => child.kill(),
  }
}
