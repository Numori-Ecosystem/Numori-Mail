import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'mail.numori.app',
  appName: 'Numori Mail',
  webDir: '.output/public',
  // Capacitor logs every plugin call with its arguments in debug builds,
  // which here are account settings with passwords, and message bytes.
  loggingBehavior: 'none',
}

export default config
