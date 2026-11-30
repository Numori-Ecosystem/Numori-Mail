import { describe, it, expect, vi } from 'vitest'
import {
  bestSrv,
  discover,
  fillUsername,
  guesses,
  parseAutoconfig,
  splitAddress,
} from '../discover.js'
import { PROVIDERS, providerForDomain, providerForMx } from '../providers.js'

/** A network where nothing answers unless the test says so. */
function fakeNet({ docs = {}, srv = {}, mx = {}, open = [], jmap = [] } = {}) {
  return {
    fetchText: vi.fn(async (url) => docs[url] ?? null),
    resolveSrv: vi.fn(async (name) => srv[name] ?? []),
    resolveMx: vi.fn(async (domain) => mx[domain] ?? []),
    reachable: vi.fn(async (s) => open.includes(`${s.host}:${s.port}`)),
    exists: vi.fn(async (url) => jmap.includes(url)),
  }
}

const AUTOCONFIG = `<?xml version="1.0"?>
<clientConfig version="1.1">
  <emailProvider id="example.net">
    <displayName>Example &amp; Co</displayName>
    <incomingServer type="pop3"><hostname>pop.example.net</hostname><port>995</port><socketType>SSL</socketType></incomingServer>
    <incomingServer type="imap">
      <hostname>imap.example.net</hostname><port>143</port><socketType>plain</socketType>
      <username>%EMAILADDRESS%</username><authentication>password-cleartext</authentication>
    </incomingServer>
    <incomingServer type="imap">
      <hostname>imap.example.net</hostname><port>993</port><socketType>SSL</socketType>
      <username>%EMAILLOCALPART%</username><authentication>password-cleartext</authentication><authentication>OAuth2</authentication>
    </incomingServer>
    <outgoingServer type="smtp">
      <hostname>smtp.example.net</hostname><port>587</port><socketType>STARTTLS</socketType>
      <username>%EMAILADDRESS%</username><authentication>password-cleartext</authentication>
    </outgoingServer>
  </emailProvider>
</clientConfig>`

describe('addresses', () => {
  it('splits and validates', () => {
    expect(splitAddress(' Ana@Example.ORG ')).toEqual({
      email: 'ana@example.org',
      localPart: 'ana',
      domain: 'example.org',
    })
    for (const bad of [
      '',
      'ana',
      '@example.org',
      'ana@',
      'ana@localhost',
      'ana@exa mple.org',
      'ana@-x.org',
    ]) {
      expect(splitAddress(bad)).toBeNull()
    }
  })

  it('fills username templates', () => {
    const parts = splitAddress('ana@example.org')
    expect(fillUsername('%EMAILLOCALPART%@%EMAILDOMAIN%', parts)).toBe('ana@example.org')
    expect(fillUsername('localPart', parts)).toBe('ana')
    expect(fillUsername(undefined, parts)).toBe('ana@example.org')
  })
})

describe('providers', () => {
  it('every provider is complete for its kind of access', () => {
    const ids = new Set()
    for (const p of PROVIDERS) {
      expect(ids.has(p.id)).toBe(false)
      ids.add(p.id)
      if (p.auth === 'unsupported') continue
      for (const s of [p.incoming, p.outgoing]) {
        expect(s.host).toBeTruthy()
        expect(Number.isInteger(s.port)).toBe(true)
        expect(['tls', 'starttls']).toContain(s.security)
      }
      if (p.auth === 'appPassword' || p.auth === 'bridge') expect(p.guide).toMatch(/^https:\/\//)
    }
  })

  it('finds providers by domain and by MX', () => {
    expect(providerForDomain('GMAIL.com').id).toBe('gmail')
    expect(providerForDomain('example.org')).toBeNull()
    expect(providerForMx(['aspmx.l.google.com.']).id).toBe('gmail')
    expect(providerForMx(['example-org.mail.protection.outlook.com']).id).toBe('microsoft365')
    expect(providerForMx(['in1-smtp.messagingengine.com']).id).toBe('fastmail')
    expect(providerForMx(['mx.example.org'])).toBeNull()
    // A suffix must match on a label boundary.
    expect(providerForMx(['notgoogle.com'])).toBeNull()
  })
})

describe('parseAutoconfig', () => {
  it('prefers encrypted IMAP and reads usernames and OAuth', () => {
    const config = parseAutoconfig(AUTOCONFIG)
    expect(config.name).toBe('Example & Co')
    expect(config.incoming).toMatchObject({
      host: 'imap.example.net',
      port: 993,
      security: 'tls',
      username: '%EMAILLOCALPART%',
      oauth: true,
    })
    expect(config.outgoing).toMatchObject({
      host: 'smtp.example.net',
      port: 587,
      security: 'starttls',
    })
  })

  it('ignores documents that are not autoconfig, and bad hosts', () => {
    expect(parseAutoconfig('<html>nope</html>')).toBeNull()
    const bad = AUTOCONFIG.replace(/imap\.example\.net/g, 'javascript:alert(1)')
    expect(parseAutoconfig(bad).incoming).toBeNull()
  })
})

describe('SRV', () => {
  it('takes the lowest priority, then the highest weight', () => {
    expect(
      bestSrv([
        { name: 'b.example.org', port: 993, priority: 10, weight: 5 },
        { name: 'a.example.org.', port: 993, priority: 0, weight: 1 },
        { name: 'c.example.org', port: 993, priority: 0, weight: 10 },
      ]),
    ).toEqual({ host: 'c.example.org', port: 993 })
  })

  it('treats "." as "not offered"', () => {
    expect(bestSrv([{ name: '.', port: 0, priority: 0, weight: 0 }])).toBeNull()
  })
})

describe('discover', () => {
  it('a known provider needs no network at all', async () => {
    const net = fakeNet()
    const result = await discover('someone@icloud.com', net)
    expect(result.source).toBe('provider')
    expect(result.provider).toMatchObject({ id: 'icloud', auth: 'appPassword' })
    expect(result.incoming).toEqual({
      host: 'imap.mail.me.com',
      port: 993,
      security: 'tls',
      username: 'someone',
    })
    expect(result.outgoing.username).toBe('someone@icloud.com')
    for (const fn of Object.values(net)) expect(fn).not.toHaveBeenCalled()
  })

  it('uses the domain’s own autoconfig first', async () => {
    const net = fakeNet({
      docs: {
        'https://autoconfig.example.net/mail/config-v1.1.xml?emailaddress=ana%40example.net':
          AUTOCONFIG,
      },
      srv: {
        '_imaps._tcp.example.net': [
          { name: 'other.example.net', port: 993, priority: 0, weight: 0 },
        ],
      },
    })
    const result = await discover('ana@example.net', net)
    expect(result.source).toBe('autoconfig')
    expect(result.incoming).toEqual({
      host: 'imap.example.net',
      port: 993,
      security: 'tls',
      username: 'ana',
    })
    expect(result.oauthOffered).toBe(true)
  })

  it('only fetches autoconfig over HTTPS', async () => {
    const net = fakeNet()
    await discover('ana@example.net', net)
    for (const [url] of net.fetchText.mock.calls) expect(url.startsWith('https://')).toBe(true)
  })

  it('falls back to SRV records', async () => {
    const net = fakeNet({
      srv: {
        '_imaps._tcp.example.org': [
          { name: 'mail.example.org', port: 993, priority: 0, weight: 0 },
        ],
        '_submission._tcp.example.org': [
          { name: 'mail.example.org', port: 587, priority: 0, weight: 0 },
        ],
        '_jmap._tcp.example.org': [{ name: 'jmap.example.org', port: 443, priority: 0, weight: 0 }],
      },
    })
    const result = await discover('ana@example.org', net)
    expect(result.source).toBe('srv')
    expect(result.incoming).toEqual({
      host: 'mail.example.org',
      port: 993,
      security: 'tls',
      username: 'ana@example.org',
    })
    expect(result.outgoing).toEqual({
      host: 'mail.example.org',
      port: 587,
      security: 'starttls',
      username: 'ana@example.org',
    })
    expect(result.jmap).toBe('https://jmap.example.org/.well-known/jmap')
    expect(result.jmapVia).toBe('srv')
  })

  it('notices an Exchange server of the domain, but not Microsoft 365', async () => {
    const own = await discover(
      'ana@example.org',
      fakeNet({ jmap: ['https://autodiscover.example.org/autodiscover/autodiscover.xml'] }),
    )
    expect(own.exchange).toBe(true)
    const bySrv = await discover(
      'ana@example.org',
      fakeNet({
        srv: {
          '_autodiscover._tcp.example.org': [
            { name: 'mail.example.org', port: 443, priority: 0, weight: 0 },
          ],
        },
      }),
    )
    expect(bySrv.exchange).toBe(true)
    const m365 = await discover(
      'ana@example.org',
      fakeNet({
        jmap: ['https://autodiscover.example.org/autodiscover/autodiscover.xml'],
        mx: { 'example.org': ['example-org.mail.protection.outlook.com'] },
      }),
    )
    expect(m365.exchange).toBe(false)
  })

  it('notes a JMAP endpoint that merely answers at /.well-known/jmap', async () => {
    const net = fakeNet({ jmap: ['https://example.org/.well-known/jmap'] })
    const result = await discover('ana@example.org', net)
    expect(result.jmap).toBe('https://example.org/.well-known/jmap')
    expect(result.jmapVia).toBe('wellKnown')
  })

  it('recognises a custom domain hosted by a known provider', async () => {
    const net = fakeNet({ mx: { 'example.com': ['aspmx.l.google.com'] } })
    const result = await discover('ana@example.com', net)
    expect(result.source).toBe('mx')
    expect(result.provider.id).toBe('gmail')
    expect(result.incoming.host).toBe('imap.gmail.com')
    expect(result.incoming.username).toBe('ana@example.com')
  })

  it('guesses, keeping the first in order that answers', async () => {
    const net = fakeNet({
      open: ['mail.example.org:993', 'imap.example.org:143', 'smtp.example.org:587'],
    })
    const result = await discover('ana@example.org', net)
    expect(result.source).toBe('guess')
    expect(result.incoming).toMatchObject({ host: 'mail.example.org', port: 993, security: 'tls' })
    expect(result.outgoing).toMatchObject({
      host: 'smtp.example.org',
      port: 587,
      security: 'starttls',
    })
  })

  it('uses POP3 only when the domain offers no IMAP (autoconfig)', async () => {
    const popOnly = AUTOCONFIG.replace(
      /<incomingServer type="imap">[\s\S]*?<\/incomingServer>/g,
      '',
    )
    const net = fakeNet({
      docs: {
        'https://autoconfig.example.net/mail/config-v1.1.xml?emailaddress=ana%40example.net':
          popOnly,
      },
    })
    const result = await discover('ana@example.net', net)
    expect(result).toMatchObject({
      source: 'autoconfig',
      protocol: 'pop3',
      incoming: { host: 'pop.example.net', port: 995, security: 'tls' },
    })
    // With IMAP in the same document, IMAP wins.
    const both = await discover(
      'ana@example.net',
      fakeNet({
        docs: {
          'https://autoconfig.example.net/mail/config-v1.1.xml?emailaddress=ana%40example.net':
            AUTOCONFIG,
        },
      }),
    )
    expect(both.protocol).toBe('imap')
  })

  it('uses POP3 from SRV when there is no IMAP record', async () => {
    const net = fakeNet({
      srv: {
        '_pop3s._tcp.example.org': [{ name: 'pop.example.org', port: 995, priority: 0, weight: 0 }],
        '_submissions._tcp.example.org': [
          { name: 'smtp.example.org', port: 465, priority: 0, weight: 0 },
        ],
      },
    })
    const result = await discover('ana@example.org', net)
    expect(result).toMatchObject({
      source: 'srv',
      protocol: 'pop3',
      incoming: { host: 'pop.example.org', port: 995 },
    })
  })

  it('reports nothing when nothing answers', async () => {
    const result = await discover('ana@example.org', fakeNet())
    expect(result).toMatchObject({ source: null, incoming: null, outgoing: null })
  })

  it('rejects something that is not an address', async () => {
    const net = fakeNet()
    expect((await discover('not an address', net)).source).toBeNull()
    expect(net.fetchText).not.toHaveBeenCalled()
  })

  it('guesses stay under the domain', () => {
    const { incoming, outgoing } = guesses('example.org')
    for (const s of [...incoming, ...outgoing]) expect(s.host.endsWith('example.org')).toBe(true)
  })
})
