/**
 * OpenPGP for the interface: the device's keyring, its settings, and asking
 * for a passphrase when a key is needed.
 *
 * One keyring for the app (app/mail/pgp/keyring.js). Unlocked keys stay in
 * its memory for the session; Settings → Encryption can lock them again.
 *
 * Anything that needs a secret key calls `unlock(row)`, which resolves at
 * once when the key is already unlocked, and otherwise opens the passphrase
 * dialog (MailKeyUnlock, mounted once on the page) and resolves when it is
 * answered: true when unlocked, false when the user cancelled.
 */
import db from '~/db.js'
import { createKeyring } from '~/mail/pgp/keyring.js'
import { lookupKey } from '~/mail/pgp/lookup.js'
import { platformMail } from '~/mail/transports/index.js'

let keyring = null
/** Bumped whenever keys change or are (un)locked, so computed state follows. */
const revision = ref(0)
/** The open passphrase request: `{ row, resolve }`. */
const request = shallowRef(null)
const queue = []

function getKeyring() {
  if (!keyring) {
    keyring = createKeyring(db)
    keyring.onChange(() => revision.value++)
  }
  return keyring
}

function next() {
  if (request.value || !queue.length) return
  request.value = queue.shift()
}

export const usePgp = () => {
  const ring = getKeyring()
  /** Settings → Encryption. */
  const signByDefault = usePreference('pgp.signByDefault', false)
  const encryptWhenPossible = usePreference('pgp.encryptWhenPossible', true)
  const autocrypt = usePreference('pgp.autocrypt', true)
  const keyserver = usePreference('pgp.keyserver', false)

  /**
   * Make sure a secret key is unlocked, asking for its passphrase if needed.
   * @param {object} row
   * @returns {Promise<boolean>}
   */
  function unlock(row) {
    if (!row) return Promise.resolve(false)
    if (ring.isUnlocked(row.fingerprint)) return Promise.resolve(true)
    return new Promise((resolve) => {
      queue.push({ row, resolve })
      next()
    })
  }

  /** The dialog's answer: try the passphrase (throws when wrong), or cancel. */
  async function answer(passphrase) {
    const current = request.value
    if (!current) return
    await ring.unlock(current.row.id, passphrase)
    request.value = null
    current.resolve(true)
    // Others waiting for the same key are done too.
    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i].row.fingerprint === current.row.fingerprint) queue.splice(i, 1)[0].resolve(true)
    }
    next()
  }

  function cancel() {
    const current = request.value
    request.value = null
    current?.resolve(false)
    next()
  }

  /** Look a recipient's key up online (WKD, and keys.openpgp.org when allowed). */
  const lookup = (email) =>
    lookupKey(email, { bridge: platformMail(), keyring: ring, keyserver: keyserver.value })

  return {
    keyring: ring,
    revision,
    request,
    unlock,
    answer,
    cancel,
    lookup,
    canLookup: () => !!platformMail()?.lookupKey,
    signByDefault,
    encryptWhenPossible,
    autocrypt,
    keyserver,
  }
}
