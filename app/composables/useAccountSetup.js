/**
 * Adding an account, step by step: the address, the password (with the
 * provider's instructions when it needs an app password), a sign-in test,
 * trusting a self-signed certificate when the server has one, manual
 * settings when nothing was found, and a name and colour at the end.
 *
 * Discovery and the sign-in test run in the platform layer
 * (electron/mail/setup.js on the desktop) because the app page can neither
 * look up DNS nor reach other servers. Nothing is saved until both servers
 * have accepted the password.
 */
import db from '~/db.js'
import { splitAddress } from '~/mail/setup/discover.js'
import { platformMail } from '~/mail/transports/index.js'
import { ACCOUNT_COLORS, nextAccountColor } from '~/utils/accountColors.js'

/** Default ports for each security choice. */
export const DEFAULT_PORTS = {
  incoming: { tls: 993, starttls: 143 },
  pop3: { tls: 995, starttls: 110 },
  outgoing: { tls: 465, starttls: 587 },
}

/** Default ports for one side of the account, given the incoming protocol. */
const portsFor = (kind, protocol) =>
  kind === 'incoming' && protocol === 'pop3' ? DEFAULT_PORTS.pop3 : DEFAULT_PORTS[kind]

/** What a certificate problem from the platform means, for the explanation. */
export function certificateProblem(code) {
  const c = String(code ?? '')
  if (/SELF_SIGNED/i.test(c)) return 'selfSigned'
  if (/EXPIRED/i.test(c)) return 'expired'
  if (/NOT_YET_VALID/i.test(c)) return 'notYetValid'
  if (/ALTNAME|HOSTNAME|IP: /i.test(c)) return 'wrongName'
  if (/UNABLE_TO_(GET|VERIFY)/i.test(c)) return 'unknownIssuer'
  return 'other'
}

const blankServer = (kind) => ({
  host: '',
  port: DEFAULT_PORTS[kind].tls,
  security: 'tls',
  username: '',
  trustedCertificate: null,
  // JMAP and EWS: one HTTPS address replaces both servers.
  ...(kind === 'incoming' ? { sessionUrl: '', ewsUrl: '' } : {}),
})

/** Protocols with a single HTTPS endpoint, and the field holding its URL. */
export const HTTP_PROTOCOLS = { jmap: 'sessionUrl', ews: 'ewsUrl' }

/** The host and port of an https:// URL (JMAP, EWS), or null. */
export function jmapEndpoint(url) {
  try {
    const parsed = new URL(String(url ?? '').trim())
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null
    return { host: parsed.hostname.replace(/^\[|\]$/g, ''), port: Number(parsed.port || 443) }
  } catch {
    return null
  }
}

/**
 * JMAP is chosen over IMAP when the domain announces it in DNS, or offers
 * nothing else. A mere answer at /.well-known/jmap is offered as a choice.
 */
const preferJmap = (found) => !!found?.jmap && (found.jmapVia === 'srv' || !found.incoming)

/** Exchange (EWS) when the domain has its own Exchange server and no IMAP was found. */
const preferEws = (found) => !!found?.exchange && !found.incoming && !found.jmap

/** Microsoft's own hosts, where EWS is switched off. */
export const isExchangeOnline = (url) =>
  /(^|\.)(office365\.com|outlook\.com|office\.com)$/i.test(jmapEndpoint(url)?.host ?? '')
/**
 * Whether a provider's own sign-in can be used: 'ready', 'unavailable' (not
 * in this build), or for Google 'paid' / 'paidSignedOut': Google sign-in is
 * part of the paid plan, because Google charges Numori a yearly security
 * assessment for it. The plan's entitlements come from the Numori server.
 *
 * @param {{ provider: string | null, available: string[], entitlements: Record<string, boolean>, signedIn: boolean }} state
 * @returns {null | 'ready' | 'unavailable' | 'paid' | 'paidSignedOut'}
 */
export function oauthStatusFor({ provider, available, entitlements, signedIn }) {
  if (!provider) return null
  if (!available.includes(provider)) return 'unavailable'
  if (provider === 'google' && !entitlements?.googleOAuth)
    return signedIn ? 'paid' : 'paidSignedOut'
  return 'ready'
}

export const useAccountSetup = () => {
  const bridge = platformMail()
  const available = !!bridge?.discover
  /** The protocols this platform can use (the phones have fewer, for now). */
  const protocols = bridge?.protocols ?? ['imap', 'pop3', 'jmap', 'ews']
  const { entitlements, isSignedIn } = useAuth()
  /** Providers this build can sign in with (ids), from the platform. */
  const oauthProviders = ref([])
  bridge
    ?.oauthProviders?.()
    .then((r) => (oauthProviders.value = r?.ok ? r.value.map((p) => p.id) : []))
    .catch(() => {})

  const state = reactive({
    step: 'email',
    name: '',
    email: '',
    password: '',
    /** 'imap', 'pop3', 'jmap' or 'ews'. */
    protocol: 'imap',
    discovery: null,
    provider: null,
    incoming: blankServer('incoming'),
    outgoing: blankServer('outgoing'),
    /** Credentials from signing in with the provider, instead of a password. */
    oauth: null,
    /** The address the provider signed in, when it was not the one given. */
    oauthEmail: '',
    /** Per-server results of the last test: { ok, error }. */
    test: { incoming: null, outgoing: null },
    /** Certificates waiting for the user's decision. */
    certificates: [],
    /** The step the certificate question interrupted. */
    returnTo: 'password',
    accountName: '',
    color: ACCOUNT_COLORS[0],
    error: '',
    busy: false,
  })

  function reset() {
    Object.assign(state, {
      step: 'email',
      name: '',
      email: '',
      password: '',
      protocol: 'imap',
      discovery: null,
      provider: null,
      incoming: blankServer('incoming'),
      outgoing: blankServer('outgoing'),
      oauth: null,
      oauthEmail: '',
      test: { incoming: null, outgoing: null },
      certificates: [],
      returnTo: 'password',
      accountName: '',
      color: ACCOUNT_COLORS[0],
      error: '',
      busy: false,
    })
  }

  const parts = computed(() => splitAddress(state.email))
  /** Further EWS addresses Autodiscover gave, tried when the first is unreachable. */
  let ewsAlternates = []

  /** Step 1 → 2: look the address up. */
  async function lookUp() {
    state.error = ''
    if (!parts.value) {
      state.error = 'invalidEmail'
      return
    }
    const existing = await db.accounts
      .filter((a) => a.email?.toLowerCase() === parts.value.email)
      .first()
    if (existing) {
      state.error = 'alreadyAdded'
      return
    }
    state.step = 'discovering'
    const response = await bridge
      .discover(parts.value.email)
      .catch((error) => ({ ok: false, error }))
    let found = response.ok ? response.value : null
    // What this platform cannot use is not offered.
    if (found && !protocols.includes('jmap')) found = { ...found, jmap: null, jmapVia: null }
    if (found && !protocols.includes('ews')) found = { ...found, exchange: null }
    state.discovery = found
    state.provider = found?.provider ?? null
    state.oauth = null
    state.protocol = found?.protocol ?? 'imap'
    const fill = (kind, server) => {
      state[kind] = server
        ? { ...blankServer(kind), ...server, trustedCertificate: null }
        : { ...blankServer(kind), host: '', username: parts.value.email }
    }
    fill('incoming', found?.incoming)
    fill('outgoing', found?.outgoing)
    state.incoming.sessionUrl = found?.jmap ?? ''
    if (!state.incoming.username) state.incoming.username = parts.value.email
    if (preferJmap(found)) state.protocol = 'jmap'
    else if (preferEws(found)) state.protocol = 'ews'
    state.accountName = state.provider?.name ?? parts.value.domain
    state.step =
      isHttp.value || (found?.incoming && found?.outgoing) || state.provider ? 'password' : 'manual'
  }

  /** The provider's own sign-in, if it has one: 'google', 'microsoft', … */
  const oauthId = computed(() => state.provider?.oauth ?? null)

  /** Whether that sign-in can be used here (oauthStatusFor). */
  const oauthStatus = computed(() =>
    oauthStatusFor({
      provider: oauthId.value,
      available: oauthProviders.value,
      entitlements: entitlements.value,
      signedIn: isSignedIn.value,
    }),
  )

  /** Sign in on the provider's page, in the browser; then test as with a password. */
  async function signInWithProvider() {
    state.error = ''
    if (oauthStatus.value !== 'ready') return
    const from = state.step
    state.step = 'oauth'
    const response = await bridge
      .oauthSignIn({ provider: oauthId.value, email: parts.value.email })
      .catch((error) => ({ ok: false, error }))
    // Cancelled from here while the browser was open: drop the late answer.
    if (state.step !== 'oauth') return
    if (!response.ok) {
      state.error =
        response.error?.code === 'CANCELLED'
          ? 'oauthCancelled'
          : (response.error?.code ?? 'generic')
      state.step = from
      return
    }
    const { auth, email } = response.value
    if (email && email !== parts.value.email) {
      state.error = 'oauthOtherAccount'
      state.oauthEmail = email
      state.step = from
      return
    }
    state.oauth = auth
    state.password = ''
    state.step = from
    await signIn()
  }

  /** The provider can be used with a password (normal, app password or bridge). */
  const canUsePassword = computed(
    () => !state.provider || !['oauth', 'unsupported'].includes(state.provider.auth),
  )

  const isJmap = computed(() => state.protocol === 'jmap')
  const isEws = computed(() => state.protocol === 'ews')
  /** One HTTPS endpoint for reading and sending (JMAP, EWS). */
  const isHttp = computed(() => Object.hasOwn(HTTP_PROTOCOLS, state.protocol))
  const endpointUrl = () => state.incoming[HTTP_PROTOCOLS[state.protocol]] ?? ''

  /** Every setting needed to sign in is there. An empty EWS address is looked up. */
  const complete = computed(() => {
    if (isEws.value) return !endpointUrl().trim() || !!jmapEndpoint(endpointUrl())
    if (isJmap.value) return !!jmapEndpoint(state.incoming.sessionUrl)
    return !!state.incoming.host && !!state.outgoing.host
  })

  /** The account's servers as saved (and as sent to the sign-in test). */
  function servers() {
    const clean = (s) => ({
      host: s.host.trim(),
      port: Number(s.port),
      security: s.security,
      username: s.username.trim(),
      ...(s.trustedCertificate ? { trustedCertificate: s.trustedCertificate } : {}),
    })
    if (isHttp.value) {
      const field = HTTP_PROTOCOLS[state.protocol]
      const url = endpointUrl().trim()
      return {
        incoming: {
          [field]: url,
          ...jmapEndpoint(url),
          security: 'tls',
          username: state.incoming.username.trim(),
          ...(state.incoming.trustedCertificate
            ? { trustedCertificate: state.incoming.trustedCertificate }
            : {}),
        },
        outgoing: null,
      }
    }
    return { incoming: clean(state.incoming), outgoing: clean(state.outgoing) }
  }

  const credentials = () =>
    state.oauth ? { ...toRaw(state.oauth) } : { method: 'password', password: state.password }

  const config = () => ({
    protocol: state.protocol,
    ...servers(),
    auth: credentials(),
  })

  /** Sign in to both servers. */
  async function signIn() {
    state.error = ''
    if (!state.password && !state.oauth) {
      state.error = 'noPassword'
      return
    }
    if (!complete.value) {
      state.step = 'manual'
      state.error = 'incomplete'
      return
    }
    const from = state.step
    state.step = 'testing'
    state.test = { incoming: null, outgoing: null }
    // Exchange without an address: ask Autodiscover, with the password.
    if (isEws.value && !endpointUrl().trim()) {
      const found = await bridge
        .autodiscover({
          email: parts.value.email,
          username: state.incoming.username.trim() || parts.value.email,
          password: state.password,
          trustedCertificate: state.incoming.trustedCertificate || undefined,
        })
        .catch((error) => ({ ok: false, error }))
      if (!found?.ok) {
        const code = found?.error?.code
        if (code === 'AUTH_FAILED')
          state.test = { incoming: { ok: false, error: found.error }, outgoing: null }
        else state.error = 'ewsNotFound'
        state.step = 'manual'
        return
      }
      state.incoming.ewsUrl = found.value.ewsUrls[0]
      ewsAlternates = found.value.ewsUrls.slice(1)
    }
    let response = await bridge.test(config()).catch((error) => ({ ok: false, error }))
    // Autodiscover may list an internal address first; try the others.
    while (
      isEws.value &&
      ewsAlternates.length &&
      ['CONNECT_FAILED', 'TIMEOUT'].includes(response.value?.incoming?.error?.code)
    ) {
      state.incoming.ewsUrl = ewsAlternates.shift()
      response = await bridge.test(config()).catch((error) => ({ ok: false, error }))
    }
    if (!response.ok) {
      state.error = response.error?.code ?? 'generic'
      state.step = from === 'testing' ? 'password' : from
      return
    }
    state.test = response.value
    // The provider rotated the refresh token during the test.
    if (response.value.credentials && state.oauth) state.oauth = response.value.credentials
    const { incoming, outgoing } = response.value
    if (incoming.ok && outgoing.ok) {
      state.step = 'done'
      return
    }
    // JMAP and EWS have one server: its certificate problem is the incoming one.
    const tlsFailures = (isHttp.value ? ['incoming'] : ['incoming', 'outgoing']).filter(
      (k) => state.test[k].error?.code === 'TLS_ERROR' && !state[k].trustedCertificate,
    )
    if (tlsFailures.length) {
      await collectCertificates(tlsFailures)
      if (state.certificates.length) {
        state.returnTo = from
        state.step = 'certificate'
        return
      }
    }
    // A wrong password goes back to the password; anything else to the settings.
    // (JMAP and EWS check sending only once signed in, so then only sign-in counts.)
    const checked = isHttp.value && !incoming.ok ? [incoming] : [incoming, outgoing]
    const auth = checked.every((r) => r.ok || r.error?.code === 'AUTH_FAILED')
    // Exchange usernames are often DOMAIN\user rather than the address, so a
    // refused sign-in there goes where the username can be changed.
    state.step = auth && from !== 'manual' && !isEws.value ? 'password' : 'manual'
  }

  /** Read the certificates of the servers that failed on TLS. */
  async function collectCertificates(kinds) {
    const seen = new Map()
    for (const kind of kinds) {
      const s =
        kind === 'incoming' && isHttp.value
          ? { ...jmapEndpoint(endpointUrl()), security: 'tls' }
          : state[kind]
      const response = await bridge
        .probeCertificate({
          host: s.host,
          port: s.port,
          ...(s.security === 'starttls'
            ? { starttls: kind === 'incoming' ? state.protocol : 'smtp' }
            : {}),
        })
        .catch(() => null)
      if (!response?.ok) continue
      const cert = response.value
      const known = seen.get(cert.fingerprint)
      if (known) known.kinds.push(kind)
      else
        seen.set(cert.fingerprint, {
          ...cert,
          kinds: [kind],
          hosts: [s.host],
          problemKind: certificateProblem(cert.problem),
        })
      if (known && !known.hosts.includes(s.host)) known.hosts.push(s.host)
    }
    state.certificates = [...seen.values()]
  }

  /** The user trusts the certificates shown: pin them and sign in again. */
  async function trustCertificates() {
    for (const cert of state.certificates) {
      for (const kind of cert.kinds) state[kind].trustedCertificate = cert.pem
    }
    state.certificates = []
    state.step = state.returnTo
    await signIn()
  }

  function setSecurity(kind, security) {
    const s = state[kind]
    const ports = portsFor(kind, state.protocol)
    if (s.port === ports[s.security]) s.port = ports[security]
    s.security = security
    // A pinned certificate belongs to one endpoint.
    s.trustedCertificate = null
  }

  /** Save the account. */
  async function save() {
    const p = parts.value
    const accounts = await db.accounts.toArray()
    const now = Date.now()
    const id = crypto.randomUUID()
    const account = {
      id,
      name: state.accountName.trim() || p.domain,
      email: p.email,
      color: state.color,
      protocol: state.protocol,
      providerId: state.provider?.id ?? null,
      ...servers(),
      auth: credentials(),
      identities: [
        { id: crypto.randomUUID(), name: state.name.trim(), email: p.email, signature: '' },
      ],
      // JMAP and EWS servers file the sent copy as part of sending.
      saveSentCopy: !state.provider?.savesSent && !isHttp.value,
      sortOrder: accounts.length,
      createdAt: now,
      updatedAt: now,
    }
    await db.accounts.put(account)
    return account
  }

  /** Called when the done step appears: suggest an unused colour. */
  async function suggestColor() {
    const used = (await db.accounts.toArray()).map((a) => a.color)
    state.color = nextAccountColor(used)
  }

  return {
    available,
    protocols,
    state,
    parts,
    canUsePassword,
    oauthId,
    oauthStatus,
    signInWithProvider,
    /** Stop waiting for the browser (the sign-in there simply lapses). */
    cancelProviderSignIn: () => {
      if (state.step === 'oauth') state.step = 'password'
    },
    isJmap,
    isEws,
    isHttp,
    complete,
    reset,
    lookUp,
    signIn,
    trustCertificates,
    setSecurity,
    /** Switch the incoming protocol, moving a default port with it. */
    setProtocol(protocol) {
      const s = state.incoming
      const http = (p) => Object.hasOwn(HTTP_PROTOCOLS, p)
      if (!http(protocol) && !http(state.protocol)) {
        const from = portsFor('incoming', state.protocol)[s.security]
        if (s.port === from) s.port = portsFor('incoming', protocol)[s.security]
      }
      if (protocol === 'jmap' && !s.sessionUrl) s.sessionUrl = state.discovery?.jmap ?? ''
      if (!s.username) s.username = parts.value?.email ?? ''
      state.protocol = protocol
      s.trustedCertificate = null
      state.test = { incoming: null, outgoing: null }
    },
    suggestColor,
    save,
    editSettings: () => {
      state.error = ''
      state.step = 'manual'
    },
    back: () => {
      state.error = ''
      if (state.step === 'certificate') {
        state.certificates = []
        state.step = state.returnTo
        return
      }
      const found = state.discovery?.incoming || state.discovery?.jmap || state.discovery?.exchange
      state.step = state.step === 'manual' && found ? 'password' : 'email'
    },
  }
}
