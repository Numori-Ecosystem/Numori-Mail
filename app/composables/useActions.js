/**
 * Message actions for the interface: perform one, announce it, offer Undo.
 *
 * The mechanics — optimistic cache changes, the persistent queue, the undo
 * window, retries — live in app/mail/actions.js. This wires them to the sync
 * engine (whose live sessions carry the queue to the servers) and to the
 * toasts.
 *
 * Undo is the same command whether it comes from the toast button or the Z
 * key, and it always undoes the most recent action.
 */
import db from '~/db.js'
import {
  commitAction,
  createActionRunner,
  inverseOf,
  planAction,
  undoActions,
} from '~/mail/actions.js'
import { MailError, MAIL_ERROR_CODES as E } from '~/mail/errors.js'

/** Icon shown in the confirmation toast for each action. */
const ICONS = {
  read: 'mdi:email-open-outline',
  unread: 'mdi:email-mark-as-unread',
  flag: 'mdi:flag',
  unflag: 'mdi:flag-outline',
  archive: 'mdi:archive-outline',
  trash: 'mdi:delete-outline',
  destroy: 'mdi:delete-forever-outline',
  junk: 'mdi:alert-octagon-outline',
  notJunk: 'mdi:inbox-arrow-down-outline',
  move: 'mdi:folder-move-outline',
}

let runner = null
let last = null

/**
 * @param {object} sync The object returned by useSyncEngine().
 */
export const useActions = (sync) => {
  const { t } = useI18n()
  const toast = useToast()

  if (import.meta.client && !runner) {
    runner = createActionRunner({
      db,
      run: (accountId, fn) => {
        const r = sync.engine()?.runner(accountId)
        if (!r?.transport) return Promise.reject(new MailError(E.OFFLINE, 'Account not connected'))
        return r.run(fn)
      },
      resync: (accountId, path) => sync.engine()?.syncFolder(accountId, path) ?? Promise.resolve(),
      onDropped: (_item, error) => {
        toast.show(t('actions.dropped', { reason: t(`errors.${error.code}`) }), {
          type: 'warning',
          icon: 'mdi:alert-outline',
          duration: 5000,
        })
      },
    })
    // Run whatever was queued before the app closed, once accounts connect.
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
  }

  /**
   * @param {import('~/mail/actions.js').ActionType} type
   * @param {string[]} ids
   * @param {object} [options]
   * @param {string} [options.destination] Folder id, for `move`.
   * @param {string} [options.destinationName] For the toast.
   * @param {boolean} [options.silent] No toast (opening a message marks it read).
   * @returns {Promise<boolean>} Whether anything happened.
   */
  async function perform(type, ids, { destination, destinationName, silent = false } = {}) {
    if (!ids.length) return false
    const plan = await planAction(db, type, ids, { destination })
    if (plan.problem) {
      toast.show(t(`actions.problem.${plan.problem}`, { action: t(`actions.verb.${type}`) }), {
        type: 'warning',
        icon: 'mdi:alert-outline',
        duration: 4000,
      })
      return false
    }
    if (!plan.groups.length) return false
    const count = plan.groups.reduce((sum, g) => sum + g.rows.length, 0)
    const actionIds = await commitAction(db, plan)
    runner?.poke()

    if (silent) return true
    last = { type, ids: plan.groups.flatMap((g) => g.rows.map((m) => m.id)), actionIds }
    const record = last
    toast.show(t(`actions.done.${type}`, { count, folder: destinationName ?? '' }, count), {
      icon: ICONS[type],
      action: t('actions.undo'),
      onAction: () => undo(record),
    })
    return true
  }

  /**
   * Undo an action (the most recent one by default).
   * @param {object} [record]
   */
  async function undo(record = last) {
    if (!record) return
    if (record === last) last = null
    const inverse = inverseOf(record.type)
    if (inverse) {
      await perform(inverse, record.ids, { silent: true })
      toast.show(t('actions.undone'), { icon: 'mdi:undo' })
      return
    }
    const { undone, tooLate } = await undoActions(db, record.actionIds)
    if (undone) toast.show(t('actions.undone'), { icon: 'mdi:undo' })
    else if (tooLate)
      toast.show(t('actions.tooLate'), { type: 'warning', icon: 'mdi:alert-outline' })
  }

  return { perform, undo, poke: () => runner?.poke() }
}
