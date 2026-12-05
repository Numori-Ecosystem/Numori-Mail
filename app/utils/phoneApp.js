/**
 * The phone apps' counterpart of the desktop's `electronAPI.app` for mailto:
 * links (electron/preload.cjs): the link the app was opened with, and links
 * that arrive while it runs. Android hands them over as VIEW intents
 * (MainActivity turns "send email" SENDTO into one too).
 *
 * The App plugin is imported statically: a Capacitor plugin is a proxy that
 * turns any property into a native call, so resolving a promise with it
 * (`import(…).then((m) => m.App)`) makes the promise call its `then`, which
 * never answers.
 */
import { Capacitor } from '@capacitor/core'
import { App } from '@capacitor/app'

const isMailto = (url) => typeof url === 'string' && /^mailto:/i.test(url) && url.length < 8192

/** `{ takeMailto, onMailto }` on the phones, or null. */
export function phoneAppBridge() {
  if (!Capacitor.isNativePlatform()) return null
  // A link can come both as the launch URL and as an event: take it once.
  let last = null
  const fresh = (url) => {
    if (!isMailto(url) || (last && last.url === url && Date.now() - last.at < 2000)) return false
    last = { url, at: Date.now() }
    return true
  }
  return {
    async takeMailto() {
      const launch = await App.getLaunchUrl().catch(() => null)
      return fresh(launch?.url) ? [launch.url] : []
    },
    onMailto(callback) {
      App.addListener('appUrlOpen', ({ url }) => {
        if (fresh(url)) callback(url)
      })
    },
  }
}

/**
 * A tapped new-mail notification (native/…/Notifier): a
 * `mail.numori.app://open?account=…&message=…` link, which opened the app or
 * arrived while it ran. `callback({ accountId, messageId })`.
 */
export function onNotificationOpen(callback) {
  if (!Capacitor.isNativePlatform()) return
  const handle = (url) => {
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      return
    }
    if (parsed.protocol !== 'mail.numori.app:' || parsed.hostname !== 'open') return
    const accountId = parsed.searchParams.get('account')
    if (accountId) callback({ accountId, messageId: parsed.searchParams.get('message') })
  }
  App.getLaunchUrl()
    .then((launch) => launch?.url && handle(launch.url))
    .catch(() => {})
  App.addListener('appUrlOpen', ({ url }) => handle(url))
}
