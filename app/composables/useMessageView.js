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
 */
import { listedAttachments, parseForReading, sanitizeMail, textBlocks } from '~/mail/mime/render.js'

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

  watch(
    () => body.value?.id,
    async () => {
      revoke()
      parsed.value = null
      const row = body.value
      if (!row) return
      if (!row.raw) {
        // Older or sample rows without raw bytes: show what was cached.
        parsed.value = { html: row.html, text: row.text ?? '', attachments: [] }
        return
      }
      parsing.value = true
      try {
        const result = await parseForReading(row.raw)
        if (body.value?.id === row.id) {
          makeCidUrls(result.attachments)
          parsed.value = result
        }
      } finally {
        parsing.value = false
      }
    },
    { immediate: true },
  )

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
