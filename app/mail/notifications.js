/**
 * Which new mail deserves a notification, and what it says. Plain functions,
 * shared by every platform (the delivery is the platform's:
 * composables/useNotifications.js).
 *
 * A message is news when it is:
 * - in an inbox (not Sent, Junk, or a folder a rule filed it in);
 * - unread (read elsewhere already: not news);
 * - not from the account itself (a message you sent to yourself);
 * - recent by its date, so an old message moved back into the inbox, or
 *   a folder that was emptied and refilled, does not ring;
 * - not notified before (on this device, including by the phones'
 *   background check).
 *
 * More than a few at once become one summary per account, so a sync after a
 * week offline does not fill the screen.
 */

/** Older than this is not news, whatever just made it appear. */
export const RECENT_MS = 2 * 24 * 60 * 60 * 1000
/** Up to this many messages from one account are shown one by one. */
export const MAX_SINGLE = 3
/** How many notified message keys are remembered. */
export const REMEMBER = 500

/**
 * @param {object} input
 * @param {object[]} input.messages The new rows (from the cache).
 * @param {object} input.account
 * @param {string | null} input.role The folder's role.
 * @param {Set<string>} input.notified Keys already notified.
 * @param {Set<string>} input.own The account's own addresses, lower case.
 * @param {number} input.now
 * @returns {object[]} The messages to notify about, newest first.
 */
export function newsworthy({ messages, role, notified, own, now }) {
  if (role !== 'inbox') return []
  return messages
    .filter(
      (m) =>
        m &&
        m.unread &&
        !notified.has(notificationKey(m)) &&
        !own.has(String(m.from?.address ?? '').toLowerCase()) &&
        Number(m.date) >= now - RECENT_MS,
    )
    .sort((a, b) => b.date - a.date)
}

/**
 * What a message is remembered as: its account, and its Message-ID where it
 * has one (the same message seen again under another UID is the same news),
 * otherwise its local id.
 */
export const notificationKey = (m) =>
  m.messageId ? `${m.accountId}|${m.messageId}` : `${m.accountId}|${m.id}`

/**
 * The notifications for one account's news.
 *
 * @param {object[]} messages From `newsworthy`.
 * @param {object} options
 * @param {object} options.account
 * @param {boolean} options.preview Show sender and subject (off: say only that mail came).
 * @param {(key: string, values?: object, count?: number) => string} options.t
 * @param {boolean} [options.multipleAccounts] Name the account.
 * @returns {{ id: string, title: string, body: string, messageId: string | null, accountId: string, keys: string[] }[]}
 *   `keys`: the messages it tells of (notificationKey).
 */
export function notificationsFor(messages, { account, preview, t, multipleAccounts = false }) {
  if (!messages.length) return []
  const where = multipleAccounts ? account.name : ''
  if (messages.length > MAX_SINGLE || !preview) {
    const count = messages.length
    return [
      {
        id: `${account.id}|summary`,
        title: t('notifications.newMail', { count }, count),
        body: where,
        // One message: open it; several: open the account's inbox.
        messageId: count === 1 ? messages[0].id : null,
        accountId: account.id,
        keys: messages.map(notificationKey),
      },
    ]
  }
  return messages.map((m) => {
    const sender = m.from?.name || m.from?.address || t('list.unknownSender')
    const subject = m.subject || t('list.noSubject')
    return {
      id: m.id,
      title: sender,
      body: where ? `${subject}\n${where}` : subject,
      messageId: m.id,
      accountId: account.id,
      keys: [notificationKey(m)],
    }
  })
}

/** The remembered keys, newest last, capped. */
export function remember(previous, keys) {
  const list = [...previous.filter((k) => !keys.includes(k)), ...keys]
  return list.slice(-REMEMBER)
}
