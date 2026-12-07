/**
 * Writing and sending mail, for the interface.
 *
 * One message is written at a time. Its draft lives in `current`, is saved to
 * the `drafts` table as you type, and to the account's Drafts folder every
 * little while and when the composer closes. Opening another message to write
 * saves the first and puts it away.
 *
 * Sending hands the built message to the outbox (app/mail/outbox.js) and
 * closes the composer straight away; a toast offers Undo while the message
 * waits, which brings the draft back. Discarding is undoable the same way:
 * the draft is only deleted once the toast has gone.
 *
 * OpenPGP and S/MIME: when the From address has a key or certificate here,
 * the message can be signed and encrypted (app/mail/pgp/mime.js,
 * app/mail/smime/mime.js). `security` says which technology, and which
 * recipients have keys; encryption turns itself on when all of them do
 * (Settings → Encryption), and on for replies to encrypted messages. A draft that will
 * be encrypted is kept on this device only, never copied to the server's
 * Drafts folder in the clear.
 *
 * The logic lives in app/mail/{compose,drafts,outbox,contacts}.js; this file
 * connects it to the sync engine, the toasts and the page.
 */
import db, { folderKey, messageKey } from '~/db.js'
import { checkDraft, isEmptyHtml, ownAddresses } from '~/mail/compose.js'
import {
  blankDraft,
  buildDraft,
  buildDraftParts,
  draftFromServer,
  identityOf,
  mailtoDraft,
  responseDraft,
  saveDraftToServer,
} from '~/mail/drafts.js'
import { createOutboxRunner, queueMessage, recallMessage, SEND_DELAY } from '~/mail/outbox.js'
import { recentCorrespondents, rememberContacts, suggestContacts } from '~/mail/contacts.js'
import { sanitizeMail } from '~/mail/mime/render.js'
import { MailError, MAIL_ERROR_CODES as E } from '~/mail/errors.js'
import { parseBody } from '~/mail/sync.js'
import { assembleMessage } from '~/mail/mime/build.js'
import { openMessage, pgpKind, protectContent } from '~/mail/pgp/mime.js'
import { autocryptHeader } from '~/mail/pgp/autocrypt.js'
import { chainFor, openSmime, protectSmime, smimeKind } from '~/mail/smime/mime.js'

/** Local saves wait this long after the last keystroke. */
const LOCAL_SAVE_DELAY = 700
/** A changed draft is copied to the server at most this often while writing. */
const SERVER_SAVE_INTERVAL = 30_000
/** Most providers refuse messages over 25 MB; attachments grow by a third in transit. */
const LARGE_MESSAGE = 18 * 1024 * 1024

const current = ref(null)
const minimized = ref(false)
let runner = null
let localTimer = null
let serverTimer = null
let serverDirty = false
let serverChain = Promise.resolve()
let correspondents = null
let correspondentsAt = 0
/** OpenPGP keys for the open draft: yours for its From address, and the recipients'. */
const EMPTY_SECURITY = {
  ownKey: null,
  keys: {},
  missing: [],
  recipients: [],
  technology: null,
  available: [],
}
const security = ref(EMPTY_SECURITY)
const lookingUp = ref(false)

/** A draft as plain data, for IndexedDB (no Vue proxies). */
function serialize(draft) {
  const raw = toRaw(draft)
  const { attachments = [], ...rest } = raw
  const copy = JSON.parse(JSON.stringify(rest))
  copy.attachments = attachments.map((a) => {
    const plain = toRaw(a)
    return {
      id: plain.id,
      filename: plain.filename,
      contentType: plain.contentType,
      size: plain.size,
      content: toRaw(plain.content),
    }
  })
  return copy
}

/** Whether a draft has anything in it worth keeping. */
export function hasContent(draft) {
  if (!draft) return false
  return (
    draft.to.length > 0 ||
    draft.cc.length > 0 ||
    draft.bcc.length > 0 ||
    !!draft.subject.trim() ||
    !isEmptyHtml(draft.html) ||
    draft.attachments.length > 0
  )
}

/**
 * @param {object} deps
 * @param {object} deps.sync useSyncEngine()
 * @param {object} deps.actions useActions()
 * @param {import('vue').Ref<object[]>} deps.accounts
 */
export const useCompose = ({ sync, actions, accounts }) => {
  const { t, locale } = useI18n()
  const toast = useToast()
  /** Settings → Writing: how long a sent message can be recalled (ms; 0 = no undo). */
  const sendDelay = usePreference('writing.sendDelay', SEND_DELAY)
  /** Settings → Writing: warn when the text mentions an attachment that isn't there. */
  const attachmentCheck = usePreference('writing.attachmentCheck', true)

  const accountOf = (id) => accounts.value.find((a) => a.id === id) ?? null
  const folderWithRole = (accountId, role) =>
    db.folders
      .where('accountId')
      .equals(accountId)
      .filter((f) => f.role === role)
      .first()

  const pgp = useEncryption()

  /** Unique recipient addresses, lower-cased. */
  const recipientsOf = (draft) => [
    ...new Set(
      [...(draft.to ?? []), ...(draft.cc ?? []), ...(draft.bcc ?? [])]
        .map((a) => String(a.address ?? '').toLowerCase())
        .filter(Boolean),
    ),
  ]

  /** For one technology: your key for the From address, and each recipient's. */
  async function keysWith(technology, email, recipients) {
    const smime = technology === 'smime'
    const [ownKey = null] = email
      ? smime
        ? await pgp.certs.identitiesFor(email)
        : await pgp.keyring.secretKeysFor(email)
      : []
    const keys = {}
    const missing = []
    if (ownKey) {
      for (const address of recipients) {
        const row = smime
          ? await pgp.certs.certificateFor(address)
          : await pgp.keyring.publicKeyFor(address)
        if (row) keys[address] = row
        else missing.push(address)
      }
    }
    return { ownKey, keys, missing }
  }

  /**
   * Which keys a draft can use, and with which technology: the draft's own
   * choice, else the one you have a key for; with both, the one every
   * recipient has a key for, else Settings → Encryption's preference.
   */
  async function keysFor(draft) {
    const account = accountOf(draft.accountId)
    const identity = account ? identityOf(account, draft.identityId) : null
    const recipients = recipientsOf(draft)
    const both = {
      pgp: await keysWith('pgp', identity?.email, recipients),
      smime: await keysWith('smime', identity?.email, recipients),
    }
    const available = ['pgp', 'smime'].filter((t) => both[t].ownKey)
    let technology = available.includes(draft.technology) ? draft.technology : null
    if (!technology && available.length === 1) technology = available[0]
    if (!technology && available.length === 2) {
      const complete = available.filter((t) => recipients.length && !both[t].missing.length)
      technology = complete.length === 1 ? complete[0] : pgp.preferred.value
    }
    const chosen = technology ? both[technology] : { ownKey: null, keys: {}, missing: [] }
    return { ...chosen, technology, available, recipients }
  }

  /** Whether a draft is to be encrypted and signed, given its keys. */
  function protection(draft, keys) {
    if (!draft || !keys.ownKey) return { encrypt: false, sign: false, technology: null }
    const auto =
      pgp.encryptWhenPossible.value && keys.recipients.length > 0 && keys.missing.length === 0
    const encrypt = draft.encrypt ?? auto
    const sign = draft.sign ?? (pgp.signByDefault.value || encrypt)
    return { encrypt, sign, technology: keys.technology }
  }

  const effective = computed(() => protection(current.value, security.value))

  if (import.meta.client) {
    let evaluation = 0
    watch(
      () => {
        const d = current.value
        return d
          ? [
              d.id,
              d.accountId,
              d.identityId,
              d.technology,
              recipientsOf(d).join(','),
              pgp.revision.value,
            ]
          : null
      },
      async () => {
        const draft = current.value
        const turn = ++evaluation
        if (!draft) {
          security.value = EMPTY_SECURITY
          return
        }
        const found = await keysFor(draft)
        if (turn === evaluation) security.value = found
      },
      { immediate: true },
    )
  }

  /** Whether a draft stays off the server: it is to be encrypted. */
  const keepLocal = (draft) =>
    draft?.id === current.value?.id ? effective.value.encrypt : draft?.encrypt === true

  /** Look the recipients without a key up online. */
  async function lookupMissing() {
    if (lookingUp.value || !pgp.canLookup() || security.value.technology !== 'pgp') return 0
    lookingUp.value = true
    let found = 0
    try {
      for (const address of security.value.missing) if (await pgp.lookup(address)) found++
    } finally {
      lookingUp.value = false
    }
    return found
  }

  function setEncrypt(on) {
    const draft = current.value
    if (!draft) return
    draft.encrypt = on
    if (on && security.value.missing.length) lookupMissing()
  }

  function setSign(on) {
    if (current.value) current.value.sign = on
  }

  /** Use OpenPGP or S/MIME for this message. */
  function setTechnology(technology) {
    if (current.value) current.value.technology = technology
  }

  /**
   * A body as it can be quoted or edited: an OpenPGP or S/MIME message
   * decrypted (your key unlocked first, if it has to be), anything else as
   * it is.
   * @returns {Promise<{ body: object | null, encrypted: boolean, technology: string | null }>}
   */
  async function readable(body, message) {
    const raw = body?.raw
    const smime = !!raw && !pgpKind(raw) && !!smimeKind(raw)
    if (!raw || (!smime && !pgpKind(raw))) return { body, encrypted: false, technology: null }
    const from = message?.from?.address
    const open = () =>
      smime ? openSmime(raw, pgp.certs, { from }) : openMessage(raw, pgp.keyring, { from })
    let opened = await open()
    if (opened?.problem === 'locked' && (await pgp.unlock(opened.lockedKeys[0])))
      opened = await open()
    const technology = smime ? 'smime' : 'pgp'
    if (!opened?.raw) return { body: null, encrypted: !!opened?.encrypted, technology }
    return { body: await parseBody(body.id, opened.raw), encrypted: opened.encrypted, technology }
  }

  /** Run against an account's live session, in its queue. */
  const runOn = (accountId, fn) => {
    const r = sync.engine()?.runner(accountId)
    if (!r?.transport) return Promise.reject(new MailError(E.OFFLINE, 'Account not connected'))
    return r.run(fn)
  }

  if (import.meta.client && !runner) {
    runner = createOutboxRunner({
      db,
      run: runOn,
      resync: (accountId, path) => sync.engine()?.syncFolder(accountId, path) ?? Promise.resolve(),
      onSent: () =>
        toast.show(t('compose.sent'), { type: 'success', icon: 'mdi:send-check-outline' }),
      onFailed: (item, error) =>
        toast.show(
          t('compose.failed', {
            subject: item.subject || t('list.noSubject'),
            reason: errorText(error),
          }),
          {
            type: 'error',
            icon: 'mdi:alert-circle-outline',
            duration: 0,
            action: t('compose.openAgain'),
            onAction: () => reopenFromOutbox(item.id),
          },
        ),
    })
    watch(
      sync.statuses,
      (now, before = {}) => {
        for (const [accountId, status] of Object.entries(now)) {
          if (status.state === 'ready' && before[accountId]?.state !== 'ready')
            runner.retryNow(accountId)
        }
      },
      { deep: true },
    )
    runner.poke()
  }

  const errorText = (error) => {
    const key = `errors.${error?.code}`
    const text = error?.code ? t(key) : ''
    return text && text !== key ? text : t('errors.generic')
  }

  // ── Saving ──
  watch(
    current,
    (draft, before) => {
      // A draft that was just opened has not changed yet.
      if (!draft || draft !== before) return
      clearTimeout(localTimer)
      localTimer = setTimeout(() => saveLocal(draft), LOCAL_SAVE_DELAY)
      serverDirty = true
      if (!serverTimer) serverTimer = setTimeout(() => saveServerSoon(), SERVER_SAVE_INTERVAL)
    },
    { deep: true },
  )

  async function saveLocal(draft) {
    if (!hasContent(draft)) return
    await db.drafts.put({ ...serialize(draft), updatedAt: Date.now() })
  }

  function saveServerSoon() {
    serverTimer = null
    const draft = current.value
    if (draft && keepLocal(draft)) return dropServerCopy(draft)
    if (draft && serverDirty && hasContent(draft))
      saveToServer(draft).catch((error) =>
        console.warn('[compose] saving the draft to the server', error),
      )
  }

  /**
   * Copy the draft to the account's Drafts folder, replacing the last copy.
   * Saves run one after another, so two never race to replace the same copy.
   */
  function saveToServer(draft) {
    const snapshot = serialize(draft)
    serverDirty = false
    serverChain = serverChain
      .catch(() => {})
      .then(async () => {
        const account = accountOf(snapshot.accountId)
        const folder = account && (await folderWithRole(account.id, 'drafts'))
        if (!folder) return
        // The latest saved copy, which an earlier save in the chain may have replaced.
        const latest = (await db.drafts.get(snapshot.id))?.serverDraft ?? snapshot.serverDraft
        const saved = await runOn(account.id, (transport) =>
          saveDraftToServer(transport, { ...snapshot, serverDraft: latest }, account, {
            draftsPath: folder.path,
            DOMParser: window.DOMParser,
          }),
        )
        const update = { serverDraft: saved, serverSavedAt: Date.now() }
        if (await db.drafts.get(snapshot.id)) await db.drafts.update(snapshot.id, update)
        if (current.value?.id === snapshot.id) Object.assign(current.value, update)
        sync
          .engine()
          ?.syncFolder(account.id, folder.path)
          .catch(() => {})
      })
    return serverChain
  }

  function stopTimers() {
    clearTimeout(localTimer)
    clearTimeout(serverTimer)
    localTimer = null
    serverTimer = null
  }

  /**
   * Put the open draft away: saved (if it has anything in it) or dropped.
   * @returns {Promise<boolean>} Whether a draft was kept.
   */
  async function putAway({ announce = true } = {}) {
    const draft = current.value
    if (!draft) return false
    stopTimers()
    const local = keepLocal(draft)
    current.value = null
    minimized.value = false
    if (!hasContent(draft)) {
      await db.drafts.delete(draft.id)
      if (draft.serverDraft) removeServerCopy(draft.accountId, draft.serverDraft)
      return false
    }
    await saveLocal(draft)
    if (local) dropServerCopy(draft)
    else
      saveToServer(draft).catch((error) =>
        console.warn('[compose] saving the draft to the server', error),
      )
    if (announce) toast.show(t('compose.draftSaved'), { icon: 'mdi:content-save-outline' })
    return true
  }

  /**
   * A draft that is to be encrypted: its copy on the server (from before
   * encryption was turned on) goes, and none is made.
   */
  function dropServerCopy(draft) {
    serverDirty = false
    if (!draft.serverDraft) return
    removeServerCopy(draft.accountId, draft.serverDraft)
    draft.serverDraft = null
    db.drafts.update(draft.id, { serverDraft: null }).catch(() => {})
  }

  /** Remove a draft's server copy, through the action queue when it is cached. */
  function removeServerCopy(accountId, serverDraft) {
    if (!serverDraft || serverDraft.uid === null || serverDraft.uid === undefined) return
    const id = messageKey(folderKey(accountId, serverDraft.path), serverDraft.uid)
    db.messages.get(id).then((row) => {
      if (row) actions.perform('destroy', [id], { silent: true })
      else runOn(accountId, (tr) => tr.remove(serverDraft.path, [serverDraft.uid])).catch(() => {})
    })
  }

  async function open(draft) {
    if (current.value && current.value.id !== draft.id) await putAway()
    // A signature on by default, unless the draft says otherwise.
    current.value = reactive({ includeSignature: true, ...draft })
    minimized.value = false
    serverDirty = false
  }

  // ── Starting ──

  /** A new, empty message from an account. */
  async function compose(accountId) {
    const account = accountOf(accountId) ?? accounts.value[0]
    if (!account) return
    await open(blankDraft(account))
  }

  /**
   * Reply, reply all or forward.
   * @param {string} messageId
   * @param {'reply' | 'replyAll' | 'forward'} mode
   */
  async function respond(messageId, mode) {
    const message = await db.messages.get(messageId)
    if (!message) return
    const account = accountOf(message.accountId)
    const folder = await db.folders.get(message.folderId)
    if (!account || !folder) return
    let body = await db.bodies.get(messageId)
    if (!body) {
      try {
        body = await sync.fetchBody(messageId)
      } catch (error) {
        // Offline and not downloaded: a reply without the quote is still useful.
        if (mode === 'forward') {
          toast.show(t('compose.needsBody', { reason: errorText(error) }), {
            type: 'warning',
            icon: 'mdi:alert-outline',
          })
          return
        }
        body = null
      }
    }
    const opened = await readable(body, message)
    body = opened.body
    const draft = await responseDraft({
      account,
      message,
      folder,
      body,
      mode,
      sanitize,
      locale: locale.value,
      labels: {
        wrote: ({ date, name }) => t('compose.quote.wrote', { date, name }),
        forward: {
          heading: t('compose.quote.forwarded'),
          from: t('compose.quote.from'),
          date: t('compose.quote.date'),
          subject: t('compose.quote.subject'),
          to: t('compose.quote.to'),
          cc: t('compose.quote.cc'),
        },
      },
    })
    // An answer to an encrypted message is encrypted too, the same way, unless turned off.
    if (opened.encrypted) Object.assign(draft, { encrypt: true, technology: opened.technology })
    await open(draft)
  }

  /** A mailto: link (from a message, or the system). */
  async function openMailto(url, accountId) {
    const account = accountOf(accountId) ?? accounts.value[0]
    if (!account) return
    await open(mailtoDraft(account, url))
  }

  /** Carry on with a draft from the Drafts folder. */
  async function editServerDraft(messageId) {
    const message = await db.messages.get(messageId)
    if (!message) return
    const account = accountOf(message.accountId)
    const folder = await db.folders.get(message.folderId)
    if (!account || !folder) return
    // Already open here, or opened on this device before.
    const local = await db.drafts
      .filter(
        (d) =>
          d.serverDraft?.path === folder.path && String(d.serverDraft?.uid) === String(message.uid),
      )
      .first()
    if (local) return open(local)
    let body = await db.bodies.get(messageId)
    if (!body) body = await sync.fetchBody(messageId)
    // Another program may have saved it encrypted (Thunderbird does).
    const opened = await readable(body, message)
    if (!opened.body) return
    const draft = await draftFromServer({ account, message, folder, body: opened.body, sanitize })
    if (opened.encrypted) Object.assign(draft, { encrypt: true, technology: opened.technology })
    await open(draft)
  }

  /** Open a local draft by id. */
  async function openDraft(id) {
    const draft = await db.drafts.get(id)
    if (draft) await open(draft)
  }

  function sanitize(html) {
    return sanitizeMail(html, { window, allowRemote: true }).html
  }

  // ── Editing ──

  /** Write as another identity, possibly of another account. */
  function setFrom(accountId, identityId) {
    const draft = current.value
    if (!draft) return
    if (accountId !== draft.accountId) {
      // The server copy and the "answered" flag belong to the old account.
      if (draft.serverDraft) removeServerCopy(draft.accountId, draft.serverDraft)
      draft.serverDraft = null
      draft.answering = null
      draft.accountId = accountId
    }
    draft.identityId = identityId
  }

  /** @param {File[]} files */
  async function addFiles(files) {
    const draft = current.value
    if (!draft) return
    for (const file of files) {
      const content = new Uint8Array(await file.arrayBuffer())
      draft.attachments.push({
        id: crypto.randomUUID(),
        filename: file.name || 'attachment',
        contentType: file.type || 'application/octet-stream',
        size: content.byteLength,
        content: markRaw(content),
      })
    }
  }

  function removeAttachment(id) {
    const draft = current.value
    if (draft) draft.attachments = draft.attachments.filter((a) => a.id !== id)
  }

  // ── Sending ──

  /**
   * Check the draft and send it.
   *
   * @param {object} [options]
   * @param {string} [options.text] The plain text the user wrote (for the attachment check).
   * @param {boolean} [options.force] Send despite warnings.
   * @returns {Promise<{ sent: boolean, errors?: string[], warnings?: string[], invalid?: string[] }>}
   */
  async function send({ text = '', force = false } = {}) {
    const draft = current.value
    if (!draft) return { sent: false }
    const account = accountOf(draft.accountId)
    if (!account) return { sent: false, errors: ['noSender'] }
    const identity = identityOf(account, draft.identityId)
    const check = checkDraft(
      { ...draft, identity, text },
      {
        attachmentWords: attachmentCheck.value
          ? t('compose.attachmentWords')
              .split(',')
              .map((w) => w.trim())
              .filter(Boolean)
          : [],
      },
    )
    const size = draft.attachments.reduce((sum, a) => sum + (a.size ?? 0), 0)
    if (size > LARGE_MESSAGE) check.warnings.push('large')
    if (check.errors.length) return { sent: false, errors: check.errors, invalid: check.invalid }
    if (!force && check.warnings.length) return { sent: false, warnings: check.warnings }

    const plain = serialize(draft)
    const keys = await keysFor(plain)
    const { encrypt, sign } = protection(plain, keys)
    if (encrypt && keys.missing.length)
      return {
        sent: false,
        errors: [keys.technology === 'smime' ? 'missingCertificates' : 'missingKeys'],
        invalid: keys.missing,
      }
    // An S/MIME message names every recipient's certificate inside it.
    if (encrypt && keys.technology === 'smime' && plain.bcc.length)
      return { sent: false, errors: ['smimeBcc'] }
    if (sign && !(await pgp.unlock(keys.ownKey))) return { sent: false }
    let built
    try {
      built = await buildOutgoing(plain, account, { keys, encrypt, sign })
    } catch (error) {
      console.error('[compose] protecting the message', error)
      return { sent: false, errors: ['pgpFailed'] }
    }
    const { raw, messageId } = built
    const sentFolder =
      account.saveSentCopy === false ? null : await folderWithRole(account.id, 'sent')
    stopTimers()
    await db.drafts.put({ ...plain, updatedAt: Date.now() })
    // The server copy of the draft is removed after sending, not before: if
    // sending fails for good, the draft is still where the user left it.
    await serverChain.catch(() => {})
    const latest = (await db.drafts.get(plain.id))?.serverDraft ?? plain.serverDraft
    const item = await queueMessage(
      db,
      {
        accountId: account.id,
        draftId: plain.id,
        raw,
        envelope: {
          from: identity.email,
          to: [...plain.to, ...plain.cc, ...plain.bcc]
            .map((a) => a.address)
            .filter((a, i, all) => all.indexOf(a) === i),
        },
        messageId,
        subject: plain.subject,
        to: plain.to,
        sentPath: sentFolder?.path ?? null,
        serverDraft: latest,
        answering: plain.answering,
      },
      { delay: sendDelay.value },
    )
    rememberContacts(db, [...plain.to, ...plain.cc, ...plain.bcc]).catch(() => {})
    correspondents = null
    current.value = null
    minimized.value = false
    // With no delay there is nothing to undo; just say it is on its way.
    toast.show(
      t('compose.sending'),
      sendDelay.value > 0
        ? {
            icon: 'mdi:send-clock-outline',
            duration: sendDelay.value,
            action: t('actions.undo'),
            onAction: () => undoSend(item.id),
          }
        : { icon: 'mdi:send-clock-outline' },
    )
    runner?.poke()
    return { sent: true }
  }

  /**
   * The message to send: with your Autocrypt key when you have an OpenPGP
   * key, signed and/or encrypted when asked, with OpenPGP or S/MIME.
   */
  async function buildOutgoing(plain, account, { keys, encrypt, sign }) {
    const headers = {}
    const identity = identityOf(account, plain.identityId)
    const [pgpKey] = await pgp.keyring.secretKeysFor(identity.email)
    if (pgpKey && pgp.autocrypt.value) {
      const own = await pgp.keyring.keyOf(pgpKey)
      headers.Autocrypt = autocryptHeader(identity.email, own.toPublic().write())
    }
    const options = { DOMParser: window.DOMParser, headers }
    if (!encrypt && !sign) return buildDraft(plain, account, options)
    const parts = buildDraftParts(plain, account, options)
    const rows = [keys.ownKey, ...Object.values(keys.keys)]
    let content
    if (keys.technology === 'smime') {
      const cert = await pgp.certs.certOf(keys.ownKey)
      const signer = sign
        ? {
            cert,
            privateKey: pgp.certs.privateKeyOf(keys.ownKey),
            chain: await chainFor(cert, pgp.certs),
          }
        : null
      const recipients = encrypt ? await Promise.all(rows.map((r) => pgp.certs.certOf(r))) : null
      content = await protectSmime(parts.content, { signer, recipients })
    } else {
      const encryptionKeys = encrypt
        ? await Promise.all(rows.map(async (row) => (await pgp.keyring.keyOf(row)).toPublic()))
        : null
      content = await protectContent(parts.content, {
        signingKey: sign ? pgp.keyring.unlockedKey(keys.ownKey) : null,
        encryptionKeys,
        hideRecipients: encrypt && plain.bcc.length > 0,
      })
    }
    return { raw: assembleMessage(parts.headers, content), messageId: parts.messageId }
  }

  async function undoSend(outboxId) {
    const item = await recallMessage(db, outboxId)
    if (!item) {
      toast.show(t('compose.tooLate'), { type: 'warning', icon: 'mdi:alert-outline' })
      return
    }
    await openDraft(item.draftId)
  }

  /** A failed (or still waiting) message back in the composer. */
  async function reopenFromOutbox(outboxId) {
    const item = await recallMessage(db, outboxId)
    if (item?.draftId) await openDraft(item.draftId)
  }

  // ── Discarding ──

  /** Throw the draft away, with a few seconds to change your mind. */
  async function discard() {
    const draft = current.value
    if (!draft) return
    stopTimers()
    current.value = null
    minimized.value = false
    const snapshot = serialize(draft)
    if (!hasContent(snapshot)) {
      await db.drafts.delete(snapshot.id)
      if (snapshot.serverDraft) removeServerCopy(snapshot.accountId, snapshot.serverDraft)
      return
    }
    await db.drafts.put(snapshot)
    let undone = false
    const finish = setTimeout(async () => {
      if (undone) return
      // An earlier save may have replaced the copy the snapshot knows about.
      await serverChain.catch(() => {})
      const latest = (await db.drafts.get(snapshot.id))?.serverDraft ?? snapshot.serverDraft
      await db.drafts.delete(snapshot.id)
      removeServerCopy(snapshot.accountId, latest)
    }, SEND_DELAY)
    toast.show(t('compose.discarded'), {
      icon: 'mdi:delete-outline',
      duration: SEND_DELAY,
      action: t('actions.undo'),
      onAction: () => {
        undone = true
        clearTimeout(finish)
        open(snapshot)
      },
    })
  }

  // ── Suggestions ──

  async function suggest(text) {
    const draft = current.value
    const account = draft ? accountOf(draft.accountId) : null
    const own = account ? ownAddresses(account) : new Set()
    if (!correspondents || Date.now() - correspondentsAt > 5 * 60_000) {
      correspondents = await recentCorrespondents(db, { exclude: own })
      correspondentsAt = Date.now()
    }
    const contacts = await db.contacts.toArray()
    const chosen = new Set(
      draft ? [...draft.to, ...draft.cc, ...draft.bcc].map((a) => a.address) : [],
    )
    return suggestContacts(contacts, correspondents, text, { exclude: chosen })
  }

  // ── Outbox ──
  const { value: outbox } = useLiveQuery(() => db.outbox.orderBy('createdAt').toArray(), [])

  return {
    current,
    minimized,
    outbox,
    security,
    effective,
    lookingUp,
    lookupMissing,
    setEncrypt,
    setSign,
    setTechnology,
    compose,
    respond,
    openMailto,
    editServerDraft,
    openDraft,
    setFrom,
    addFiles,
    removeAttachment,
    send,
    discard,
    close: () => putAway(),
    reopenFromOutbox,
    retryOutbox: () => {
      for (const id of new Set(outbox.value.map((i) => i.accountId))) runner?.retryNow(id)
    },
    suggest,
  }
}
