/**
 * Electron main process for Numori Mail.
 *
 * Adapted from numori-notes/electron/main.js: the Nuxt static build is served
 * over a privileged `app://` scheme with a Content Security Policy, external
 * links open in the browser, and one instance runs at a time.
 *
 * Added for a mail client:
 *   • The mail transports (IMAP, POP3, SMTP, JMAP, EWS) run here, behind the allowlisted IPC
 *     API in mail/sessions.js. The renderer has no Node and no sockets.
 *   • The renderer is sandboxed, cannot navigate away from the app, cannot
 *     open windows, and is refused every permission (camera, notifications
 *     through the browser API, geolocation…) — anything the app needs is a
 *     deliberate IPC call, not a browser prompt a message could trigger.
 */
import { app, BrowserWindow, shell, ipcMain, protocol, net, Menu, session } from 'electron'
import { join, normalize } from 'node:path'
import dns from 'node:dns/promises'
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { CSP_HEADER, buildCsp } from './csp.js'
import { createMailSessions, sanitiseConfig } from './mail/sessions.js'
import { createImapTransport } from './mail/imap.js'
import { createPop3Transport } from './mail/pop3.js'
import { createJmapTransport } from '../app/mail/transports/jmap.js'
import { createHttp } from './mail/http.js'
import { createEwsTransport } from '../app/mail/transports/ews/ews.js'
import { autodiscover } from '../app/mail/transports/ews/autodiscover.js'
import { probeCertificate } from './mail/certificate.js'
import { discoverAccount, testAccount } from './mail/setup.js'

const __dirname = fileURLToPath(new URL('.', import.meta.url))

// The directory where the Nuxt static build lives
const STATIC_DIR = join(__dirname, '..', '.output', 'public')
const DEV_URL = process.env.VITE_DEV_SERVER_URL || null

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
])

// ── Mail sessions ────────────────────────────────────────────────────────
/** Protocol → transport. JMAP and EWS are shared JavaScript, given HTTPS from here. */
const FACTORIES = {
  imap: createImapTransport,
  pop3: createPop3Transport,
  jmap: (config) => createJmapTransport(config, { http: createHttp(config.incoming) }),
  ews: (config) => createEwsTransport(config, { http: createHttp(config.incoming) }),
}

const mail = createMailSessions({
  factories: FACTORIES,
  emit: (ownerId, payload) => {
    const contents = BrowserWindow.getAllWindows()
      .map((w) => w.webContents)
      .find((c) => c.id === ownerId)
    if (contents && !contents.isDestroyed()) contents.send('mail:event', payload)
  },
})

/** Only the app's own pages may use the mail API. */
const trusted = (event) => {
  const url = event.senderFrame?.url ?? ''
  return url.startsWith('app://') || (DEV_URL && url.startsWith(DEV_URL))
}

const handle = (channel, fn) =>
  ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event))
      return { ok: false, error: { code: 'PROTOCOL_ERROR', message: 'Untrusted sender' } }
    return fn(event.sender.id, ...args)
  })

handle('mail:open', (owner, config) => mail.open(owner, config))
handle('mail:call', (owner, id, method, args) => mail.call(owner, id, method, args))
handle('mail:idle', (owner, id, path) => mail.idle(owner, id, path))
handle('mail:unidle', (owner, id, idleId) => mail.unidle(owner, id, idleId))
handle('mail:close', (owner, id) => mail.close(owner, id))
handle('mail:probeCertificate', async (_owner, server) => {
  const host = server?.host
  const port = server?.port
  const starttls = server?.starttls
  if (
    typeof host !== 'string' ||
    !/^[A-Za-z0-9.:[\]-]{1,253}$/.test(host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    (starttls !== undefined && !['imap', 'pop3', 'smtp'].includes(starttls))
  ) {
    return { ok: false, error: { code: 'PROTOCOL_ERROR', message: 'Invalid server' } }
  }
  try {
    return { ok: true, value: await probeCertificate({ host, port, starttls }) }
  } catch (error) {
    return { ok: false, error: { code: error.code ?? 'TLS_ERROR', message: error.message } }
  }
})

// ── Account setup ──
handle('mail:discover', async (_owner, email) => {
  try {
    return { ok: true, value: await discoverAccount(email) }
  } catch (error) {
    return { ok: false, error: { code: error.code ?? 'PROTOCOL_ERROR', message: error.message } }
  }
})
handle('mail:test', async (_owner, rawConfig) => {
  const config = sanitiseConfig(rawConfig)
  const factory =
    config && Object.hasOwn(FACTORIES, config.protocol) ? FACTORIES[config.protocol] : null
  // JMAP and EWS send over the same endpoint; the others need an outgoing server.
  if (!config || !factory || (!config.outgoing && !['jmap', 'ews'].includes(config.protocol))) {
    return {
      ok: false,
      error: { code: 'PROTOCOL_ERROR', message: 'Invalid account configuration' },
    }
  }
  try {
    return { ok: true, value: await testAccount(config, factory) }
  } catch (error) {
    return { ok: false, error: { code: error.code ?? 'PROTOCOL_ERROR', message: error.message } }
  }
})

// Exchange Autodiscover: the EWS address of a mailbox, from the address and
// password. Credentials go only to the user's own domain (autodiscover.js).
handle('mail:autodiscover', async (_owner, request) => {
  const { email, username, password, trustedCertificate } = request ?? {}
  if (
    typeof email !== 'string' ||
    email.length > 320 ||
    !/^[^@\s]+@[A-Za-z0-9.-]+$/.test(email) ||
    typeof username !== 'string' ||
    username.length > 320 ||
    typeof password !== 'string' ||
    password.length > 1024 ||
    (trustedCertificate != null &&
      (typeof trustedCertificate !== 'string' || trustedCertificate.length > 20_000))
  ) {
    return { ok: false, error: { code: 'PROTOCOL_ERROR', message: 'Invalid request' } }
  }
  try {
    const http = createHttp({ trustedCertificate: trustedCertificate || undefined })
    const value = await autodiscover(
      { email, username, password },
      { http, resolveSrv: (name) => dns.resolveSrv(name).catch(() => []) },
    )
    http.close()
    return { ok: true, value }
  } catch (error) {
    return { ok: false, error: { code: error.code ?? 'PROTOCOL_ERROR', message: error.message } }
  }
})

// ── mailto: links from other apps ───────────────────────────────────────
// The system hands Numori Mail a mailto: URL when it is the default mail app
// (macOS: 'open-url'; Windows and Linux: a command-line argument, on first
// launch or to the running instance). Each is passed to the window, or kept
// until the page has asked for it.
const pendingMailto = []
const isMailto = (value) =>
  typeof value === 'string' && /^mailto:/i.test(value) && value.length < 8192

function deliverMailto(url) {
  if (!isMailto(url)) return
  const win = BrowserWindow.getAllWindows()[0]
  if (win && !win.webContents.isLoading() && mailtoReady.has(win.webContents.id)) {
    win.webContents.send('app:mailto', url)
    if (win.isMinimized()) win.restore()
    win.focus()
  } else {
    pendingMailto.push(url)
  }
}
const mailtoReady = new Set()

app.on('open-url', (event, url) => {
  event.preventDefault()
  deliverMailto(url)
})
for (const arg of process.argv.slice(1)) if (isMailto(arg)) pendingMailto.push(arg)

handle('app:takeMailto', (owner) => {
  mailtoReady.add(owner)
  return pendingMailto.splice(0)
})
handle('app:isDefaultMailApp', () => ({
  ok: true,
  value: { isDefault: app.isDefaultProtocolClient('mailto'), canChange: app.isPackaged },
}))
handle('app:setDefaultMailApp', (_owner, on) => {
  // An unpackaged development build would register the bare Electron binary.
  if (!app.isPackaged)
    return { ok: false, error: { code: 'UNSUPPORTED', message: 'Only in the installed app' } }
  const done =
    on === true
      ? app.setAsDefaultProtocolClient('mailto')
      : app.removeAsDefaultProtocolClient('mailto')
  return { ok: done, value: { isDefault: app.isDefaultProtocolClient('mailto') } }
})

// ── Window ───────────────────────────────────────────────────────────────
function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 480,
    minHeight: 600,
    title: 'Numori Mail',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: true,
    },
  })
  win.setMenuBarVisibility(false)

  const ownerId = win.webContents.id
  // A reload or a closed window abandons its sessions; close them.
  win.webContents.on('did-start-navigation', (_e, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) mail.closeOwner(ownerId)
  })
  win.on('closed', () => mail.closeOwner(ownerId))

  // Links open in the default browser; the app itself never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    const own = url.startsWith('app://') || (DEV_URL && url.startsWith(DEV_URL))
    if (!own) {
      event.preventDefault()
      if (/^(https?|mailto):/i.test(url)) shell.openExternal(url)
    }
  })

  // Prevent page reload via Ctrl+R, Cmd+R, F5 (it would drop every session)
  win.webContents.on('before-input-event', (event, input) => {
    const isReload = (input.key === 'r' && (input.control || input.meta)) || input.key === 'F5'
    if (isReload && !DEV_URL) event.preventDefault()
  })

  if (DEV_URL) win.loadURL(DEV_URL)
  else win.loadURL('app://.')
}

// ── Content Security Policy ──────────────────────────────────────────────
let cspPolicy = null
const getCspPolicy = () => {
  if (cspPolicy === null) {
    try {
      cspPolicy = buildCsp(readFileSync(join(STATIC_DIR, 'index.html'), 'utf8'))
    } catch {
      cspPolicy = ''
    }
  }
  return cspPolicy
}

const withCsp = (response) => {
  const policy = getCspPolicy()
  if (!policy || !(response.headers.get('content-type') || '').includes('text/html'))
    return response
  const headers = new Headers(response.headers)
  headers.set(CSP_HEADER, policy)
  return new Response(response.body, { status: response.status, headers })
}

app.whenReady().then(() => {
  // Refuse every browser permission request; the app asks through IPC.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false),
  )
  session.defaultSession.setPermissionCheckHandler(() => false)

  protocol.handle('app', (request) => {
    const url = new URL(request.url)
    let filePath = decodeURIComponent(url.pathname)
    if (process.platform === 'win32' && filePath.startsWith('/')) filePath = filePath.slice(1)
    if (filePath === '/' || filePath === '') filePath = '/index.html'
    const resolvedPath = normalize(join(STATIC_DIR, filePath))
    // Security: ensure the resolved path is within STATIC_DIR
    if (!resolvedPath.startsWith(STATIC_DIR)) return new Response('Forbidden', { status: 403 })
    const indexHtml = () =>
      net.fetch(pathToFileURL(join(STATIC_DIR, 'index.html')).href).then(withCsp)
    return net
      .fetch(pathToFileURL(resolvedPath).href)
      .then((response) => (response.ok ? withCsp(response) : indexHtml()))
      .catch(indexHtml)
  })

  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { role: 'appMenu' },
        { role: 'editMenu' },
        { role: 'windowMenu' },
        { role: 'help', submenu: [] },
      ]),
    )
  }

  createWindow()
})

const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    for (const arg of argv.slice(1)) if (isMailto(arg)) deliverMailto(arg)
    const win = BrowserWindow.getAllWindows()[0]
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})
