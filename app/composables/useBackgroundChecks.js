/**
 * The phones' check for new mail while the app is closed: what the native
 * side (Android WorkManager, iOS background app refresh) is given to check,
 * and what it hands back.
 *
 * The snapshot names each IMAP account to check (JMAP and Exchange are
 * checked only while the app runs), with what signing in needs, where its
 * inbox stood, and the notification settings and words; the native side keeps
 * it encrypted (Android Keystore, iOS Keychain), out of the WebView. It is
 * written when the app goes to the background and when the accounts or the
 * settings change. Turning notifications off removes it.
 *
 * Back from the native side: refresh tokens a provider rotated during a
 * check, stored with their accounts.
 */
import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import db, { folderKey } from '~/db.js'
import { storeCredentials } from '~/mail/credentials.js'
import { ownAddresses } from '~/mail/compose.js'
import { mailCorePlugin } from '~/mail/transports/capacitor.js'
import { platformMail } from '~/mail/transports/index.js'

let started = false

/** An IMAP account as the core's `open` takes it (ipc.js configOf, plus provider settings). */
async function configOf(account) {
  const server = (s) =>
    s && {
      host: s.host,
      port: Number(s.port),
      security: s.security,
      username: s.username,
      trustedCertificate: s.trustedCertificate || undefined,
    }
  return {
    protocol: 'imap',
    incoming: server(account.incoming),
    outgoing: null,
    auth: await platformMail().completeAuth(
      account.auth?.method === 'oauth2'
        ? { ...account.auth }
        : { method: 'password', password: account.auth?.password ?? '' },
    ),
  }
}

/**
 * @param {object} options
 * @param {object[]} options.accounts
 * @param {{ enabled: boolean, preview: boolean, muted: string[] }} options.settings
 * @param {(key: string, values?: object, count?: number) => string} options.t
 * @returns {Promise<object | null>} Null when there is nothing to check.
 */
export async function backgroundSnapshot({ accounts, settings, t }) {
  if (!settings.enabled) return null
  const list = []
  for (const account of accounts) {
    if (account.protocol !== 'imap' || account.disabled || settings.muted.includes(account.id))
      continue
    const inbox = await db.folders
      .where('accountId')
      .equals(account.id)
      .filter((f) => f.role === 'inbox')
      .first()
    if (!inbox) continue
    list.push({
      id: account.id,
      name: account.name,
      folderId: folderKey(account.id, inbox.path),
      own: [...ownAddresses(account)],
      config: await configOf(account),
      state: {
        path: inbox.path,
        uidValidity: inbox.uidValidity ?? undefined,
        uidNext: inbox.uidNext ?? undefined,
      },
    })
  }
  if (!list.length) return null
  return {
    preview: settings.preview,
    multiple: accounts.length > 1,
    strings: {
      newMailOne: t('notifications.newMail', { count: 1 }, 1),
      newMailMany: t('notifications.newMail', { count: '{count}' }, 2),
      noSubject: t('list.noSubject'),
      unknownSender: t('list.unknownSender'),
      channel: t('notifications.channel'),
    },
    accounts: list,
  }
}

export const useBackgroundChecks = () => {
  /**
   * @param {object} options
   * @param {import('vue').Ref<object[]>} options.accounts
   */
  function start({ accounts }) {
    if (
      started ||
      !import.meta.client ||
      !Capacitor.isNativePlatform() ||
      !platformMail()?.completeAuth
    )
      return
    started = true
    const plugin = mailCorePlugin()
    const { t } = useNuxtApp().$i18n
    const { enabled, preview, muted } = useNotifications()

    const write = async () => {
      try {
        const snapshot = await backgroundSnapshot({
          accounts: accounts.value,
          settings: { enabled: enabled.value, preview: preview.value, muted: muted.value },
          t,
        })
        await plugin.setBackgroundChecks({ snapshot: snapshot ? JSON.stringify(snapshot) : null })
      } catch (error) {
        console.warn('[background]', error)
      }
    }
    const take = async () => {
      try {
        const { updates } = await plugin.takeBackgroundUpdates()
        for (const { accountId, auth } of JSON.parse(updates ?? '{}').credentials ?? [])
          await storeCredentials(accountId, auth)
      } catch (error) {
        console.warn('[background]', error)
      }
    }

    take()
    App.addListener('pause', write)
    App.addListener('resume', take)
    watchDebounced([accounts, enabled, preview, muted], write, {
      debounce: 2000,
      deep: true,
      immediate: true,
    })
  }

  return { start }
}
