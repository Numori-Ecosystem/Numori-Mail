/**
 * What the reader shows for the open message: sanitised HTML (or text
 * blocks), the attachments with their bytes, and whether remote content was
 * held back.
 *
 * Remote content (images and styles from the sender's servers) is blocked by
 * default because loading it tells the sender you opened the message, when,
 * and from where. It can be allowed for one message, or always for one sender
 * — the list of senders is a preference on this device.
 *
 * Inline images (`cid:` references) are turned into blob URLs from the
 * message's own attachments, revoked again when the message changes, so
 * they need no network at all.
 *
 * OpenPGP and S/MIME messages are opened here (app/mail/pgp/mime.js,
 * app/mail/smime/mime.js): decrypted with your key, or their signature
 * checked, each time the message is shown; the decrypted text is never
 * stored. A good S/MIME signature's certificate is kept, for writing back. `security` says what was found, and
 * the reader shows it. A key that has to be unlocked first, or a signer's
 * key looked up, opens the message again once that is done. A sender's key
 * in an Autocrypt header is kept for writing back to them.
 */
import { listedAttachments, parseForReading, sanitizeMail, textBlocks } from '~/mail/mime/render.js'
import { openMessage, pgpKind } from '~/mail/pgp/mime.js'
import { openSmime, smimeKind } from '~/mail/smime/mime.js'
import { autocryptFrom } from '~/mail/pgp/autocrypt.js'
import { bytesToBinary, parseHeaders, splitEntity } from '~/mail/mime/raw.js'

/**
 * @param {object} options
 * @param {import('vue').Ref<object | null>} options.message The open message row.
 * @param {import('vue').Ref<object | null>} options.body Its `bodies` row.
 */
export const useMessageView = ({ message, body }) => {
  const allowedSenders = usePreference('privacy.remoteContentSenders', [])
  /** Settings → Reading: load remote content in every message. */
  const alwaysRemote = usePreference('privacy.remoteContentAlways', false)
  const allowedOnce = ref(new Set())

  const parsed = shallowRef(null)
  const parsing = ref(false)
  /** cid → blob URL for the inline images of the open message. */
  const cidUrls = shallowRef(new Map())
  let blobUrls = []

  const revoke = () => {
    for (const url of blobUrls) URL.revokeObjectURL(url)
    blobUrls = []
    cidUrls.value = new Map()
  }

  const makeCidUrls = (attachments) => {
    const map = new Map()
    for (const a of attachments) {
      if (!a.contentId || !a.mimeType?.startsWith('image/')) continue
      const url = URL.createObjectURL(new Blob([a.content], { type: a.mimeType }))
      blobUrls.push(url)
      map.set(a.contentId, url)
    }
    cidUrls.value = map
  }

  const pgp = useEncryption()
  /** What OpenPGP found: null for an ordinary message (pgp/mime.js OpenedMessage, without `raw`). */
  const security = shallowRef(null)

  /** Keep the sender's Autocrypt key, if the message has one. */
  function learnAutocrypt(raw, row) {
    const from = row?.from?.address
    if (!from) return
    const { header } = splitEntity(bytesToBinary(raw.subarray(0, 65536)))
    const found = autocryptFrom(parseHeaders(header), from)
    if (found) pgp.keyring.learnAutocrypt({ ...found, date: row.date ?? 0 }).catch(() => {})
  }

  async function load() {
    revoke()
    const row = body.value
    const current = message.value
    if (!row) {
      parsed.value = null
      security.value = null
      return
    }
    if (!row.raw) {
      // Older or sample rows without raw bytes: show what was cached.
      parsed.value = { html: row.html, text: row.text ?? '', attachments: [] }
      security.value = null
      return
    }
    parsing.value = true
    try {
      learnAutocrypt(row.raw, current)
      let raw = row.raw
      let found = null
      const from = current?.from?.address
      const opened = pgpKind(raw)
        ? await openMessage(raw, pgp.keyring, { from })
        : smimeKind(raw)
          ? await openSmime(raw, pgp.certs, { from, date: current?.date, learn: true })
          : null
      if (opened) {
        const { raw: inner, ...rest } = opened
        found = rest
        raw = inner
      }
      // Could not be opened: nothing to show but why.
      const result = raw ? await parseForReading(raw) : { html: null, text: '', attachments: [] }
      if (body.value?.id === row.id) {
        makeCidUrls(result.attachments)
        parsed.value = result
        security.value = found
      }
    } finally {
      parsing.value = false
    }
  }

  watch(
    () => body.value?.id,
    () => {
      parsed.value = null
      security.value = null
      load()
    },
    { immediate: true },
  )

  // Keys changed (unlocked, imported, looked up): open an OpenPGP message again.
  watch(pgp.revision, () => {
    if (security.value) load()
  })

  /** Unlock the key the open message was encrypted to; it then opens by itself. */
  // With several of your keys among its recipients (yours and the sender's,
  // when you sent it to yourself from another address), the key of an
  // address it was sent to comes first.
  const unlock = () => {
    const locked = security.value?.lockedKeys ?? []
    const to = new Set(
      [...(message.value?.to ?? []), ...(message.value?.cc ?? [])].map((a) =>
        String(a.address ?? '').toLowerCase(),
      ),
    )
    return pgp.unlock(locked.find((r) => r.emails.some((e) => to.has(e))) ?? locked[0])
  }

  /** Look the sender's key up online, to check an unknown signature. */
  const lookingUp = ref(false)
  const lookupSigner = async () => {
    const address = message.value?.from?.address
    if (!address) return null
    lookingUp.value = true
    try {
      return await pgp.lookup(address)
    } finally {
      lookingUp.value = false
    }
  }

  onScopeDispose(revoke)

  const sender = computed(() => message.value?.from?.address?.toLowerCase() ?? '')

  const remoteAllowed = computed(
    () =>
      !!message.value &&
      (alwaysRemote.value ||
        allowedOnce.value.has(message.value.id) ||
        allowedSenders.value.includes(sender.value)),
  )

  const sanitised = computed(() => {
    const html = parsed.value?.html
    if (!html || !import.meta.client) return null
    return sanitizeMail(html, {
      window,
      allowRemote: remoteAllowed.value,
      resolveCid: (cid) => cidUrls.value.get(cid) ?? null,
    })
  })

  const blocks = computed(() =>
    parsed.value && !parsed.value.html ? textBlocks(parsed.value.text) : [],
  )

  const attachments = computed(() =>
    parsed.value
      ? listedAttachments(parsed.value.attachments, parsed.value.html)
      : (body.value?.attachments ?? []),
  )

  const allowOnce = () => {
    if (!message.value) return
    allowedOnce.value = new Set([...allowedOnce.value, message.value.id])
  }

  const allowSender = () => {
    if (!sender.value || allowedSenders.value.includes(sender.value)) return
    allowedSenders.value = [...allowedSenders.value, sender.value]
  }

  const forgetSender = () => {
    allowedSenders.value = allowedSenders.value.filter((s) => s !== sender.value)
  }

  return {
    parsing,
    security,
    unlock,
    lookupSigner,
    lookingUp,
    canLookup: pgp.canLookup(),
    html: computed(() => sanitised.value?.html ?? null),
    blockedRemote: computed(() => sanitised.value?.blockedRemote ?? 0),
    remoteAllowed,
    senderAllowed: computed(() => allowedSenders.value.includes(sender.value)),
    blocks,
    attachments,
    allowOnce,
    allowSender,
    forgetSender,
  }
}
