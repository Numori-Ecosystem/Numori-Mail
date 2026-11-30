/**
 * Account setup in the main process, against the development Stalwart
 * (skipped when it is not running): the connection test reports each server
 * on its own, a wrong password is AUTH_FAILED, an untrusted certificate is
 * TLS_ERROR, and the certificate can be read over implicit TLS and STARTTLS.
 */
import net from 'node:net'
import { describe, it, expect } from 'vitest'
import { STALWART } from '../../../scripts/stalwart-setup.mjs'
import { createImapTransport } from '../imap.js'
import { probeCertificate } from '../certificate.js'
import { testAccount } from '../setup.js'
import { sanitiseConfig } from '../sessions.js'

const up = await new Promise((resolve) => {
  const socket = net.connect(STALWART.ports.imap, STALWART.host)
  socket.setTimeout(1000)
  socket.on('connect', () => resolve(socket.end() && true))
  socket.on('error', () => resolve(false))
  socket.on('timeout', () => resolve(socket.destroy() && false))
})

const testUser = STALWART.testUsers[0]
const user = { email: `${testUser.name}@${STALWART.domain}`, password: testUser.pass }

describe.skipIf(!up)(
  'account setup against Stalwart',
  () => {
    let pem = null

    it('reads the certificate over implicit TLS and over STARTTLS (IMAP and SMTP)', async () => {
      const direct = await probeCertificate({ host: STALWART.host, port: STALWART.ports.imap })
      expect(direct.trusted).toBe(false)
      expect(direct.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/)
      pem = direct.pem
      const imap = await probeCertificate({
        host: STALWART.host,
        port: STALWART.ports.imapStarttls,
        starttls: 'imap',
      })
      const smtp = await probeCertificate({
        host: STALWART.host,
        port: STALWART.ports.submission,
        starttls: 'smtp',
      })
      expect(imap.fingerprint).toBe(direct.fingerprint)
      expect(smtp.fingerprint).toBe(direct.fingerprint)
    })

    const config = (overrides = {}) =>
      sanitiseConfig({
        protocol: 'imap',
        incoming: {
          host: STALWART.host,
          port: STALWART.ports.imap,
          security: 'tls',
          username: user.email,
          trustedCertificate: pem,
        },
        outgoing: {
          host: STALWART.host,
          port: STALWART.ports.smtp,
          security: 'tls',
          username: user.email,
          trustedCertificate: pem,
        },
        auth: { method: 'password', password: user.password },
        ...overrides,
      })

    it('signs in to both servers', async () => {
      const result = await testAccount(config(), createImapTransport)
      expect(result).toEqual({ incoming: { ok: true }, outgoing: { ok: true } })
    })

    it('signs in over STARTTLS too', async () => {
      const result = await testAccount(
        config({
          incoming: {
            host: STALWART.host,
            port: STALWART.ports.imapStarttls,
            security: 'starttls',
            username: user.email,
            trustedCertificate: pem,
          },
          outgoing: {
            host: STALWART.host,
            port: STALWART.ports.submission,
            security: 'starttls',
            username: user.email,
            trustedCertificate: pem,
          },
        }),
        createImapTransport,
      )
      expect(result).toEqual({ incoming: { ok: true }, outgoing: { ok: true } })
    })

    it('a wrong password is AUTH_FAILED on both', async () => {
      const result = await testAccount(
        config({ auth: { method: 'password', password: 'wrong' } }),
        createImapTransport,
      )
      expect(result.incoming.error.code).toBe('AUTH_FAILED')
      expect(result.outgoing.error.code).toBe('AUTH_FAILED')
    })

    it('an untrusted certificate is TLS_ERROR, never accepted silently', async () => {
      const plain = config()
      delete plain.incoming.trustedCertificate
      delete plain.outgoing.trustedCertificate
      const result = await testAccount(plain, createImapTransport)
      expect(result.incoming.error.code).toBe('TLS_ERROR')
      expect(result.outgoing.error.code).toBe('TLS_ERROR')
    })

    it('a closed port is CONNECT_FAILED', async () => {
      const result = await testAccount(
        config({
          incoming: { host: STALWART.host, port: 1, security: 'tls', username: user.email },
        }),
        createImapTransport,
      )
      expect(result.incoming.error.code).toBe('CONNECT_FAILED')
      expect(result.outgoing.ok).toBe(true)
    })
  },
  60_000,
)
