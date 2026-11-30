/**
 * Mail providers the app knows without asking anyone.
 *
 * Looking an address up here sends nothing over the network, so for the
 * common providers the domain is never revealed to a third party (Thunderbird's
 * online ISPDB, for instance). Custom domains hosted by one of these providers
 * are recognised by their MX records (see discover.js).
 *
 * Settings are as the providers publish them. They are still tested before an
 * account is saved, so a provider that changes its servers fails visibly at
 * setup, not silently later.
 *
 * `auth`:
 *   'password'     — the normal account password works;
 *   'appPassword'  — the provider requires an app password (a guide is shown);
 *   'oauth'        — only the provider's own sign-in works (the `oauth`
 *                    field says which; electron/mail/oauth). A provider with
 *                    another `auth` and an `oauth` field offers both, as Gmail
 *                    does (Google sign-in is on the paid plan);
 *   'bridge'       — mail is reached through the provider's local bridge app;
 *   'unsupported'  — the provider offers no standard access at all.
 *
 * `username`: 'address' (the full address) or 'localPart' (before the @).
 */

/** @typedef {{ host: string, port: number, security: 'tls' | 'starttls' | 'none', username?: 'address' | 'localPart' }} ServerTemplate */

/**
 * @typedef {object} Provider
 * @property {string} id
 * @property {string} name
 * @property {string[]} domains
 * @property {string[]} [mx] MX host suffixes that identify the provider.
 * @property {ServerTemplate} [incoming] IMAP.
 * @property {ServerTemplate} [outgoing] SMTP submission.
 * @property {'password' | 'appPassword' | 'oauth' | 'bridge' | 'unsupported'} auth
 * @property {string} [oauth] Which sign-in, when `auth` is 'oauth' or it is an option.
 * @property {string} [guide] Where to create an app password, or read more.
 * @property {boolean} [enableImap] IMAP must be switched on in the provider's settings first.
 * @property {boolean} [savesSent] The provider files sent mail itself; do not append a copy.
 */

/** @type {Provider[]} */
export const PROVIDERS = [
  {
    id: 'gmail',
    name: 'Gmail',
    domains: ['gmail.com', 'googlemail.com'],
    mx: ['google.com', 'googlemail.com'],
    incoming: { host: 'imap.gmail.com', port: 993, security: 'tls' },
    outgoing: { host: 'smtp.gmail.com', port: 465, security: 'tls' },
    auth: 'appPassword',
    oauth: 'google',
    guide: 'https://myaccount.google.com/apppasswords',
    savesSent: true,
  },
  {
    id: 'icloud',
    name: 'iCloud Mail',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    mx: ['mail.icloud.com'],
    incoming: { host: 'imap.mail.me.com', port: 993, security: 'tls', username: 'localPart' },
    outgoing: { host: 'smtp.mail.me.com', port: 587, security: 'starttls' },
    auth: 'appPassword',
    guide: 'https://account.apple.com/account/manage',
  },
  {
    id: 'yahoo',
    name: 'Yahoo Mail',
    domains: [
      'yahoo.com',
      'yahoo.co.uk',
      'yahoo.fr',
      'yahoo.de',
      'yahoo.es',
      'yahoo.it',
      'yahoo.ca',
      'yahoo.com.au',
      'yahoo.co.jp',
      'ymail.com',
      'rocketmail.com',
    ],
    mx: ['yahoodns.net'],
    incoming: { host: 'imap.mail.yahoo.com', port: 993, security: 'tls' },
    outgoing: { host: 'smtp.mail.yahoo.com', port: 465, security: 'tls' },
    auth: 'appPassword',
    guide: 'https://login.yahoo.com/account/security',
  },
  {
    id: 'aol',
    name: 'AOL Mail',
    domains: ['aol.com', 'aim.com'],
    incoming: { host: 'imap.aol.com', port: 993, security: 'tls' },
    outgoing: { host: 'smtp.aol.com', port: 465, security: 'tls' },
    auth: 'appPassword',
    guide: 'https://login.aol.com/account/security',
  },
  {
    id: 'outlook',
    name: 'Outlook.com',
    domains: [
      'outlook.com',
      'hotmail.com',
      'hotmail.co.uk',
      'hotmail.fr',
      'hotmail.de',
      'hotmail.it',
      'hotmail.es',
      'live.com',
      'live.co.uk',
      'live.fr',
      'msn.com',
      'passport.com',
    ],
    incoming: { host: 'outlook.office365.com', port: 993, security: 'tls' },
    outgoing: { host: 'smtp-mail.outlook.com', port: 587, security: 'starttls' },
    // Microsoft ended password sign-in for IMAP on 16 September 2024.
    auth: 'oauth',
    oauth: 'microsoft',
  },
  {
    id: 'microsoft365',
    name: 'Microsoft 365',
    domains: [],
    mx: ['mail.protection.outlook.com'],
    incoming: { host: 'outlook.office365.com', port: 993, security: 'tls' },
    outgoing: { host: 'smtp.office365.com', port: 587, security: 'starttls' },
    auth: 'oauth',
    oauth: 'microsoft',
  },
  {
    id: 'fastmail',
    name: 'Fastmail',
    domains: [
      'fastmail.com',
      'fastmail.fm',
      'fastmail.net',
      'fastmail.org',
      'fastmail.de',
      'fastmail.uk',
      'sent.com',
      'messagingengine.com',
    ],
    mx: ['messagingengine.com'],
    incoming: { host: 'imap.fastmail.com', port: 993, security: 'tls' },
    outgoing: { host: 'smtp.fastmail.com', port: 465, security: 'tls' },
    auth: 'appPassword',
    guide: 'https://app.fastmail.com/settings/security/apps',
  },
  {
    id: 'proton',
    name: 'Proton Mail',
    domains: ['proton.me', 'protonmail.com', 'protonmail.ch', 'pm.me'],
    mx: ['protonmail.ch'],
    // Through Proton Mail Bridge, which runs on this computer.
    incoming: { host: '127.0.0.1', port: 1143, security: 'starttls' },
    outgoing: { host: '127.0.0.1', port: 1025, security: 'starttls' },
    auth: 'bridge',
    guide: 'https://proton.me/mail/bridge',
  },
  {
    id: 'tuta',
    name: 'Tuta',
    domains: ['tuta.com', 'tuta.io', 'tutanota.com', 'tutanota.de', 'tutamail.com', 'keemail.me'],
    mx: ['tutanota.de'],
    auth: 'unsupported',
  },
  {
    id: 'zoho',
    name: 'Zoho Mail',
    domains: ['zoho.com', 'zohomail.com'],
    mx: ['zoho.com'],
    incoming: { host: 'imap.zoho.com', port: 993, security: 'tls' },
    outgoing: { host: 'smtp.zoho.com', port: 465, security: 'tls' },
    auth: 'password',
    guide: 'https://accounts.zoho.com/home#security/app_password',
    enableImap: true,
  },
  {
    id: 'zoho-eu',
    name: 'Zoho Mail (EU)',
    domains: ['zohomail.eu'],
    mx: ['zoho.eu'],
    incoming: { host: 'imap.zoho.eu', port: 993, security: 'tls' },
    outgoing: { host: 'smtp.zoho.eu', port: 465, security: 'tls' },
    auth: 'password',
    guide: 'https://accounts.zoho.eu/home#security/app_password',
    enableImap: true,
  },
  {
    id: 'gmx-com',
    name: 'GMX',
    domains: ['gmx.com', 'gmx.us', 'gmx.co.uk', 'gmx.fr', 'gmx.es'],
    incoming: { host: 'imap.gmx.com', port: 993, security: 'tls' },
    outgoing: { host: 'mail.gmx.com', port: 587, security: 'starttls' },
    auth: 'password',
    enableImap: true,
  },
  {
    id: 'gmx-net',
    name: 'GMX',
    domains: ['gmx.net', 'gmx.de', 'gmx.at', 'gmx.ch'],
    incoming: { host: 'imap.gmx.net', port: 993, security: 'tls' },
    outgoing: { host: 'mail.gmx.net', port: 587, security: 'starttls' },
    auth: 'password',
    enableImap: true,
  },
  {
    id: 'webde',
    name: 'WEB.DE',
    domains: ['web.de'],
    incoming: { host: 'imap.web.de', port: 993, security: 'tls' },
    outgoing: { host: 'smtp.web.de', port: 587, security: 'starttls' },
    auth: 'password',
    enableImap: true,
  },
  {
    id: 'mailbox-org',
    name: 'mailbox.org',
    domains: ['mailbox.org'],
    mx: ['mailbox.org'],
    incoming: { host: 'imap.mailbox.org', port: 993, security: 'tls' },
    outgoing: { host: 'smtp.mailbox.org', port: 465, security: 'tls' },
    auth: 'password',
  },
  {
    id: 'posteo',
    name: 'Posteo',
    domains: [
      'posteo.de',
      'posteo.net',
      'posteo.eu',
      'posteo.at',
      'posteo.ch',
      'posteo.org',
      'posteo.uk',
      'posteo.us',
      'posteo.com',
      'posteo.be',
      'posteo.nl',
    ],
    incoming: { host: 'posteo.de', port: 993, security: 'tls' },
    outgoing: { host: 'posteo.de', port: 465, security: 'tls' },
    auth: 'password',
  },
  {
    id: 'yandex',
    name: 'Yandex Mail',
    domains: ['yandex.com', 'yandex.ru', 'ya.ru', 'yandex.by', 'yandex.kz', 'yandex.ua'],
    mx: ['yandex.net', 'yandex.ru'],
    incoming: { host: 'imap.yandex.com', port: 993, security: 'tls' },
    outgoing: { host: 'smtp.yandex.com', port: 465, security: 'tls' },
    auth: 'appPassword',
    guide: 'https://id.yandex.com/security/app-passwords',
  },
  {
    id: 'mailru',
    name: 'Mail.ru',
    domains: ['mail.ru', 'inbox.ru', 'list.ru', 'bk.ru', 'internet.ru'],
    incoming: { host: 'imap.mail.ru', port: 993, security: 'tls' },
    outgoing: { host: 'smtp.mail.ru', port: 465, security: 'tls' },
    auth: 'appPassword',
    guide: 'https://account.mail.ru/user/2-step-auth/passwords',
  },
  {
    id: 'disroot',
    name: 'Disroot',
    domains: ['disroot.org'],
    incoming: { host: 'disroot.org', port: 993, security: 'tls' },
    outgoing: { host: 'disroot.org', port: 465, security: 'tls' },
    auth: 'password',
  },
  {
    id: 'riseup',
    name: 'Riseup',
    domains: ['riseup.net'],
    incoming: { host: 'mail.riseup.net', port: 993, security: 'tls' },
    outgoing: { host: 'mail.riseup.net', port: 465, security: 'tls' },
    auth: 'password',
  },
  {
    id: 'comcast',
    name: 'Xfinity Connect',
    domains: ['comcast.net'],
    incoming: { host: 'imap.comcast.net', port: 993, security: 'tls' },
    outgoing: { host: 'smtp.comcast.net', port: 587, security: 'starttls' },
    auth: 'password',
  },
]

const byDomain = new Map()
for (const provider of PROVIDERS)
  for (const domain of provider.domains) byDomain.set(domain, provider)

/** The provider for an address's domain, if it is one of the above. */
export const providerForDomain = (domain) =>
  byDomain.get(String(domain ?? '').toLowerCase()) ?? null

/**
 * The provider whose servers receive a custom domain's mail, judged by its MX
 * hosts (lower case, without the trailing dot).
 *
 * @param {string[]} exchanges
 */
export function providerForMx(exchanges) {
  for (const exchange of exchanges) {
    const host = exchange.toLowerCase().replace(/\.$/, '')
    for (const provider of PROVIDERS) {
      if (provider.mx?.some((suffix) => host === suffix || host.endsWith(`.${suffix}`)))
        return provider
    }
  }
  return null
}
