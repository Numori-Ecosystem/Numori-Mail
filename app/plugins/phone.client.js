/**
 * The phone apps' host behaviour (Capacitor), where a browser or Electron
 * would have their own:
 *
 * - The Android back button (and gesture) closes the topmost overlay, or the
 *   reader, or the side drawer (useBackButton, as numori-ui's overlays
 *   register there); with nothing to close it sends the app to the
 *   background, as Android apps do, rather than quitting.
 * - Coming back to the app checks every account's server at once: a phone
 *   drops idle connections in the background without telling anyone, so new
 *   mail would otherwise wait for the next scheduled refresh.
 * - The status bar's icons follow the app's theme, not the system's.
 */
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core'
import { App } from '@capacitor/app'

export default defineNuxtPlugin(() => {
  if (!Capacitor.isNativePlatform()) return

  const { invoke } = useBackButton()
  App.addListener('backButton', () => {
    if (!invoke()) App.minimizeApp()
  })

  const sync = useSyncEngine()
  App.addListener('resume', () => {
    sync.refresh()
  })

  const colorMode = useColorMode()
  watch(
    () => colorMode.value,
    (mode) => {
      SystemBars.setStyle({
        style: mode === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
      }).catch(() => {})
    },
    { immediate: true },
  )
})
