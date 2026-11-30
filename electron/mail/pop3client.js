/**
 * A small POP3 client (RFC 1939, RFC 2449 CAPA, RFC 2595 STLS), binary-safe.
 *
 * Written here rather than taken from npm because the transport contract
 * needs message bytes exactly as stored, and the available client decodes
 * responses as UTF-8 text (mangling 8-bit messages) and has no STLS.
 *
 * One client is one session: connect, authenticate, issue commands one at a
 * time, QUIT. Multi-line responses are returned as Buffers with the
 * terminating "." removed and dot-stuffing undone.
 */
import net from 'node:net'
import tls from 'node:tls'
import { MailError, MAIL_ERROR_CODES as E } from '../../app/mail/errors.js'

const CRLF = Buffer.from('\r\n')
const END = Buffer.from('\r\n.\r\n')
const MAX_RESPONSE = 100 * 1024 * 1024 // a 100 MB message is the most we accept

/** Error carrying the server's -ERR text, and a hint at what it means. */
export class Pop3Error extends Error {
  constructor(message, { code = 'POP3_ERR', response = '' } = {}) {
    super(message)
    this.name = 'Pop3Error'
    this.code = code
    this.response = response
  }
}

/**
 * @param {object} options
 * @param {string} options.host
 * @param {number} options.port
 * @param {'tls' | 'starttls' | 'none'} options.security
 * @param {import('node:tls').ConnectionOptions} [options.tlsOptions]
 * @param {number} [options.timeout] Milliseconds of silence before giving up.
 */
export function createPop3Client({ host, port, security, tlsOptions = {}, timeout = 30_000 }) {
  let socket = null
  let buffer = Buffer.alloc(0)
  /** The reply being waited for: { multiline, resolve, reject }. */
  let waiting = null
  let queue = Promise.resolve()
  let closed = false
  let onClose = () => {}
  let capabilities = new Set()

  function attach(s) {
    socket = s
    s.setTimeout(timeout)
    s.on('data', onData)
    s.on('timeout', () => fail(new MailError(E.TIMEOUT, 'The POP3 server stopped answering')))
    s.on('error', (error) => fail(error))
    s.on('close', () => {
      if (!closed) {
        closed = true
        fail(new MailError(E.CONNECTION_LOST, 'Connection closed'))
        onClose()
      }
    })
  }

  function fail(error) {
    const w = waiting
    waiting = null
    if (w) w.reject(error)
  }

  function onData(chunk) {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk
    if (buffer.length > MAX_RESPONSE) {
      fail(new MailError(E.PROTOCOL_ERROR, 'Response too large'))
      socket.destroy()
      return
    }
    drain()
  }

  function drain() {
    if (!waiting) return
    const lineEnd = buffer.indexOf(CRLF)
    if (lineEnd < 0) return
    const status = buffer.subarray(0, lineEnd).toString('latin1')
    if (status.startsWith('-ERR')) {
      buffer = buffer.subarray(lineEnd + 2)
      const w = waiting
      waiting = null
      w.reject(new Pop3Error(status.slice(4).trim() || 'Command refused', { response: status }))
      return
    }
    if (!status.startsWith('+')) {
      const w = waiting
      waiting = null
      w.reject(new MailError(E.PROTOCOL_ERROR, `Unexpected reply: ${status.slice(0, 80)}`))
      return
    }
    if (!waiting.multiline) {
      buffer = buffer.subarray(lineEnd + 2)
      const w = waiting
      waiting = null
      w.resolve({ status, data: null })
      return
    }
    // Multi-line: everything up to CRLF.CRLF. An empty body ends straight after the status line.
    const bodyStart = lineEnd + 2
    let end
    if (buffer.subarray(bodyStart, bodyStart + 3).toString('latin1') === '.\r\n')
      end = bodyStart - 2
    else {
      end = buffer.indexOf(END, bodyStart)
      if (end < 0) return
    }
    // Keep the CRLF that ends the last line: it is part of the message.
    const body = end >= bodyStart ? buffer.subarray(bodyStart, end + 2) : Buffer.alloc(0)
    buffer = buffer.subarray(end + END.length)
    const w = waiting
    waiting = null
    w.resolve({ status, data: unstuff(body) })
  }

  /** Read the next reply. */
  function reply(multiline) {
    return new Promise((resolve, reject) => {
      waiting = { multiline, resolve, reject }
      drain()
    })
  }

  /** Send a command and read its reply, one command at a time. */
  function command(line, { multiline = false } = {}) {
    const run = queue.then(async () => {
      if (closed || !socket) throw new MailError(E.CONNECTION_LOST, 'Not connected')
      const pending = reply(multiline)
      socket.write(`${line}\r\n`, 'latin1')
      return pending
    })
    queue = run.catch(() => {})
    return run
  }

  async function open() {
    const plain = security !== 'tls'
    const s = plain ? net.connect({ host, port }) : tls.connect({ host, port, ...tlsOptions })
    await new Promise((resolve, reject) => {
      s.once(plain ? 'connect' : 'secureConnect', resolve)
      s.once('error', reject)
      s.setTimeout(timeout, () => reject(new MailError(E.TIMEOUT, 'No connection')))
    })
    attach(s)
    await reply(false) // greeting
  }

  async function startTls() {
    await command('STLS')
    const raw = socket
    raw.removeAllListeners('data')
    raw.removeAllListeners('timeout')
    raw.removeAllListeners('close')
    raw.removeAllListeners('error')
    const secured = tls.connect({ socket: raw, ...tlsOptions })
    await new Promise((resolve, reject) => {
      secured.once('secureConnect', resolve)
      secured.once('error', reject)
    })
    buffer = Buffer.alloc(0)
    attach(secured)
  }

  async function capa() {
    try {
      const { data } = await command('CAPA', { multiline: true })
      return new Set(
        data
          .toString('latin1')
          .split('\r\n')
          .map((l) => l.trim().split(/\s+/)[0]?.toUpperCase())
          .filter(Boolean),
      )
    } catch {
      return new Set()
    }
  }

  return {
    /**
     * Connect and sign in. STARTTLS is required when chosen: a server that
     * does not offer it is refused, never used in the clear.
     */
    async login(user, password) {
      // A CR or LF would end the command early and let the rest run as another.
      if (/[\r\n]/.test(user) || /[\r\n]/.test(password)) {
        throw new MailError(E.AUTH_FAILED, 'Username or password contains a line break')
      }
      await open()
      if (security === 'starttls') {
        const before = await capa()
        if (!before.has('STLS'))
          throw new MailError(E.TLS_ERROR, 'The server does not offer STARTTLS')
        await startTls()
      }
      capabilities = await capa()
      try {
        await command(`USER ${user}`)
        await command(`PASS ${password}`)
      } catch (error) {
        if (error instanceof Pop3Error) {
          throw new MailError(
            /IN-USE|lock/i.test(error.message) ? E.SERVER_ERROR : E.AUTH_FAILED,
            error.message,
          )
        }
        throw error
      }
    },

    get capabilities() {
      return capabilities
    },

    /** @returns {Promise<{ count: number, size: number }>} */
    async stat() {
      const { status } = await command('STAT')
      const [, count, size] = status.match(/^\+OK\s+(\d+)\s+(\d+)/) ?? []
      return { count: Number(count ?? 0), size: Number(size ?? 0) }
    },

    /** @returns {Promise<Array<{ number: number, uid: string }>>} */
    async uidl() {
      const { data } = await command('UIDL', { multiline: true })
      return lines(data).map((l) => {
        const [number, uid] = l.split(/\s+/)
        return { number: Number(number), uid }
      })
    },

    /** @returns {Promise<Map<number, number>>} message number → size */
    async list() {
      const { data } = await command('LIST', { multiline: true })
      return new Map(lines(data).map((l) => l.split(/\s+/).map(Number)))
    },

    /** The headers and the first `bodyLines` lines. */
    async top(number, bodyLines = 0) {
      return (await command(`TOP ${number} ${bodyLines}`, { multiline: true })).data
    },

    async retr(number) {
      return (await command(`RETR ${number}`, { multiline: true })).data
    },

    async dele(number) {
      await command(`DELE ${number}`)
    },

    /** End the session; deletions take effect only now (RFC 1939 §6). */
    async quit() {
      if (closed || !socket) return
      try {
        await command('QUIT')
      } finally {
        closed = true
        socket.end()
      }
    },

    /** Drop the connection without QUIT: pending deletions are discarded. */
    destroy() {
      closed = true
      socket?.destroy()
    },

    onClose(callback) {
      onClose = callback
    },
  }
}

const lines = (data) =>
  data
    .toString('latin1')
    .split('\r\n')
    .map((l) => l.trim())
    .filter(Boolean)

/** Undo dot-stuffing: a line starting with ".." starts with "." (RFC 1939 §3). */
function unstuff(body) {
  if (!body.includes(Buffer.from('\r\n..')) && !(body[0] === 0x2e && body[1] === 0x2e))
    return Buffer.from(body)
  const parts = []
  let start = 0
  let lineStart = 0
  for (let i = 0; i <= body.length; i++) {
    const atLineStart = i === lineStart
    if (atLineStart && body[i] === 0x2e && body[i + 1] === 0x2e) {
      parts.push(body.subarray(start, i))
      start = i + 1
    }
    if (body[i] === 0x0d && body[i + 1] === 0x0a) {
      lineStart = i + 2
    }
  }
  parts.push(body.subarray(start))
  return Buffer.concat(parts)
}
