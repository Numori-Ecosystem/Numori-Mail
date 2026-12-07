/**
 * OpenPGP.js, loaded the first time it is needed.
 *
 * The library is large (about 400 KB minified), and most messages are
 * neither signed nor encrypted, so it lives in its own chunk and is only
 * fetched when a key is made or read, or a protected message is opened or
 * sent. Checks that decide whether it is needed at all (pgp/mime.js
 * `pgpKind`) work on the raw message without it.
 */
let loading = null

/** @returns {Promise<typeof import('openpgp')>} */
export function loadOpenpgp() {
  loading ??= import('openpgp').catch((error) => {
    loading = null
    throw error
  })
  return loading
}
