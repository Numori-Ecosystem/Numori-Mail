/**
 * Finding an address's mail servers.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * IN ORDER OF TRUST
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   1. The bundled provider list (providers.js). No network at all.
 *   2. Autoconfig published by the domain itself, over HTTPS only
 *      (autoconfig.<domain> and <domain>/.well-known/autoconfig).
 *   3. DNS SRV records (RFC 6186, RFC 8314): _imaps, _imap, _submissions,
 *      _submission.
 *   4. MX records that point at a known provider (a custom domain on Google
 *      Workspace, Fastmail, iCloud…).
 *   5. Guesses (imap.<domain>, mail.<domain>…), kept only if something
 *      answers on the port.
 *
 * Thunderbird's online ISPDB is not asked: it would tell a third party which
 * domain is being set up, and the bundled list covers the providers it would
 * most often answer for.
 *
 * Whatever is found is shown to the user and tested with their password
 * before anything is saved. Nothing found here is trusted blindly: DNS is not
 * authenticated, so the summary always names the servers it will connect to.
 *
 * Everything that touches the network is passed in, so the logic is
 * unit-tested and the same code runs in Electron's main process (and later in
 * the mobile apps).
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { providerForDomain, providerForMx } from './providers.js'

const HOST_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/i

/**
 * Split an address into its parts, or null if it is not one.
 * @param {string} email
 */
export function splitAddress(email) {
  const value = String(email ?? '')
    .trim()
    .toLowerCase()
  const at = value.lastIndexOf('@')
  if (at < 1) return null
  const localPart = value.slice(0, at)
  const domain = value.slice(at + 1)
  if (!HOST_RE.test(domain) || /[\s<>]/.test(localPart)) return null
  return { email: value, localPart, domain }
}

/** Whether a string is a plausible host name (not an IP literal, not a URL). */
export const isHostName = (host) => HOST_RE.test(String(host ?? ''))

/** Fill a username template: autoconfig placeholders or 'address' / 'localPart'. */
export function fillUsername(template, { email, localPart, domain }) {
  if (template === 'localPart') return localPart
  if (!template || template === 'address') return email
  return String(template)
    .replace(/%EMAILADDRESS%/g, email)
    .replace(/%EMAILLOCALPART%/g, localPart)
    .replace(/%EMAILDOMAIN%/g, domain)
}

// ── Autoconfig ───────────────────────────────────────────────────────────

const SOCKET = { SSL: 'tls', TLS: 'tls', STARTTLS: 'starttls', plain: 'none' }

const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`, 'i'))
  return m ? decodeEntities(m[1]) : null
}
const decodeEntities = (s) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')

/**
 * Read a Mozilla autoconfig document (config-v1.1.xml). Only what this app
 * can use is kept: the first IMAP server, the first POP3 server (used only
 * when there is no IMAP) and the first SMTP server.
 *
 * The format is small and regular, so it is read with patterns rather than
 * an XML parser, which the main process does not have.
 *
 * @param {string} xml
 * @returns {{ name: string | null, incoming: object | null, pop3: object | null, outgoing: object | null } | null}
 */
export function parseAutoconfig(xml) {
  if (!/<clientConfig[\s>]/i.test(xml ?? '')) return null
  const servers = (kind, type) =>
    [
      ...xml.matchAll(
        new RegExp(`<${kind}\\b[^>]*type=["']${type}["'][^>]*>([\\s\\S]*?)</${kind}>`, 'gi'),
      ),
    ].map((m) => {
      const block = m[1]
      const auths = [...block.matchAll(/<authentication>\s*([^<]+?)\s*<\/authentication>/gi)].map(
        (a) => a[1],
      )
      return {
        host: tag(block, 'hostname'),
        port: Number(tag(block, 'port')),
        security: SOCKET[tag(block, 'socketType') ?? ''] ?? null,
        username: tag(block, 'username') ?? '%EMAILADDRESS%',
        oauth: auths.includes('OAuth2'),
        password:
          auths.length === 0 || auths.some((a) => /^password-(cleartext|encrypted)$/i.test(a)),
      }
    })
  const usable = (s) =>
    s.host &&
    isHostName(s.host) &&
    Number.isInteger(s.port) &&
    s.port > 0 &&
    s.port < 65536 &&
    s.security
  // Encrypted connections first; plain only if that is all there is.
  const pick = (list) => {
    const ok = list.filter(usable)
    return ok.find((s) => s.security !== 'none') ?? ok[0] ?? null
  }
  return {
    name: tag(xml, 'displayName'),
    incoming: pick(servers('incomingServer', 'imap')),
    pop3: pick(servers('incomingServer', 'pop3')),
    outgoing: pick(servers('outgoingServer', 'smtp')),
  }
}

// ── SRV ──────────────────────────────────────────────────────────────────

/**
 * The best SRV target, following RFC 2782 (lowest priority, then highest
 * weight). A target of "." means the service is deliberately not offered.
 *
 * @param {Array<{ name: string, port: number, priority: number, weight: number }>} records
 */
export function bestSrv(records) {
  const list = (records ?? []).filter(
    (r) => r && r.name && r.name !== '.' && isHostName(r.name.replace(/\.$/, '')),
  )
  if (!list.length) return null
  list.sort((a, b) => a.priority - b.priority || b.weight - a.weight)
  return { host: list[0].name.replace(/\.$/, '').toLowerCase(), port: list[0].port }
}

// ── Guesses ──────────────────────────────────────────────────────────────

/** Candidate servers for a domain nobody has described, most likely first. */
export function guesses(domain) {
  return {
    incoming: [
      { host: `imap.${domain}`, port: 993, security: 'tls' },
      { host: `mail.${domain}`, port: 993, security: 'tls' },
      { host: domain, port: 993, security: 'tls' },
      { host: `imap.${domain}`, port: 143, security: 'starttls' },
      { host: `mail.${domain}`, port: 143, security: 'starttls' },
    ],
    outgoing: [
      { host: `smtp.${domain}`, port: 465, security: 'tls' },
      { host: `smtp.${domain}`, port: 587, security: 'starttls' },
      { host: `mail.${domain}`, port: 465, security: 'tls' },
      { host: `mail.${domain}`, port: 587, security: 'starttls' },
      { host: domain, port: 465, security: 'tls' },
      { host: domain, port: 587, security: 'starttls' },
    ],
  }
}

// ── Putting it together ──────────────────────────────────────────────────

/** The parts of a provider the setup screens need. */
const describe = (p) =>
  p && {
    id: p.id,
    name: p.name,
    auth: p.auth,
    oauth: p.oauth ?? null,
    guide: p.guide ?? null,
    enableImap: !!p.enableImap,
    savesSent: !!p.savesSent,
  }

const server = (template, parts) =>
  template && {
    host: template.host,
    port: template.port,
    security: template.security,
    username: fillUsername(template.username, parts),
  }

/**
 * @typedef {object} DiscoveryResult
 * @property {'provider' | 'autoconfig' | 'srv' | 'mx' | 'guess' | null} source
 * @property {'imap' | 'pop3'} protocol IMAP whenever the domain offers it.
 * @property {object | null} provider Known provider, if any (see providers.js).
 * @property {{ host: string, port: number, security: string, username: string } | null} incoming
 * @property {{ host: string, port: number, security: string, username: string } | null} outgoing
 * @property {boolean} oauthOffered The servers accept OAuth (from autoconfig).
 * @property {string | null} jmap A JMAP session URL the domain advertises.
 * @property {boolean} exchange The domain runs its own Exchange server
 *   (Autodiscover answers), reachable over EWS.
 * @property {'srv' | 'wellKnown' | null} jmapVia How it was found: a DNS SRV
 *   record is a deliberate announcement; an answer at /.well-known/jmap may
 *   be any web server's catch-all.
 */

/**
 * Work out the servers for an address.
 *
 * @param {string} email
 * @param {object} net
 * @param {(url: string) => Promise<string | null>} net.fetchText HTTPS GET, null on any failure.
 * @param {(name: string) => Promise<Array<object>>} net.resolveSrv [] on failure.
 * @param {(domain: string) => Promise<string[]>} net.resolveMx Exchange hosts, [] on failure.
 * @param {(server: { host: string, port: number, security: string }) => Promise<boolean>} net.reachable
 * @param {(url: string) => Promise<boolean>} [net.exists] HTTPS endpoint answers (any status but 404).
 * @returns {Promise<DiscoveryResult>}
 */
export async function discover(email, net) {
  const parts = splitAddress(email)
  if (!parts)
    return {
      source: null,
      protocol: 'imap',
      provider: null,
      incoming: null,
      outgoing: null,
      oauthOffered: false,
      jmap: null,
      jmapVia: null,
      exchange: false,
    }
  const { domain } = parts
  let jmap = null
  let jmapVia = null
  let exchange = false
  const result = (source, provider, incoming, outgoing, extra = {}) => ({
    source,
    protocol: 'imap',
    provider: describe(provider),
    incoming,
    outgoing,
    oauthOffered: false,
    jmap,
    jmapVia,
    exchange,
    ...extra,
  })

  // 1. Known provider: no network.
  const known = providerForDomain(domain)
  if (known)
    return result('provider', known, server(known.incoming, parts), server(known.outgoing, parts))

  // 2–4 in parallel; the answers are then taken in order of trust.
  const autoconfigUrls = [
    `https://autoconfig.${domain}/mail/config-v1.1.xml?emailaddress=${encodeURIComponent(parts.email)}`,
    `https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml`,
  ]
  const [
    autoconfigs,
    imaps,
    imap,
    submissions,
    submission,
    jmapSrv,
    mx,
    pop3s,
    autodiscoverSrv,
    autodiscoverHost,
  ] = await Promise.all([
    Promise.all(autoconfigUrls.map((u) => net.fetchText(u).catch(() => null))),
    net.resolveSrv(`_imaps._tcp.${domain}`).catch(() => []),
    net.resolveSrv(`_imap._tcp.${domain}`).catch(() => []),
    net.resolveSrv(`_submissions._tcp.${domain}`).catch(() => []),
    net.resolveSrv(`_submission._tcp.${domain}`).catch(() => []),
    net.resolveSrv(`_jmap._tcp.${domain}`).catch(() => []),
    net.resolveMx(domain).catch(() => []),
    net.resolveSrv(`_pop3s._tcp.${domain}`).catch(() => []),
    net.resolveSrv(`_autodiscover._tcp.${domain}`).catch(() => []),
    net.exists
      ? net
          .exists(`https://autodiscover.${domain}/autodiscover/autodiscover.xml`)
          .catch(() => false)
      : false,
  ])

  const jmapTarget = bestSrv(jmapSrv)
  if (jmapTarget) {
    jmap = `https://${jmapTarget.host}${jmapTarget.port === 443 ? '' : `:${jmapTarget.port}`}/.well-known/jmap`
    jmapVia = 'srv'
  } else if (
    net.exists &&
    (await net.exists(`https://${domain}/.well-known/jmap`).catch(() => false))
  ) {
    jmap = `https://${domain}/.well-known/jmap`
    jmapVia = 'wellKnown'
  }

  const mxProvider = providerForMx(mx)
  // An Exchange server of the domain's own (Autodiscover answers). Microsoft
  // 365 has Autodiscover too, but no EWS any more: its MX says which it is.
  exchange =
    (bestSrv(autodiscoverSrv) !== null || autodiscoverHost === true) &&
    !['microsoft365', 'outlook'].includes(mxProvider?.id)

  for (const xml of autoconfigs) {
    const config = xml ? parseAutoconfig(xml) : null
    // POP3 only when the domain offers no IMAP at all.
    if (config && !config.incoming && config.pop3 && config.outgoing) {
      return result(
        'autoconfig',
        mxProvider,
        server(config.pop3, parts),
        server(config.outgoing, parts),
        {
          protocol: 'pop3',
          jmap,
        },
      )
    }
    if (config?.incoming && config?.outgoing) {
      return result(
        'autoconfig',
        mxProvider,
        server(config.incoming, parts),
        server(config.outgoing, parts),
        { oauthOffered: config.incoming.oauth, jmap },
      )
    }
  }

  const srvIn = bestSrv(imaps)
  const srvInPlain = bestSrv(imap)
  const srvOut = bestSrv(submissions)
  const srvOutPlain = bestSrv(submission)
  if ((srvIn || srvInPlain) && (srvOut || srvOutPlain)) {
    return result(
      'srv',
      mxProvider,
      srvIn
        ? { ...srvIn, security: 'tls', username: parts.email }
        : { ...srvInPlain, security: 'starttls', username: parts.email },
      srvOut
        ? { ...srvOut, security: 'tls', username: parts.email }
        : { ...srvOutPlain, security: 'starttls', username: parts.email },
      { jmap },
    )
  }

  const srvPop = bestSrv(pop3s)
  if (!srvIn && !srvInPlain && srvPop && (srvOut || srvOutPlain)) {
    return result(
      'srv',
      mxProvider,
      { ...srvPop, security: 'tls', username: parts.email },
      srvOut
        ? { ...srvOut, security: 'tls', username: parts.email }
        : { ...srvOutPlain, security: 'starttls', username: parts.email },
      { protocol: 'pop3', jmap },
    )
  }

  if (mxProvider?.incoming) {
    return result(
      'mx',
      mxProvider,
      server(mxProvider.incoming, parts),
      server(mxProvider.outgoing, parts),
      { jmap },
    )
  }
  if (mxProvider) return result('mx', mxProvider, null, null, { jmap })

  // 5. Guesses: the first that answers, for each direction.
  const { incoming, outgoing } = guesses(domain)
  // All probed at once (each may take seconds to time out); the earliest in
  // the list that answered wins.
  const first = async (list) => {
    const answers = await Promise.all(list.map((c) => net.reachable(c).catch(() => false)))
    const index = answers.indexOf(true)
    return index >= 0 ? { ...list[index], username: parts.email } : null
  }
  const [foundIn, foundOut] = await Promise.all([first(incoming), first(outgoing)])
  if (foundIn || foundOut) return result('guess', null, foundIn, foundOut, { jmap })
  return result(null, null, null, null, { jmap })
}
