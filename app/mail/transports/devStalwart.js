/**
 * Development only: add the local Stalwart server (docker-compose.dev.yml) as
 * a real IMAP account, before the account setup wizard exists.
 *
 * The server's certificate is self-signed, so it is read and pinned — the
 * same path a user with a self-hosted server takes when they choose to trust
 * its certificate. Verification is never turned off.
 */
import { platformMail } from './index.js'

const HOST = '127.0.0.1'

/**
 * @param {import('dexie').Dexie} db
 * @param {object} [options]
 * @param {string} [options.user] `alex` or `sam` (see scripts/stalwart-setup.mjs).
 */
export async function addDevStalwartAccount(db, { user = 'alex' } = {}) {
  const bridge = platformMail()
  if (!bridge?.probeCertificate) throw new Error('Only available in the desktop app')
  const passwords = { alex: 'numori-dev-alex', sam: 'numori-dev-sam' }
  const email = `${user}@example.org`

  const probe = await bridge.probeCertificate({ host: HOST, port: 10993 })
  if (!probe.ok) throw new Error(probe.error?.message ?? 'Could not reach Stalwart')
  const trustedCertificate = probe.value.pem

  const existing = await db.accounts.count()
  await db.accounts.put({
    id: `dev-stalwart-${user}`,
    name: `Stalwart (${user})`,
    email,
    color: 'teal',
    protocol: 'imap',
    incoming: { host: HOST, port: 10993, security: 'tls', username: email, trustedCertificate },
    outgoing: { host: HOST, port: 10465, security: 'tls', username: email, trustedCertificate },
    auth: { method: 'password', password: passwords[user] },
    identities: [
      {
        id: `dev-stalwart-${user}-id`,
        name: user[0].toUpperCase() + user.slice(1),
        email,
        signature: '',
      },
    ],
    sortOrder: existing,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  })
}
