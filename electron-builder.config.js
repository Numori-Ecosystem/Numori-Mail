/**
 * Desktop packaging, adapted from numori-notes.
 *
 * The package holds the built page (.output/public) and the main process
 * bundled into one file with the modules it imports, from app/mail and
 * node_modules alike (scripts/bundle-main.mjs, run by `npm run
 * build:desktop`). No node_modules are copied.
 *
 * @type {import('electron-builder').Configuration}
 */
export default {
  appId: 'mail.numori.app',
  productName: 'Numori Mail',
  directories: {
    output: 'dist-electron',
  },
  // The main process is bundled (scripts/bundle-main.mjs), so the package
  // needs no node_modules at all; test/__tests__/packaging.test.js checks
  // the bundle leaves nothing out.
  files: ['.output/public/**/*', 'electron-dist/**/*', 'package.json', '!node_modules/**/*'],
  extraMetadata: { main: 'electron-dist/main.mjs' },
  // Nothing native to rebuild: the bundle is plain JavaScript.
  npmRebuild: false,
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
