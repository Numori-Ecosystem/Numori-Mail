/**
 * Desktop packaging, adapted from numori-notes.
 *
 * `files` includes the shared mail modules under app/mail, because the main
 * process imports the error codes, the flag helpers and the preview builder
 * from there rather than keeping second copies, and runs the JMAP transport,
 * which is shared with the phone apps.
 *
 * @type {import('electron-builder').Configuration}
 */
export default {
  appId: 'mail.numori.app',
  productName: 'Numori Mail',
  directories: {
    output: 'dist-electron',
  },
  files: [
    '.output/public/**/*',
    'electron/**/*',
    '!electron/**/__tests__/**',
    // Every app/ module the main process imports; test/__tests__/packaging.test.js
    // fails when one is missing.
    'app/mail/errors.js',
    'app/mail/transport.js',
    'app/mail/mime/envelope.js',
    'app/mail/oauth/providers.js',
    'app/mail/pgp/wkd.js',
    'app/mail/setup/discover.js',
    'app/mail/setup/providers.js',
    'app/mail/setup/signInTest.js',
    'app/mail/transports/jmap.js',
    'app/mail/transports/ews/*.js',
    'package.json',
  ],
  protocols: [{ name: 'Email', schemes: ['mailto'] }],
  icon: 'icons/icon.png',
  mac: {
    category: 'public.app-category.productivity',
    icon: 'icons/icon.icns',
    target: ['dmg', 'zip'],
  },
  win: {
    icon: 'icons/icon.ico',
    target: ['nsis', 'portable'],
  },
  linux: {
    icon: 'icons',
    target: ['rpm', 'AppImage'],
    category: 'Network;Email',
  },
  flatpak: {
    runtime: 'org.freedesktop.Platform',
    runtimeVersion: '25.08',
    sdk: 'org.freedesktop.Sdk',
    base: 'org.electronjs.Electron2.BaseApp',
    baseVersion: '25.08',
  },
}
