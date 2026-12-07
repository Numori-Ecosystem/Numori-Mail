import tailwindcss from '@tailwindcss/vite'
import { readFileSync } from 'node:fs'

/** Version and licence shown in Settings → About, read from package.json. */
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

// https://nuxt.com/docs/api/configuration/nuxt-config
//
// Mirrors numori-notes' configuration, laid out in the Nuxt 4 `app/` directory
// structure that new Numori projects use. The client is a pure SPA: it runs
// inside Electron and Capacitor, and talks to mail servers from the device. The
// Nitro server in this repository only hosts the optional Numori account API
// (sign-in and encrypted account sync) and never sees mail.
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: false },

  // Workaround for https://github.com/nuxt/nuxt/issues/34812
  // Remove the @nuxt/nitro-server duplicate useAppConfig auto-import
  // (safe to remove once the upstream fix lands)
  hooks: {
    'nitro:config'(nitroConfig) {
      const imports = nitroConfig.imports
      if (imports && typeof imports === 'object' && 'imports' in imports && imports.imports) {
        imports.imports = imports.imports.filter(
          (i) =>
            !(
              (i as { name?: string })?.name === 'useAppConfig' &&
              String((i as { from?: string })?.from || '').includes('nitro-server')
            ),
        )
      }
    },
  },

  app: {
    head: {
      title: 'Numori Mail — an email client that is only an email client',
      htmlAttrs: { lang: 'en' },
      meta: [
        {
          name: 'viewport',
          content:
            // Zooming stays allowed (WCAG 1.4.4); main.css keeps fields at
            // 16px on touch screens so iOS does not zoom in on focus by itself.
            'width=device-width, initial-scale=1, viewport-fit=cover',
        },
        {
          name: 'description',
          content:
            'Free, open-source email client for the mailbox you already have. No AI, no tracking, and your accounts synced across devices with end-to-end encryption.',
        },
        { name: 'application-name', content: 'Numori Mail' },
        { name: 'theme-color', content: '#ffffff' },
      ],
      link: [
        { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
        { rel: 'icon', type: 'image/x-icon', href: '/favicon.ico' },
      ],
    },
  },

  modules: [
    '@vueuse/nuxt',
    '@nuxt/icon',
    '@nuxt/fonts',
    '@nuxt/eslint',
    '@nuxtjs/i18n',
    '@nuxtjs/color-mode',
    'numori-ui/nuxt',
  ],

  // Tailwind 4 is wired as a Vite plugin below (not the Nuxt Tailwind module),
  // so numori-ui's own `tailwind` option stays off and we own the CSS entry.
  css: ['~/assets/css/main.css'],

  // @nuxt/fonts loads only weight 400 unless told otherwise, and the browser
  // then fakes bold, faintly. These are the weights the interface and the
  // composer's bold text use. The files are downloaded at build time and
  // served by the app, never fetched from a font CDN at runtime.
  fonts: {
    defaults: {
      weights: [400, 500, 600, 700],
    },
  },

  numoriUi: {
    prefix: 'Ui',
    // Delegate icon rendering to @nuxt/icon: the app bundles its full MDI set
    // locally for offline use, so UiIcon renders through the same pipeline
    // rather than numori-ui's small built-in subset.
    icons: {
      component: 'Icon',
    },
  },

  icon: {
    // Bundle every icon into the app — no network requests at runtime. A mail
    // client that phones an icon API would leak the user's IP on every launch.
    provider: 'server',
    serverBundle: 'local',
    clientBundle: {
      scan: true,
      includeCustomCollections: true,
      // Every MDI icon the app (and numori-ui's own components) uses, listed
      // explicitly so it is embedded even when the scanner misses a dynamic name.
      icons: [
        'mdi:account',
        'mdi:account-alert-outline',
        'mdi:account-check-outline',
        'mdi:account-circle-outline',
        'mdi:account-key-outline',
        'mdi:account-multiple-outline',
        'mdi:account-outline',
        'mdi:account-plus-outline',
        'mdi:account-remove-outline',
        'mdi:alert-circle-outline',
        'mdi:alert-decagram-outline',
        'mdi:alert-octagon-outline',
        'mdi:alert-outline',
        'mdi:archive-outline',
        'mdi:arrow-collapse',
        'mdi:arrow-down',
        'mdi:arrow-expand',
        'mdi:arrow-left',
        'mdi:bell-off-outline',
        'mdi:bell-outline',
        'mdi:block-helper',
        'mdi:bridge',
        'mdi:broom',
        'mdi:calendar-outline',
        'mdi:card-account-details-outline',
        'mdi:card-account-mail-outline',
        'mdi:cellphone',
        'mdi:certificate-outline',
        'mdi:check',
        'mdi:check-circle',
        'mdi:check-circle-outline',
        'mdi:check-decagram-outline',
        'mdi:chevron-down',
        'mdi:chevron-left',
        'mdi:chevron-right',
        'mdi:chevron-up',
        'mdi:clock-outline',
        'mdi:close',
        'mdi:close-circle',
        'mdi:cloud-alert-outline',
        'mdi:cloud-check-outline',
        'mdi:cloud-off-outline',
        'mdi:cloud-search-outline',
        'mdi:cog-outline',
        'mdi:content-copy',
        'mdi:content-save-outline',
        'mdi:database-remove-outline',
        'mdi:decagram-outline',
        'mdi:delete-forever-outline',
        'mdi:delete-outline',
        'mdi:dots-horizontal',
        'mdi:download',
        'mdi:email-alert-outline',
        'mdi:email-arrow-right-outline',
        'mdi:email-check-outline',
        'mdi:email-mark-as-unread',
        'mdi:email-open-outline',
        'mdi:email-outline',
        'mdi:email-plus-outline',
        'mdi:export-variant',
        'mdi:eye-off-outline',
        'mdi:eye-outline',
        'mdi:file-certificate-outline',
        'mdi:file-document-outline',
        'mdi:file-image-outline',
        'mdi:file-key-outline',
        'mdi:file-outline',
        'mdi:file-pdf-box',
        'mdi:file-table-outline',
        'mdi:file-word-outline',
        'mdi:flag',
        'mdi:flag-outline',
        'mdi:flask-outline',
        'mdi:folder-move-outline',
        'mdi:folder-outline',
        'mdi:folder-zip-outline',
        'mdi:format-bold',
        'mdi:format-clear',
        'mdi:format-italic',
        'mdi:format-list-bulleted',
        'mdi:format-list-numbered',
        'mdi:format-quote-open',
        'mdi:format-strikethrough',
        'mdi:format-underline',
        'mdi:image-off-outline',
        'mdi:image-outline',
        'mdi:inbox',
        'mdi:inbox-arrow-down-outline',
        'mdi:inbox-multiple-outline',
        'mdi:inbox-outline',
        'mdi:information-outline',
        'mdi:key-alert-outline',
        'mdi:key-arrow-right',
        'mdi:key-outline',
        'mdi:key-plus',
        'mdi:key-remove',
        'mdi:keyboard-outline',
        'mdi:lifebuoy',
        'mdi:link-variant',
        'mdi:loading',
        'mdi:lock-alert-outline',
        'mdi:lock-open-variant-outline',
        'mdi:lock-outline',
        'mdi:logout',
        'mdi:magnify',
        'mdi:menu',
        'mdi:minus',
        'mdi:minus-circle-outline',
        'mdi:monitor',
        'mdi:open-in-new',
        'mdi:paperclip',
        'mdi:pencil-outline',
        'mdi:plus',
        'mdi:refresh',
        'mdi:reply',
        'mdi:reply-all',
        'mdi:send',
        'mdi:send-check-outline',
        'mdi:send-clock-outline',
        'mdi:send-outline',
        'mdi:server-network',
        'mdi:share',
        'mdi:share-variant-outline',
        'mdi:shield-alert-outline',
        'mdi:shield-check-outline',
        'mdi:shield-key-outline',
        'mdi:star-outline',
        'mdi:swap-horizontal',
        'mdi:sync',
        'mdi:sync-alert',
        'mdi:theme-light-dark',
        'mdi:timer-outline',
        'mdi:tray-arrow-up',
        'mdi:tune-variant',
        'mdi:undo',
        'mdi:weather-night',
        'mdi:weather-sunny',
        'mdi:wifi-off',
      ],
    },
  },

  colorMode: {
    classSuffix: '',
    preference: 'system',
    fallback: 'light',
  },

  i18n: {
    defaultLocale: 'en-GB',
    strategy: 'no_prefix',
    detectBrowserLanguage: {
      useCookie: true,
      cookieKey: 'i18n_redirected',
      redirectOn: 'root',
    },
    locales: [
      {
        code: 'en-GB',
        language: 'en-GB',
        name: 'English (UK)',
        dir: 'ltr',
        file: 'en-GB.json',
      },
    ],
  },

  nitro: {
    prerender: {
      routes: ['/'],
    },
  },

  runtimeConfig: {
    appVersion: pkg.version,
    public: {
      appVersion: pkg.version,
      appLicence: pkg.license,
      // Baked at build time — logged on boot so you can confirm which build is
      // actually live.
      buildTime: new Date().toISOString(),
      // Base URL of the Numori account API. Empty in development (same origin);
      // REQUIRED for Electron and Capacitor builds, whose app:// and capacitor://
      // origins have no server behind them.
      apiBase: process.env.NUXT_PUBLIC_API_BASE || '',
      // The phone apps' OAuth client IDs (public, not secrets; see
      // app/mail/transports/phoneOAuth.js). The desktop reads its own in the
      // main process (electron/mail/oauth/providers.js).
      oauth: {
        microsoft: process.env.NUMORI_MICROSOFT_CLIENT_ID || '',
        googleIos: process.env.NUMORI_GOOGLE_IOS_CLIENT_ID || '',
      },
    },
  },

  vite: {
    plugins: [tailwindcss()],
    optimizeDeps: {
      include: ['dexie', 'tailwind-merge'],
    },
    define: {
      __APP_VERSION__: JSON.stringify(process.env.npm_package_version || '0.0.0'),
    },
    build: {
      sourcemap: false,
    },
  },

  ssr: false, // Pure client-side SPA
})
