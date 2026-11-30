/**
 * Account setup in the main process: discovering servers and testing a
 * configuration before it is saved.
 *
 * The renderer cannot do either itself: it has no DNS, and its CSP (rightly)
 * lets it fetch nothing but the app. Both functions take plain data, validate
 * it, and return plain data — no session is kept.
 */
import dns from 'node:dns/promises'
import net from 'node:net'
import tls from 'node:tls'
import { discover, isHostName, splitAddress } from '../../app/mail/setup/discover.js'
import { MailError, MAIL_ERROR_CODES as E } from '../../app/mail/errors.js'
import { toMailError } from './errors.js'

const FETCH_TIMEOUT = 6_000
const PROBE_TIMEOUT = 4_000
const MAX_BODY = 256 * 1024
const TEST_TIMEOUT = 25_000

/** A resolver with a short timeout: a slow DNS server must not stall setup. */
const resolver = new dns.Resolver({ timeout: 4_000, tries: 2 })

/** HTTPS GET of a small text document; null on any failure, redirect to http, or oversize. */
async function fetchText(url) {
  if (!url.startsWith('https://')) return null
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
      headers: { accept: 'application/xml, text/xml;q=0.9, */*;q=0.1' },
      credentials: 'omit',
    })
    if (!response.ok || !response.url.startsWith('https://')) return null
    const length = Number(response.headers.get('content-length') ?? 0)
    if (length > MAX_BODY) return null
    const text = await response.text()
    return text.length > MAX_BODY ? null : text
  } catch {
    return null
  }
}

/** Whether an HTTPS endpoint exists (answers with anything but 404). */
async function exists(url) {
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
      credentials: 'omit',
    })
    return response.status !== 404 && response.status < 500
  } catch {
    return false
  }
}

/**
 * Whether something answers on a port: a TLS handshake (whatever the
 * certificate) for implicit TLS, a TCP connection otherwise. Nothing is sent.
 */
function reachable({ host, port, security }) {
  return new Promise((resolve) => {
    const done = (ok, socket) => {
      socket.destroy()
      resolve(ok)
    }
    const socket =
      security === 'tls'
        ? tls.connect({
            host,
            port,
            servername: host,
            rejectUnauthorized: false,
            timeout: PROBE_TIMEOUT,
          })
        : net.connect({ host, port, timeout: PROBE_TIMEOUT })
    socket.once(security === 'tls' ? 'secureConnect' : 'connect', () => done(true, socket))
    socket.once('timeout', () => done(false, socket))
    socket.once('error', () => done(false, socket))
  })
}

/**
 * Find the servers for an address.
 *
 * @param {unknown} email
 */
export async function discoverAccount(email) {
  if (typeof email !== 'string' || email.length > 320 || !splitAddress(email)) {
    throw new MailError(E.PROTOCOL_ERROR, 'Not an email address')
  }
  return discover(email, {
    fetchText,
    exists,
    reachable,
    resolveSrv: (name) => resolver.resolveSrv(name).catch(() => []),
    resolveMx: (domain) =>
      resolver
        .resolveMx(domain)
        .then((list) => list.sort((a, b) => a.priority - b.priority).map((r) => r.exchange))
        .catch(() => []),
  })
}

const withTimeout = (promise, ms, what) =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new MailError(E.TIMEOUT, `${what} took too long`)), ms),
    ),
  ])

const serialise = (error) => {
  const e = toMailError(error)
  return { code: e.code, message: e.message }
}

/**
 * Sign in to both servers and sign out again. Each side is reported on its
 * own, so the user knows which one to fix.
 *
 * @param {object} config Already validated (sessions.sanitiseConfig).
 * @param {(config: object) => object} createTransport
 * @returns {Promise<{ incoming: { ok: boolean, error?: object }, outgoing: { ok: boolean, error?: object } }>}
 */
export async function testAccount(config, createTransport) {
  for (const s of [config.incoming, config.outgoing]) {
    if (s && !isHostName(s.host) && !net.isIP(s.host) && s.host !== 'localhost') {
      throw new MailError(E.PROTOCOL_ERROR, 'Invalid host')
    }
  }
  const transport = createTransport(config)
  const result = { incoming: { ok: false }, outgoing: { ok: false } }
  try {
    await withTimeout(transport.connect(), TEST_TIMEOUT, 'Signing in')
    result.incoming = { ok: true }
  } catch (error) {
    result.incoming = { ok: false, error: serialise(error) }
  }
  try {
    await withTimeout(transport.verifyOutgoing(), TEST_TIMEOUT, 'Signing in to the outgoing server')
    result.outgoing = { ok: true }
  } catch (error) {
    result.outgoing = { ok: false, error: serialise(error) }
  }
  await transport.close().catch(() => {})
  return result
}
