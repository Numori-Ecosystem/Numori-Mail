/**
 * Signing and encryption for the interface: the device's OpenPGP keyring
 * and S/MIME certificate store, their settings, and asking for a password
 * when a key is needed.
 *
 * One keyring (app/mail/pgp/keyring.js) and one certificate store
 * (app/mail/smime/store.js) for the app. Unlocked keys stay in their memory
 * for the session; Settings → Encryption can lock them again.
 *
 * Anything that needs a secret key calls `unlock(row)` with the key's row,
 * OpenPGP or S/MIME. It resolves at once when the key is already unlocked,
 * and otherwise opens the password dialog (MailKeyUnlock, mounted once on
 * the page) and resolves when it is answered: true when unlocked, false
 * when the user cancelled.
 */
import db from '~/db.js'
import { createKeyring } from '~/mail/pgp/keyring.js'
import { lookupKey } from '~/mail/pgp/lookup.js'
import { createCertStore } from '~/mail/smime/store.js'
import { platformMail } from '~/mail/transports/index.js'

let keyring = null
let certs = null
/** Bumped whenever keys change or are (un)locked, so computed state follows. */
const revision = ref(0)
/** The open password request: `{ row, resolve }`. */
const request = shallowRef(null)
const queue = []

function stores() {
  if (!keyring) {
    keyring = createKeyring(db)
    certs = createCertStore(db)
    keyring.onChange(() => revision.value++)
    certs.onChange(() => revision.value++)
  }
  return { keyring, certs }
}

function next() {
  if (request.value || !queue.length) return
  request.value = queue.shift()
}

/** Whether a row is an S/MIME identity (else an OpenPGP key). */
export const isSmime = (row) => String(row?.type ?? '').startsWith('smime-')

export const useEncryption = () => {
  const { keyring: ring, certs: store } = stores()
  /** Settings → Encryption. */
  const signByDefault = usePreference('pgp.signByDefault', false)
  const encryptWhenPossible = usePreference('pgp.encryptWhenPossible', true)
  const autocrypt = usePreference('pgp.autocrypt', true)
  const keyserver = usePreference('pgp.keyserver', false)
  /** Which to use when you and every recipient have both: 'pgp' or 'smime'. */
  const preferred = usePreference('security.preferred', 'pgp')

  const owner = (row) => (isSmime(row) ? store : ring)
  const isUnlocked = (row) => !!row && owner(row).isUnlocked(row.fingerprint)

  /**
   * Make sure a secret key is unlocked, asking for its password if needed.
   * @param {object} row An OpenPGP secret key or S/MIME identity row.
   * @returns {Promise<boolean>}
   */
  function unlock(row) {
    if (!row) return Promise.resolve(false)
    if (isUnlocked(row)) return Promise.resolve(true)
    return new Promise((resolve) => {
      queue.push({ row, resolve })
      next()
    })
  }

  /** The dialog's answer: try the password (throws when wrong), or cancel. */
  async function answer(password) {
    const current = request.value
    if (!current) return
    await owner(current.row).unlock(current.row.id, password)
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

  /** Lock every key, OpenPGP and S/MIME. */
  function lockAll() {
    ring.lock()
    store.lock()
  }

  /** Look a recipient's OpenPGP key up online (WKD, and keys.openpgp.org when allowed). */
  const lookup = (email) =>
    lookupKey(email, { bridge: platformMail(), keyring: ring, keyserver: keyserver.value })

  return {
    keyring: ring,
    certs: store,
    revision,
    request,
    unlock,
    isUnlocked,
    answer,
    cancel,
    lockAll,
    lookup,
    canLookup: () => !!platformMail()?.lookupKey,
    signByDefault,
    encryptWhenPossible,
    autocrypt,
    keyserver,
    preferred,
  }
}
