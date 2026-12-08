/**
 * Preparing a message for reading: sanitised HTML, linkified plain text,
 * inline images and attachments.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THREAT MODEL
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Every HTML message is hostile until proven otherwise. The defences are
 * layered, so a mistake in one is caught by the next:
 *
 *   1. DOMPurify removes scripts, event handlers, forms, frames, embedded
 *      objects, `<base>`, `<meta>`, `<link>` and any URL scheme other than
 *      http(s), mailto, cid and data images.
 *   2. Remote content is removed unless the user allows it: `<img src>`,
 *      `srcset`, `background`, `poster`, and `url(...)` in style attributes
 *      and `<style>` blocks (which is how most tracking pixels and CSS
 *      exfiltration tricks load). `@import` is always removed. What was
 *      removed is counted so the reader can offer to load it.
 *   3. The result is shown in an iframe with `sandbox` (no scripts, no
 *      forms, no popups, no top navigation) and its own Content Security
 *      Policy: no scripts, no connections, images only from `data:`/`blob:`
 *      (plus `https:` once remote content is allowed).
 *   4. Images, when allowed, load with no referrer.
 *
 * Link clicks never navigate the frame. The reader intercepts them, checks
 * the scheme again, and warns when the text of a link names a different site
 * from the one it really goes to.
 *
 * Framework-agnostic; DOMPurify needs a `window`, which the reader has and
 * the tests get from jsdom.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import createDOMPurify from 'dompurify'
import PostalMime from 'postal-mime'

/** Schemes a link may use. Anything else (javascript:, file:, data:…) is dropped. */
const SAFE_LINK = /^(?:https?:|mailto:)/i
/** Schemes an image may use before remote content is allowed. */
const LOCAL_IMAGE = /^(?:cid:|data:image\/(?:png|gif|jpe?g|webp|bmp);base64,|blob:)/i
const REMOTE = /^(?:https?:)?\/\//i

const FORBID_TAGS = [
  'script',
  'noscript',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'base',
  'meta',
  'link',
  'form',
  'input',
  'button',
  'select',
  'option',
  'textarea',
  'audio',
  'video',
  'source',
  'track',
  'portal',
  'svg',
  'math',
]

/** Strip remote `url(...)` and every `@import` from CSS text. */
function cleanCss(css, allowRemote, onBlocked) {
  let out = css.replace(/@import[^;]*;?/gi, () => {
    onBlocked()
    return ''
  })
  out = out.replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (match, _q, url) => {
    const value = url.trim()
    if (LOCAL_IMAGE.test(value)) return match
    if (allowRemote && /^https:/i.test(value)) return match
    onBlocked()
    return 'none'
  })
  // `expression()` (old IE) and `-moz-binding` can run code in some engines.
  return out.replace(/expression\s*\(|-moz-binding\s*:/gi, '')
}

/**
 * Sanitise an HTML message body.
 *
 * @param {string} html
 * @param {object} options
 * @param {Window} options.window A DOM window for DOMPurify.
 * @param {boolean} [options.allowRemote] Keep https images and styles.
 * @param {(cid: string) => string | null} [options.resolveCid] URL for an
 *   inline image (`cid:` reference), or null when there is none.
 * @returns {{ html: string, blockedRemote: number }}
 */
export function sanitizeMail(html, { window, allowRemote = false, resolveCid = () => null }) {
  const purify = createDOMPurify(window)
  let blockedRemote = 0
  const blocked = () => {
    blockedRemote++
  }

  purify.addHook('uponSanitizeElement', (node, data) => {
    if (data.tagName === 'style') {
      node.textContent = cleanCss(node.textContent ?? '', allowRemote, blocked)
    }
  })

  // Sources are decided before DOMPurify's own URI check, which would
  // otherwise drop some remote forms (protocol-relative `//host/…`) silently,
  // leaving them uncounted.
  purify.addHook('uponSanitizeAttribute', (node, data) => {
    const name = data.attrName
    if (name !== 'src' && name !== 'background' && name !== 'poster' && name !== 'srcset') return
    const value = String(data.attrValue ?? '').trim()
    if (name === 'srcset') {
      const allHttps = value.split(',').every((c) => /^\s*https:/i.test(c))
      if (!(allowRemote && allHttps)) {
        if (value) blocked()
        data.keepAttr = false
      }
      return
    }
    if (/^cid:/i.test(value)) {
      const url = resolveCid(value.slice(4).replace(/^<|>$/g, ''))
      if (url) data.attrValue = url
      else data.keepAttr = false
      return
    }
    if (LOCAL_IMAGE.test(value)) return
    if (allowRemote && /^https:/i.test(value)) {
      if (node.tagName === 'IMG') node.setAttribute('referrerpolicy', 'no-referrer')
      return
    }
    // Remote (or plain http) content: blocked, keeping the element so the
    // layout holds together.
    if (REMOTE.test(value) || /^http:/i.test(value)) blocked()
    data.keepAttr = false
    if (node.tagName === 'IMG') node.setAttribute('data-blocked', '')
  })

  purify.addHook('afterSanitizeAttributes', (node) => {
    // Links: only safe schemes, never a target, never a referrer.
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') ?? ''
      if (!SAFE_LINK.test(href.trim())) node.removeAttribute('href')
      node.removeAttribute('target')
      node.setAttribute('rel', 'noopener noreferrer')
    }

    if (node.hasAttribute('style')) {
      node.setAttribute('style', cleanCss(node.getAttribute('style'), allowRemote, blocked))
    }
  })

  const clean = purify.sanitize(html, {
    WHOLE_DOCUMENT: false,
    FORCE_BODY: true,
    FORBID_TAGS,
    FORBID_ATTR: ['action', 'formaction', 'ping', 'srcdoc', 'xlink:href'],
    ADD_TAGS: ['style'],
    ADD_ATTR: ['background', 'bgcolor', 'align', 'valign', 'border', 'cellpadding', 'cellspacing'],
    // Only these schemes survive in any URI-valued attribute.
    ALLOWED_URI_REGEXP:
      /^(?:https?:|mailto:|cid:|blob:|data:image\/(?:png|gif|jpe?g|webp|bmp);base64,|#)/i,
    ALLOW_DATA_ATTR: false,
  })
  return { html: clean, blockedRemote }
}

/**
 * The full document for the sandboxed frame.
 *
 * @param {string} body Sanitised HTML.
 * @param {object} [options]
 * @param {boolean} [options.allowRemote]
 */
export function frameDocument(body, { allowRemote = false } = {}) {
  const images = ['data:', 'blob:', allowRemote ? 'https:' : null].filter(Boolean).join(' ')
  const csp = [
    "default-src 'none'",
    `img-src ${images}`,
    "style-src 'unsafe-inline'",
    'font-src data:',
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ')
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<style>
  /* The frame grows to fit (HtmlFrame.vue), so it never scrolls vertically;
     a message wider than the pane still scrolls sideways. */
  html { color-scheme: light; overflow-x: auto; overflow-y: hidden; }
  body { margin: 0; padding: 16px; font: 14px/1.55 Inter, system-ui, -apple-system, sans-serif;
         color: #2d2a2e; background: #ffffff; overflow-wrap: anywhere; }
  img { max-width: 100%; height: auto; }
  img[data-blocked] { display: none; }
  table { max-width: 100%; }
  pre { white-space: pre-wrap; }
  blockquote { margin: 0 0 0 4px; padding-left: 12px; border-left: 3px solid #e8e6e3; color: #5b595c; }
  a { color: #cc2d56; }
</style></head><body>${body}</body></html>`
}

// ── Plain text ───────────────────────────────────────────────────────────

const URL_IN_TEXT = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+[^\s<>"')\].,;:!?]/gi
const EMAIL_IN_TEXT = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi

/**
 * Split one line of text into plain and link segments.
 * @param {string} line
 * @returns {Array<{ text: string, href?: string }>}
 */
export function linkify(line) {
  const matches = []
  for (const m of line.matchAll(URL_IN_TEXT)) {
    matches.push({
      start: m.index,
      end: m.index + m[0].length,
      text: m[0],
      href: m[0].startsWith('www.') ? `https://${m[0]}` : m[0],
    })
  }
  for (const m of line.matchAll(EMAIL_IN_TEXT)) {
    if (matches.some((x) => m.index >= x.start && m.index < x.end)) continue
    matches.push({ start: m.index, end: m.index + m[0].length, text: m[0], href: `mailto:${m[0]}` })
  }
  matches.sort((a, b) => a.start - b.start)
  const out = []
  let pos = 0
  for (const m of matches) {
    if (m.start > pos) out.push({ text: line.slice(pos, m.start) })
    out.push({ text: m.text, href: m.href })
    pos = m.end
  }
  if (pos < line.length) out.push({ text: line.slice(pos) })
  return out
}

/**
 * Plain-text body as blocks: ordinary paragraphs, and quoted runs (lines
 * starting with `>`, plus the "On … wrote:" line before them), which the
 * reader collapses. Each block is a list of lines, each line a list of
 * segments from linkify().
 *
 * @param {string} text
 * @returns {Array<{ quoted: boolean, lines: Array<Array<{ text: string, href?: string }>> }>}
 */
export function textBlocks(text) {
  const lines = (text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const blocks = []
  let current = null
  lines.forEach((raw, i) => {
    const attribution = /^On .+(wrote|escribió):\s*$/.test(raw) && /^\s*>/.test(lines[i + 1] ?? '')
    const quoted = attribution || /^\s*>/.test(raw)
    const line = quoted && !attribution ? raw.replace(/^\s*>\s?/, '') : raw
    if (!current || current.quoted !== quoted) {
      current = { quoted, lines: [] }
      blocks.push(current)
    }
    current.lines.push(linkify(line))
  })
  // Blank lines at the end of a block add nothing; an all-blank block goes.
  const blank = (line) => line.every((s) => !s.text.trim())
  for (const block of blocks) {
    while (block.lines.length && blank(block.lines.at(-1))) block.lines.pop()
  }
  return blocks.filter((block) => block.lines.length)
}

// ── Links ────────────────────────────────────────────────────────────────

/** The host of a URL, or null. */
function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return null
  }
}

/**
 * Whether a link's visible text names a different site from where it goes —
 * the shape of most phishing links ("paypal.com" pointing elsewhere).
 * Returns the two hosts when they differ, or null.
 *
 * @param {string} href
 * @param {string} text
 * @returns {{ shown: string, actual: string } | null}
 */
export function linkMismatch(href, text) {
  if (!/^https?:/i.test(href)) return null
  const actual = hostOf(href)
  const candidate = (text ?? '')
    .trim()
    .match(/^(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:[/:?#]\S*)?$/i)
  if (!actual || !candidate) return null
  const shown = candidate[1].replace(/^www\./, '').toLowerCase()
  if (shown === actual || actual.endsWith(`.${shown}`)) return null
  return { shown, actual }
}

// ── Parsing for the reader ───────────────────────────────────────────────

/**
 * Parse raw bytes into what the reader needs, including attachment content
 * (which the cached `bodies` row deliberately leaves out).
 *
 * @param {Uint8Array} raw
 */
export async function parseForReading(raw) {
  const mail = await PostalMime.parse(raw)
  return {
    html: mail.html ?? null,
    text: mail.text ?? '',
    attachments: mail.attachments.map((a, index) => ({
      index,
      filename: a.filename || null,
      mimeType: a.mimeType || 'application/octet-stream',
      disposition: a.disposition,
      contentId: a.contentId ? a.contentId.replace(/^<|>$/g, '') : null,
      content: a.content instanceof ArrayBuffer ? new Uint8Array(a.content) : a.content,
    })),
  }
}

/**
 * Attachments to list under the message: everything except inline images the
 * HTML actually shows.
 *
 * @param {Array<object>} attachments
 * @param {string | null} html
 */
export function listedAttachments(attachments, html) {
  return attachments.filter((a) => {
    if (!a.contentId || !html) return true
    const used = html.includes(`cid:${a.contentId}`)
    return !(used && a.disposition !== 'attachment')
  })
}
