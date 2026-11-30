/**
 * TLS options shared by the IMAP, SMTP and POP3 clients.
 *
 * Certificates are always verified. The only exception the app makes is the
 * one a self-hosted server needs: the user may trust ONE specific certificate
 * for an account (shown with its fingerprint when the connection first fails
 * with TLS_ERROR). That certificate is then the only trust anchor for that
 * account — a different certificate, even one a public authority signed, is
 * refused — and the host name check is relaxed only for it, since home
 * servers are often reached by IP address or a LAN name.
 *
 * There is deliberately no "ignore certificate errors" switch.
 */
import { checkServerIdentity } from 'node:tls'

/**
 * @param {object} server
 * @param {string} server.host
 * @param {string} [server.trustedCertificate] PEM of a certificate the user
 *   chose to trust for this server.
 * @returns {import('node:tls').ConnectionOptions}
 */
export function tlsOptions({ host, trustedCertificate }) {
  const base = { minVersion: 'TLSv1.2', servername: isIp(host) ? undefined : host }
  if (!trustedCertificate) return base
  return {
    ...base,
    ca: [trustedCertificate],
    checkServerIdentity: (hostname, cert) => {
      // The pinned certificate itself is acceptable under any name the user
      // typed; anything else gets the normal check.
      if (cert?.raw && pemBody(trustedCertificate) === cert.raw.toString('base64')) return undefined
      return checkServerIdentity(hostname, cert)
    },
  }
}

const isIp = (host) => /^[\d.]+$/.test(host) || host.includes(':')
const pemBody = (pem) => pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
