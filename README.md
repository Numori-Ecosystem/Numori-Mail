# Numori Mail

An email client that is only an email client. Numori Mail works with the
mailbox you already have — any IMAP, POP3, SMTP or JMAP account, and
on-premises Exchange — with no assistant offering to write your replies and no
engine reading your post.

Part of the [Numori ecosystem](https://numori.app). Licensed under the
[AGPL-3.0](./LICENSE).

## What it does

- **Every mailbox you have, together or apart.** Read each account on its own,
  or all of them in one unified inbox.
- **Configure once, sign in anywhere.** An optional Numori account stores your
  mailbox settings and credentials end-to-end encrypted. Sign in on another
  device and every account is already set up. Numori cannot read them.
- **Nothing reads your mail.** Messages travel between this device and your mail
  server. Numori's servers never see them.
- **Your mail, yours to take.** Save any message as an .eml file, or a whole
  folder as an mbox (Settings → Export), exactly as the server has it, for
  Thunderbird, Apple Mail or any other mail program.
- **Notifications from the device.** New mail is noticed by the app itself (and
  on phones, by a background check while the app is closed), not pushed
  through a server. They can leave out the sender and subject for lock screens.
  On phones the background check covers IMAP accounts; JMAP and Exchange
  notify while the app runs.

- **OpenPGP.** Sign and encrypt with PGP/MIME, read signed and encrypted
  mail (also the older inline form), with keys made or imported on the
  device. Recipients' keys come from Autocrypt headers, Web Key Directory, or
  keys.openpgp.org if you allow it. Works with GnuPG, Thunderbird and other
  OpenPGP programs. See [OpenPGP](#openpgp) below.
- **S/MIME.** Sign and encrypt with the certificate your authority gave you
  (imported from a .p12 or .pfx file), read signed and encrypted S/MIME mail
  from Outlook, Apple Mail and Thunderbird, and encrypt to anyone whose
  signed message you have opened. See [S/MIME](#smime) below.

### Platforms

macOS, Windows and Linux (Electron), Android and iOS (Capacitor). There is
deliberately no web build: a browser cannot open the connections mail
protocols need, so a web version would require our servers to relay your mail.

### Protocols

| Protocol            | Status                                                           |
| ------------------- | ---------------------------------------------------------------- |
| IMAP, SMTP          | Desktop and phones (on phones, through the Rust mail core).      |
| POP3                | Desktop and phones (on phones, through the Rust mail core).      |
| JMAP                | Desktop and phones (on phones, over the mail core's HTTPS).      |
| Exchange (EWS)      | Desktop and phones, for on-premises Exchange Server.             |
| Exchange ActiveSync | Not yet — it needs a Microsoft licence. We plan to add it later. |

Microsoft 365 and Outlook.com accounts connect over IMAP and SMTP with
Microsoft sign-in (OAuth). Microsoft switched EWS off in Exchange Online on
1 October 2026.

### Signing in with Google or Microsoft

Accounts at Microsoft (Outlook.com, Microsoft 365) sign in on Microsoft's own
page, in the browser; Gmail can too. The app uses the authorization code flow
with PKCE and a one-time loopback redirect (RFC 8252), keeps only the refresh
token with the account (encrypted when synced to other devices), and makes
access tokens in memory when it connects.

On the phones the provider's page opens in the system's sign-in browser
(ASWebAuthenticationSession on iOS, a Custom Tab on Android) and redirects
back to the app's own scheme, `mail.numori.app`. The code is exchanged by
the Rust mail core, which keeps the access tokens, as the desktop's main
process does. Google does not allow app redirects for Android clients, so
Google sign-in is on iOS and the desktop for now; on Android, Gmail uses
an app password. We plan to add it there too. A Google account signed in
on the desktop has to sign in again on an iPhone (the desktop's Google
client has a secret the phones don't carry); Microsoft accounts move
between devices as they are.

Google sign-in is on the paid plan only: Google requires a yearly security
assessment (CASA) of apps that read Gmail this way, which Numori pays for. We
aim to make it free as well. Gmail works on every plan with an app password.

The OAuth client IDs are Numori's, registered with Google and Microsoft. They
are read from `NUMORI_GOOGLE_CLIENT_ID`, `NUMORI_GOOGLE_CLIENT_SECRET` and
`NUMORI_MICROSOFT_CLIENT_ID` in the environment Electron starts in, and baked
into the desktop build by `npm run build:desktop`. A build without them does
not offer that sign-in. Forks register their own.

The phone apps take theirs from the environment `nuxt generate` runs in
(`npm run build:phones`): `NUMORI_MICROSOFT_CLIENT_ID`, the same Entra app
with the redirect `mail.numori.app://oauth2redirect` added under "Mobile and
desktop applications", and `NUMORI_GOOGLE_IOS_CLIENT_ID`, Google's iOS
client for the bundle ID `mail.numori.app` (redirect
`mail.numori.app:/oauth2redirect`).

To try the whole flow without either, start the app with
`NUMORI_DEV_OAUTH=stalwart`: addresses at `example.org` then sign in through
the development Stalwart's own OAuth server, on its sign-in page. In a
debug build of the phone apps, set `localStorage['numori-dev-oauth'] =
'stalwart'` (from the WebView's developer tools) for the same; release
builds ignore it.

POP3 reaches only the inbox, so a POP3 account has one folder; read and
flagged marks are kept on the device (the server has nowhere to store them),
and there is no Archive, Junk or moving. Mail stays on the server until you
delete it. Choose IMAP when your provider offers both.

Exchange accounts use Exchange Web Services: the EWS address is found from
the email address and password (Autodiscover), or entered by hand. Sign-in
is NTLM (bound to the TLS connection, as Exchange's Extended Protection
requires) or Basic, whichever the server asks for; Kerberos is not
supported. The server sends the mail and files the sent copy, Outlook's
flags and "replied" marks are kept, and new mail arrives by push. Exchange
writes messages out again from its own format when they are downloaded, so
the bytes may differ from what was sent. Microsoft 365 accounts cannot use
EWS any more.

JMAP needs one `https://` address (often ending in `/.well-known/jmap`)
instead of two servers, and sends without SMTP; the server files the sent
copy itself. New mail arrives by push. The wizard picks JMAP when the domain
announces it in DNS (`_jmap._tcp`), and offers it as a choice when it only
answers at `/.well-known/jmap`. Sign-in is with a password; servers that
want an API token (Fastmail) connect over IMAP for now.

## Prerequisites

Releasing (the account server, Microsoft and Google sign-in, signing, the
stores) is in [SETUP.md](SETUP.md).

- Node.js >= 22.5.0
- Docker, for the development database and mail server
- Rust 1.98 or later, only to build the phone apps' mail core
  ([mail-core/README.md](mail-core/README.md))

## Getting started

```bash
npm install
cp .env.example .env
npm run dev:db       # PostgreSQL on 5433, Stalwart mail server (see below)
npm run dev          # http://localhost:3000
```

### Development mail server

`docker-compose.dev.yml` runs [Stalwart](https://stalw.art), which speaks
IMAP, POP3, SMTP and JMAP. It starts unconfigured; configure it once:

```bash
npm run dev:mail:setup
```

That creates `alex@example.org` (password `numori-dev-alex`, seeded with
sample mail) and `sam@example.org` (`numori-dev-sam`), plus the users the
contract tests empty on every run. Ports are offset by 10000: IMAP 10993,
SMTP 10465, POP3 10995, JMAP `https://127.0.0.1:10443/.well-known/jmap` (all
TLS with a self-signed certificate), and the management API on
`http://127.0.0.1:18080`. The setup also stops Stalwart banning the host
after the tests' deliberate wrong passwords, and raises its rate limits.

STARTTLS is offered too, on IMAP 10143 and submission 10587.

### Development Exchange server (optional)

For the Exchange (EWS) transport, `docker-compose.exchange.yml` runs
[Gromox](https://grommunio.com), grommunio's open-source Exchange-compatible
server, built from grommunio's Debian packages (`dev/gromox`). It is large,
so it is separate from `dev:db`:

```bash
npm run dev:exchange       # first start builds the image and takes a minute
npm run dev:exchange:stop
```

EWS is at `https://127.0.0.1:11443/EWS/Exchange.asmx` (self-signed
certificate), with users `ana@example.net` / `numori-dev-ana` and
`ben@example.net` / `numori-dev-ben`, plus two the contract tests empty.
The server delivers mail locally only: messages to other domains are refused.
Gromox signs in with Basic; NTLM is tested against Microsoft's protocol test
vectors and a small NTLM server in the test suite.

### Numori account (optional)

The dev server also runs the account API (`server/`, the same API as Numori
Notes and Numori Clips) against the PostgreSQL in `docker-compose.dev.yml`;
the tables are created on start. Without `SMTP_HOST` in `.env`, verification
and recovery codes are printed in the server log instead of emailed.

Accounts start on the free plan. Until billing exists, set a plan by hand:

```bash
node scripts/set-plan.mjs someone@example.com paid   # or: free
```

The only difference is Google sign-in (see `server/utils/entitlements.js`).

### Desktop app

Start the web dev server, then Electron pointed at it in a second terminal:

```bash
npm run dev:desktop
```

In development the empty state and the sidebar offer "Load sample mailboxes"
(mock servers, any platform) and, in the desktop app, "Add the development
Stalwart account" (a real IMAP account on the local server, with its
certificate pinned).

### Phone apps

The Android and iOS projects (`android/`, `ios/`) are Capacitor's. Numori
Mail's own native code is the plugin package in `native/` (installed as
`numori-mail-native`), which wraps the Rust mail core. Building it needs
rustup with the phone targets, and for Android cargo-ndk and the NDK (see
[mail-core/README.md](mail-core/README.md)).

```bash
npm run build:phones   # the core for Android and iOS, the SPA, cap sync
npm run open:android   # then build and run from Android Studio
npm run open:ios       # or from Xcode
```

On the Android emulator the host's development Stalwart is at `10.0.2.2`;
the iOS simulator reaches it at `127.0.0.1`.

### Working on numori-ui at the same time

```bash
# in ../numori-ui
npm link
# in this repository
npm link numori-ui
```

## Scripts

| Script                  | What it does                           |
| ----------------------- | -------------------------------------- |
| `npm run dev`           | Dev server on `0.0.0.0:3000`           |
| `npm run dev:db`        | Start PostgreSQL and Stalwart          |
| `npm run dev:db:stop`   | Stop them                              |
| `npm run build`         | Build the SPA and the account API      |
| `npm run generate`      | Static SPA build (`.output/public`)    |
| `npm run lint`          | ESLint, zero warnings tolerated        |
| `npm run format`        | Prettier over everything except `.vue` |
| `npm test`              | Vitest                                 |
| `npm run core`          | Build the Rust mail core and bindings  |
| `npm run core:test`     | The mail core's unit tests             |
| `npm run build:phones`  | Core for Android and iOS, SPA, sync    |
| `npm run build:desktop` | SPA, main-process bundle, packages     |
| `npm run a11y`          | axe-core audit (needs the dev server)  |
| `npm run smime:roots`   | Refresh Mozilla's S/MIME roots         |

## Project structure

```
app/                  Nuxt 4 source directory (the client SPA)
├── assets/css/       main.css — Tailwind, numori-ui tokens
├── components/       Vue components, auto-imported
├── composables/      useX() state modules (no Pinia)
├── pages/            index.vue — the whole application shell
└── utils/            framework-agnostic modules
i18n/locales/         en-GB.json
server/               Nitro: the optional Numori account API
electron/             The desktop app's main process
mail-core/            The Rust mail core for the phone apps
native/               The phone apps' Capacitor plugin (Kotlin, Swift)
android/, ios/        Capacitor's native projects
test/                 Vitest setup and project-level tests
```

## Architecture

```
app/mail/
├── transport.js        The MailTransport contract every protocol implements
├── errors.js           MailError and its codes
├── sync.js             One account's folders and messages → the local cache
├── engine.js           A runner per account: connect, sync, IDLE, reconnect
├── mime/               Building and parsing messages (shared by every platform)
└── transports/
    ├── index.js        Which transport an account uses on this platform
    ├── native.js       The phones' Rust mail core, as an IPC transport
    ├── capacitor.js    The phone platform: the MailCore plugin, discovery
    ├── coreHttp.js     HTTPS for JMAP and EWS on the phones (the core's)
    ├── phoneOAuth.js   Signing in with a provider on the phones
    ├── mock.js         In-memory mail server, for tests and development
    └── samples.js      The development sample mailboxes
```

Mail never passes through Numori's servers. Each platform speaks the mail
protocols from the device; everything above the transport (parsing,
encryption, the cache, sync, the interface) is shared JavaScript. Transports
exchange raw message bytes, so a message reads the same on every platform.

The local database (`app/db.js`) is a cache of the mail servers. The interface
reads it through live queries, so when the sync engine writes, the list and
the counts update by themselves.

Every transport must pass the contract suite in
`app/mail/__tests__/contract.js`. `npm test` runs it against the mock, through
the Electron IPC bridge, and against the IMAP transport when the development
Stalwart server is running (it is skipped otherwise).

```
electron/
├── main.js             Window, app:// protocol, CSP, the mail IPC handlers
├── preload.cjs         The one bridge the renderer gets
├── csp.js              Content Security Policy for the app's pages
└── mail/
    ├── sessions.js     Allowlisted, validated sessions owned per window
    ├── imap.js         MailTransport over imapflow + nodemailer
    ├── certificate.js  Read a certificate so the user can choose to trust it
    ├── tls.js          TLS options, including a pinned certificate
    └── errors.js       Library errors → MailError codes
```

On Android and iOS the same session API is provided by the Rust mail core in
`mail-core/` (IMAP, POP3, SMTP), which the apps call through UniFFI. See
[mail-core/README.md](mail-core/README.md).

### Accessibility

The interface aims at WCAG 2.2 AA. `npm run a11y` audits the main screens
with axe-core, in light and dark themes, at desktop and phone size, with the
sample mailboxes (start `npm run dev` first; it uses port 3100 by default,
or pass the URL). Everything also works from the keyboard: the shortcuts
(press ? in the app), arrow keys in the list, menus and selects, and Escape
to back out. The message list is a listbox whose rows say, for screen
readers, what the unread dot and the icons show. Zooming is never blocked.
A message's own HTML is the sender's and is not audited.

### Desktop package

`npm run build:desktop` bundles the main process (`scripts/bundle-main.mjs`,
esbuild) with the shared modules and the four libraries it uses, so the
package carries no node_modules: about 6 MB of app beside Electron itself.
Development runs `electron/main.js` unbundled.

### Security notes

- The renderer displays untrusted mail, so it runs sandboxed with no Node,
  no sockets and an enforcing CSP. Only the main process opens connections.
- Message HTML is sanitised, then rendered in a sandboxed frame with no
  script, form or navigation rights and its own CSP. Remote content is blocked
  until the user allows it, per message or per sender.
- Certificates are always verified. A self-hosted server's certificate can be
  trusted for one account after the user has seen its fingerprint; it then
  becomes that account's only trust anchor. STARTTLS is never optional when
  selected.
- The Numori account is optional. Its password is stretched on the device
  (PBKDF2, 600,000 rounds, as in Numori Notes) into a sign-in key, which is
  sent, and an encryption key, which is not. Mail account settings are synced
  as one AES-GCM ciphertext per account (`app/mail/accountSync.js`); the
  server stores a random id, a timestamp and the ciphertext, and merges on
  those alone (`server/utils/accountSync.js`). It cannot read servers,
  usernames, passwords or signatures. Mail itself is never synced.
- Because only the password unlocks what is synced, changing or recovering
  it deletes the server's copy; devices upload theirs again under the new
  key once signed in.
- Known limitation, as in Numori Notes: on each device the account settings
  (including mail passwords) and the sync key are stored unencrypted in the
  app's local database. Anyone with access to the device's user profile can
  read them. They are not yet protected with the system keychain.

### OpenPGP

The code is in `app/mail/pgp/`, on OpenPGP.js (LGPL-3.0-or-later), loaded
only when a key or protected message is first handled.

- `keyring.js`: the keys in the `keys` table, unlocking, Autocrypt learning.
- `mime.js`: PGP/MIME building (RFC 3156) and opening, on the exact bytes
  of each part (`app/mail/mime/raw.js`).
- `autocrypt.js`, `wkd.js`, `lookup.js`: finding other people's keys.

Limits, by design or for now (OpenPGP):

- The subject is not encrypted: the list and the server need it.
- Decrypted text is not stored, so the search does not find words inside
  encrypted messages.
- Only a message's top level is checked for OpenPGP; a signed part inside a
  mailing list's added footer shows as an ordinary attachment.
- Keys are per device, not synced, so back them up and import them on each
  device. Autocrypt is simplified to "the newest key from each sender wins"
  and does not run the full Level 1 state machine.
- Signatures are checked against keys on this device. A good signature says
  the key made it, not who owns the key: compare fingerprints for that.

### S/MIME

The code is in `app/mail/smime/`, on PKI.js and asn1js (BSD-3-Clause) for
CMS, certificates and PKCS#12, and node-forge (BSD-3-Clause) for what
WebCrypto cannot do: RSA PKCS#1 v1.5 key transport, which nearly all S/MIME
mail uses, the older ciphers (3DES, RC2) and older PKCS#12 files. All three
load only when an S/MIME message or certificate is first handled.

- `certs.js`: reading certificates and deciding trust: a chain to a root
  trusted for email, within its dates, allowed for email at every step.
- `roots.js`: Mozilla's roots with the Email trust bit, as Thunderbird uses,
  with their "distrust after" dates. Generated by `npm run smime:roots`.
- `store.js`: your identities, others' certificates, intermediates and the
  authorities you added, in the `keys` table. Private keys are sealed with
  the file's password (PBKDF2-SHA-256, 600,000 rounds, AES-256-GCM).
- `mime.js`: signing (detached, with the chain), encrypting (AES-256-CBC;
  RSA and EC recipients), and opening signed, opaque-signed and encrypted
  messages.

A padding error in an RSA-encrypted key is turned into a random key, so a
forged message fails at the content like any damaged one (RFC 3218), and the
RSA private-key operation is blinded.

Limits, by design or for now:

- Revocation (CRL, OCSP) is not checked: asking the authority tells it whose
  mail you are reading. A revoked certificate shows as good until it
  expires.
- To encrypt to someone, you need their certificate from a signed message
  or a file; directories (LDAP) are not searched.
- Encrypting with Bcc is refused, because an S/MIME message lists every
  recipient's certificate inside it.
- AES-GCM (authenticated enveloped data) messages cannot be read yet.
- PKCS#12 files protected the old way (3DES, RC2) are read for RSA keys
  only; an EC key needs a file exported with AES.
- As with OpenPGP, the subject is not encrypted, decrypted text is not
  searchable, and certificates are per device.

## Code conventions

Shared with the rest of the ecosystem — see numori-notes for the original.

- **JavaScript, not TypeScript.** The only `.ts` files are tool configs. Vue
  files use plain `<script setup>`; modules open with a JSDoc block explaining
  their design.
- **Native code only where JavaScript cannot do the job**, and then Rust. Kotlin
  and Swift are limited to thin Capacitor bridges.
- Prettier does not touch `.vue` files; ESLint formats those.
- `npm run lint` runs with `--max-warnings 0`.
- British English in copy, comments and identifiers.

## Licence

[AGPL-3.0](./LICENSE), like everything else in the ecosystem.
