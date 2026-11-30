/**
 * Content Security Policy for the desktop app's own pages, adapted from
 * numori-notes/electron/csp.js.
 *
 * The app shell may run its own scripts (by file, or inline by SHA-256 hash)
 * and talk to its own API. Nothing else: mail content is rendered separately,
 * in a sandboxed frame with its own, stricter policy (Task 6), and the
 * connections to mail servers are made by the main process, not the page, so
 * `connect-src` never needs to name a mail server.
 *
 * Sent as an enforcing header. Unlike Notes this app ships with the policy
 * enforced from the start: a mail client renders hostile input every day.
 */
import { createHash } from 'node:crypto'

export const CSP_HEADER = 'Content-Security-Policy'

/** 'sha256-…' sources for the inline scripts in an HTML page. */
export const inlineScriptHashes = (html) => {
  const hashes = []
  for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(attrs)) continue
    if (/type\s*=\s*["']?application\/(?:ld\+)?json/i.test(attrs)) continue
    hashes.push(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`)
  }
  return hashes
}

const originOf = (url) => {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/** The Numori account API, from the runtime config Nuxt writes into index.html. */
export const connectSourcesFromHtml = (html) => {
  const api = originOf(html.match(/apiBase:"([^"]*)"/)?.[1] ?? '')
  return api ? [api] : []
}

/** The policy for a page, given its HTML. */
export const buildCsp = (html) => {
  const directives = {
    'default-src': ["'self'"],
    'script-src': ["'self'", ...inlineScriptHashes(html)],
    'style-src': ["'self'", "'unsafe-inline'"],
    // https: is here only so a message's remote images can load once the user
    // allows them; the message frame narrows this again with its own policy,
    // which blocks them until then. Plain http images are never allowed.
    'img-src': ["'self'", 'data:', 'blob:', 'https:'],
    'font-src': ["'self'", 'data:'],
    'connect-src': ["'self'", ...connectSourcesFromHtml(html)],
    // Messages render in srcdoc frames, which need no frame-src entry.
    'frame-src': ["'none'"],
    'worker-src': ["'self'", 'blob:'],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'none'"],
  }
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${[...new Set(values)].join(' ')}`)
    .join('; ')
}
