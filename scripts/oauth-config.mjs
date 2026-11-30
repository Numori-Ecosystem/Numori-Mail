/**
 * Write electron/oauth-clients.json from the environment, before packaging
 * the desktop app (see electron/mail/oauth/providers.js).
 *
 * These are the app's OAuth client IDs, registered by Numori with Google and
 * Microsoft. They are public by design (a desktop app cannot keep a secret);
 * the file is still left out of git so forks register their own.
 *
 *   NUMORI_GOOGLE_CLIENT_ID=… NUMORI_GOOGLE_CLIENT_SECRET=… \
 *   NUMORI_MICROSOFT_CLIENT_ID=… node scripts/oauth-config.mjs
 *
 * A provider left unset is simply not offered by the build.
 */
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const KEYS = [
  'NUMORI_GOOGLE_CLIENT_ID',
  'NUMORI_GOOGLE_CLIENT_SECRET',
  'NUMORI_MICROSOFT_CLIENT_ID',
]
const out = Object.fromEntries(KEYS.filter((k) => process.env[k]).map((k) => [k, process.env[k]]))
const path = fileURLToPath(new URL('../electron/oauth-clients.json', import.meta.url))
writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`)
const providers = [
  out.NUMORI_GOOGLE_CLIENT_ID && 'Google',
  out.NUMORI_MICROSOFT_CLIENT_ID && 'Microsoft',
].filter(Boolean)
console.warn(`OAuth sign-in in this build: ${providers.length ? providers.join(', ') : 'none'}`)
