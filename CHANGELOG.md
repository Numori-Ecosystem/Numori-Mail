# Changelog

Notable changes to Numori Mail. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **Project scaffold.** Nuxt 4 SPA in the `app/` layout, Numori UI, Tailwind 4,
  offline icons, en-GB locale, light and dark themes, ESLint, Prettier, Husky
  and Vitest, mirroring Numori Notes.
- **Three-pane mail layout.** Smart views that span every account (All
  inboxes, Unread, Flagged), then each account's folder tree; a virtualised
  message list; and a reading pane. Below the `md` breakpoint the list and
  the reader take turns, with Back (button, gesture or Android back) between
  them. The list width, the current view and expanded folders are remembered.
- **Keyboard-first list.** Up / Down or K / J move through messages and open
  each in the reader, Home / End jump to the ends, Enter opens on small screens.
  Focus stays on the list and screen readers hear each message as you move.
- **Accounts together or apart.** The unified views mark each message with its
  account's colour; any single folder of any account is one click away.
- **Local mail cache** (`app/db.js`, Dexie): accounts, folders, messages,
  bodies, outbox, contacts and keys, with folder unread counters kept in step
  in the same transaction as flag changes.
- Opening a message marks it read. In the Unread view it stays listed until
  you leave the view, rather than vanishing from under the reader.
- Sample mailboxes for development (two accounts, about 1,100 messages, all at
  reserved `example.*` domains), behind a button shown only in `npm run dev`.
- **The MailTransport contract** (`app/mail/transport.js`): one interface for
  every protocol and platform, exchanging raw RFC 822 bytes, with typed errors
  (`app/mail/errors.js`) and a shared contract test suite that every transport
  must pass.
- **Sync engine.** One runner per account: folder list, inbox first, then the
  rest; new mail by UID, flag changes by mod-sequence (or by comparing, on
  servers without CONDSTORE); messages expunged elsewhere removed; a full reset
  when UIDVALIDITY changes. New mail arrives over IDLE. Dropped connections
  reconnect with backoff, and immediately when the device comes back online;
  a wrong password stops and says so instead of retrying.
- Message bodies download when a message is opened, with a retry if that fails.
  Opening a message marks it read on the server as well as locally.
- Each account shows whether it is syncing, waiting to reconnect, or needs
  attention, beside its name in the sidebar.
- **Message builder** (`app/mail/mime/build.js`): RFC 5322 messages with
  encoded non-ASCII headers, quoted-printable text, HTML alternatives and
  attachments, in plain JavaScript so it runs on every platform.
- Sample mailboxes now run on mock mail servers that persist between reloads,
  and are synced by the real engine. "Simulate new mail" (development only)
  delivers a message that arrives over IDLE.
- **Desktop app (Electron).** IMAP and SMTP run in the main process
  (imapflow, nodemailer); the sandboxed renderer reaches them only through an
  allowlisted IPC bridge that validates every call and keeps each window's
  sessions to itself. Push uses a separate IDLE connection per watched
  folder. The app's pages run under an enforcing Content Security Policy,
  cannot navigate away or open windows, and are refused every browser
  permission.
- List previews on IMAP come from the first 2 KB of each message's text
  part, fetched in batches, rather than from downloading whole messages.
- Certificates are always verified. For a self-hosted server, one specific
  certificate can be trusted per account (it then becomes that account's
  only trust anchor); there is no "ignore certificate errors" option.
- The IMAP transport passes the full contract suite against a real server
  (Stalwart), and the IPC bridge passes it too, so nothing is lost crossing it.
- **Safe message display.** HTML mail is sanitised (DOMPurify: no scripts,
  event handlers, forms, frames, objects, `<base>`, `<meta>` or unsafe URL
  schemes) and shown in a sandboxed frame that cannot run script, submit
  forms, open windows or navigate, under its own Content Security Policy.
- **Remote content is blocked by default** — images, `srcset`, backgrounds and
  `url()` in styles — so senders cannot tell you opened a message. Load it
  once, or always for one sender; allowed images load with no referrer.
  `@import` and plain-http images are never loaded.
- **Links ask first when they lie.** A link whose text names one site but
  goes to another shows both before opening. Links open in the system
  browser, never inside the app.
- Inline images (`cid:`) display from the message itself, with no network.
- Plain-text messages show clickable links and collapse quoted replies.
- Attachments are listed under the message and saved with one click; the app
  never opens them itself.
- **Offline reading.** The newest inbox messages are downloaded after each
  sync, and again for new mail as it arrives, so they open without a
  connection. A banner says when the device is offline.
- **Older mail on demand.** Scrolling past the cached messages fetches the
  next page from the server, for a single folder or across every inbox in
  the unified view.
- **Message actions with Undo.** Archive, move to Bin, delete permanently,
  junk / not junk, flag, read / unread and move to any folder. Each shows at
  once and is queued (`app/mail/actions.js`): the queue survives restarts and
  offline spells and reaches each server in order. Moves and deletions wait
  five seconds first, so Undo (the toast button, Z or Cmd/Ctrl+Z) puts the
  messages back without the server ever hearing. A change the server refuses
  for good is reverted and the folder re-synced. Opening a message marks it
  read through the same queue.
- **Choosing more than one message.** Cmd/Ctrl-click, Shift-click, X,
  Shift+Up/Down and Cmd/Ctrl+A; the list header then shows the count and the
  action buttons. Right-click opens a menu of actions and a folder picker.
  Messages can be dragged onto any folder in the sidebar.
- **Keyboard shortcuts** for triage: E archive, # or Delete to Bin,
  Shift+Delete delete permanently, ! junk, S flag, U read / unread, V move,
  J / K next / previous, G then I for the inbox, ? for the full list. Each
  button names its shortcut. In Bin, Delete asks before deleting permanently;
  in Junk, ! means "not junk". After an action the next message opens.
- **Writing mail.** New message (C or the sidebar button), Reply (R), Reply
  all (A, shown only when it reaches someone Reply does not) and Forward (F),
  from the reader, the right-click menu or the keyboard. Reply goes to
  Reply-To when set, answers from the address the message was sent to, and
  threads correctly (In-Reply-To, References). Forwards keep the attachments.
- **The composer** docks bottom right on wide screens, without blocking the
  rest of the app (minimise, enlarge), and is a full-height sheet on phones.
  Recipients are chips with suggestions from people you have written to and
  people who have written to you. The text editor (Tiptap) allows bold,
  italic, underline, strike, links, lists and quotes. Each identity's
  signature and the quoted original are kept outside the editor and joined on
  when sending, so the original keeps its formatting. Files can be attached or
  dropped in. Cmd/Ctrl+Enter sends.
- **Drafts are never lost.** Saved on the device as you type, and copied to
  the account's Drafts folder every 30 seconds and on close, replacing the
  previous copy. Drafts from other devices open with "Edit draft". Discarding
  offers Undo.
- **Sending with Undo.** A message waits five seconds before it leaves, so
  Undo brings it back to the composer. It is then queued in the outbox, sent
  once, filed in Sent, and its draft removed; a reply marks the original as
  answered. Offline, it waits and goes when the connection returns. A message
  the server refuses stays in the Outbox (shown in the sidebar) with the
  reason, ready to be fixed and sent again. Before sending, the app asks about
  a missing subject, an attachment mentioned but not attached, or a very
  large message.
- `mailto:` links in messages open the composer with their recipients,
  subject and text (never headers such as From).
- **Adding an account** (desktop). Enter your name and address; the servers
  are found, the password is tested on both, and nothing is saved until both
  accept it. Settings are found, in order: a built-in list of about twenty
  providers (no network at all), the domain's own autoconfig over HTTPS, DNS
  SRV records, MX records pointing at a known provider (custom domains on
  Google Workspace, Fastmail, iCloud…), and finally guesses that are kept only
  if something answers. Thunderbird's online lookup is not used, so no third
  party learns which domain is being set up.
- Providers that need an **app password** (Gmail, iCloud, Yahoo, AOL,
  Fastmail, Yandex, Mail.ru) say so, with the steps and a link to the right
  settings page. Proton Mail is set up through Proton Mail Bridge. Outlook.com
  and Microsoft 365 explain that they need Microsoft sign-in (coming), and
  Tuta that it offers no access to other apps. Gmail notes that Google
  sign-in is coming, first on paid plans, with the aim of making it free too.
- **Self-signed certificates.** When a server's certificate can't be
  verified, nothing is sent to it. The certificate is shown (who it is for,
  who issued it, expiry, SHA-256 fingerprint, what is wrong with it) and can
  be trusted for that account alone; it then becomes the only certificate the
  account accepts. Works over implicit TLS and STARTTLS, for IMAP and SMTP.
- Manual settings when nothing is found, or to correct what was: server,
  port, SSL/TLS or STARTTLS (never unencrypted), username, with each
  server's result shown beside it.
- The account gets a name and a colour, and the same address can't be added
  twice.
- **Search** (press /). Results come from this device as you type: subject,
  people, preview, and the full text of every downloaded message, ignoring
  case and accents. Operators: `from:`, `to:`, `subject:`, `has:attachment`,
  `is:unread`, `is:read`, `is:flagged`, `before:2026-03-01`, `after:`, `in:`
  (inbox, sent, archive… or a folder name), `"exact phrase"` and `-word`.
  Trash and Junk are left out unless asked for with `in:`. "Search the
  servers" asks each account for mail not on this device (each word
  separately, so all must match) and keeps what it finds. Results behave like
  any message list: open, flag, archive, move, multi-select. Escape clears
  the search; choosing a folder ends it.
- **Settings** (Cmd/Ctrl+, or the gear), laid out as in Numori Notes:
  - General: theme (system, light, dark); on the desktop, making Numori Mail
    the app for `mailto:` links (installed app only); keyboard shortcuts.
  - Accounts: name, colour, sending addresses (aliases) each with its own
    signature, saving a copy in Sent, the servers and any trusted
    certificate, changing the password (tested on both servers before it is
    saved), and removing the account from this device.
  - Reading: mark as read when opened; load remote content always, and the
    senders it is allowed for.
  - Writing: the undo-send window (off, 5–30 seconds) and the forgotten
    attachment check.
  - About: version and licence.
- On the desktop, `mailto:` links from other apps open the composer, whether
  Numori Mail was running or not.
- Removing an account now also removes its queued changes and drafts.
- A test compiles every translated message, so a stray `@` or `{` can no
  longer break the whole interface.
- The development Stalwart now also listens for STARTTLS (IMAP 10143,
  submission 10587).
- **Numori account** (optional), in Settings. The account API is the one
  Numori Notes and Numori Clips use (`server/`, Nitro and PostgreSQL), and
  the app reaches it through one adapter (`app/utils/accountAdapter.js`) so
  the coming shared Numori Auth replaces a single file. As in Notes, the
  password never leaves the device: it is stretched into a sign-in key that
  is sent, and an encryption key that is not.
  - Create an account, verify its email, sign in and out, recover a
    forgotten password (opt-in; it deletes what was synced, which is
    encrypted with the old password).
  - Profile, plan, password change (signs every device out), how long a
    device stays signed in, the signed-in devices (sign one or all others
    out), and deleting the account.
  - Plans: free and paid. The paid plan's only extra is Google sign-in,
    whose yearly security assessment Numori pays for; the plan is decided by
    the server (`entitlements`), never by the app. The desktop app shows as
    "Numori Mail on macOS" (or Windows, Linux) in the device list.
  - `scripts/set-plan.mjs` sets a plan until billing exists.
- **Encrypted account sync.** While signed in to a Numori account, the mail
  accounts (servers, usernames, passwords, trusted certificates, sending
  addresses, signatures, name and colour) are kept in step across devices:
  add one on the laptop and it appears on the phone; rename, change a
  password or remove it anywhere and the others follow. Each account is
  encrypted on the device with a key the server never has; the server keeps
  a random id, a timestamp and the ciphertext, merges newest-first, and
  remembers removals so an offline device cannot bring one back. The same
  mailbox added separately on two devices is linked, not duplicated. Mail,
  folders, contacts and drafts are not synced. Sync runs after signing in, a
  moment after any change, every five minutes and on reconnecting; Settings
  shows when it last ran and offers "Sync now".
- Changing or recovering the Numori password deletes the server's copy,
  which the old password encrypted; devices upload theirs again under the new
  key once signed in. Deleting the Numori account deletes it too.
- **POP3 accounts** (desktop), for providers that offer nothing else. The
  inbox only; mail stays on the server until you delete it. Read and flagged
  marks are kept on the device, and sync never resets them. Archive, Junk
  and moving are not offered; Delete deletes (with the usual Undo). New mail
  is checked every few minutes, as POP3 has no push. Sending uses the
  account's SMTP server. The wizard finds POP3 only when a domain offers no
  IMAP (autoconfig, `_pop3s` SRV), and manual settings let you choose it,
  with a note on what POP3 cannot do. Self-signed certificates over STLS can
  be trusted as for IMAP.
- The POP3 client is the app's own (`electron/mail/pop3client.js`): the npm
  client decodes messages as text, which corrupts 8-bit mail, and has no
  STLS. It keeps message bytes exactly, undoes dot-stuffing, refuses line
  breaks in credentials, and never falls back to plain text when STARTTLS
  was chosen. The transport passes the shared contract against Stalwart.
- SMTP sending is shared by the IMAP and POP3 transports (`electron/mail/smtp.js`).
- The development Stalwart has two more contract-test users, so the IMAP and
  POP3 contracts can run at the same time.
- **JMAP accounts** (desktop), RFC 8620/8621. One `https://` address replaces
  the IMAP and SMTP servers: mailboxes become folders (with their real
  hierarchy), keywords become flags, new mail and changes arrive by push
  (the session's event source), and sending goes through EmailSubmission, with
  the server filing the sent copy. The wizard chooses JMAP when the domain
  announces it in DNS and offers it when it only answers at
  `/.well-known/jmap`; manual settings have a JMAP option. A self-signed
  certificate can be trusted as for IMAP.
- The JMAP transport (`app/mail/transports/jmap.js`) is plain JavaScript,
  shared with the phone apps to come. It is given an HTTPS client: on the
  desktop, `electron/mail/http.js` in the main process, with the same
  certificate rules as IMAP and SMTP. A self-hosted server that hands out
  URLs with a name that does not resolve on the LAN is reached at the address
  the account was given; the certificate must still match that name or be the
  pinned one.
- JMAP contract tests against Stalwart, on users of their own.
- An account now listens for push before its first sync after connecting, so
  mail that arrives during that sync no longer waits for the next refresh.
- Servers without ordered UIDs (POP3, JMAP) are listed once per sync instead
  of twice; folders whose path is an id (JMAP) get their role guessed from
  their name.
- `npm run dev:mail:setup` stops the development Stalwart banning the host
  after the contract tests' deliberate wrong passwords, lifts an earlier ban,
  and raises its rate limits, which repeated test runs used to hit.
- **Exchange accounts** (desktop) over Exchange Web Services, for
  on-premises Exchange Server. The wizard finds the EWS address with
  Autodiscover from the email address and password, or takes it by hand, and
  accepts `DOMAIN\user` usernames. Exchange's own folders (without Outlook's
  Outbox), read state, Outlook flags and "replied"/"forwarded" marks are used;
  the server sends and files the sent copy, Bcc included; new mail arrives by
  streaming notifications. The wizard offers Exchange when a domain has its
  own Autodiscover. Microsoft 365 addresses are turned away with an
  explanation, as Microsoft switched EWS off there; Exchange ActiveSync, which
  needs a Microsoft licence, is still planned.
- NTLMv2 sign-in (`app/mail/transports/ews/ntlm.js`), bound to the TLS
  certificate for Exchange's Extended Protection, one handshake per
  connection; checked against the MS-NLMP test vectors and an NTLM test
  server. MD4 and MD5 are written out, as Node 22 and WebViews lack MD4.
- The main process's HTTPS client keeps a request channel on one connection
  (NTLM signs in connections, not requests) and reports the server
  certificate's RFC 5929 hash.
- An Exchange-compatible development server (`npm run dev:exchange`):
  grommunio's Gromox built from its Debian packages, since the published
  image is amd64 only and does not run under emulation. EWS contract tests
  run against it.
- The contract suite allows a transport whose downloaded MIME is rewritten by
  the server (`capabilities.exactRaw: false`), and its send test now sends
  from the account's own address to the recipient it checks.
- **Signing in with Microsoft and Google** (desktop). Outlook.com and
  Microsoft 365 accounts sign in on Microsoft's page, in the browser; Gmail
  can sign in with Google on the paid plan (Google charges Numori a yearly
  security assessment for it; we aim to make it free), and with an app
  password on every plan. The setup says which applies and why.
- OAuth as RFC 8252 asks of a desktop app: the authorization code flow with
  PKCE, the system browser, a one-time loopback listener that checks
  `state`, five minutes to finish. Only the refresh token is stored with the
  account (and synced encrypted); access tokens are made in the main process
  when a connection opens, refreshed before they expire, renewed once if the
  server refuses one, and shared by the account's sessions. A refresh token
  the provider rotates is stored without restarting the account.
- IMAP and SMTP sign in with the token (XOAUTH2/OAUTHBEARER). A refresh
  token that stops working is "Sign-in has expired"; Settings → Accounts has
  Sign in again.
- The OAuth client IDs come from the environment, baked into desktop builds
  by `scripts/oauth-config.mjs`; a build without them does not offer that
  sign-in.
- `NUMORI_DEV_OAUTH=stalwart` signs in `example.org` addresses through the
  development Stalwart's own OAuth server, which the OAuth tests and the
  end-to-end check use: Stalwart's real sign-in and consent pages, its token
  endpoint, and IMAP and SMTP accepting its tokens.
- **The mail core for the phone apps** (`mail-core/`, Rust): IMAP with IDLE,
  POP3 and SMTP, ported from the desktop transports with the same behaviour,
  errors and TLS rules, behind the desktop's session API. Kotlin and Swift
  call it through UniFFI (`npm run core` builds it and generates the
  bindings); the app's JavaScript reaches it through `createNativeBridge`
  (`app/mail/transports/native.js`) and the same IPC transport as the
  desktop. The shared contract suite runs against it through a test harness
  (55 tests, IMAP and POP3 against the development Stalwart).
- **Android and iOS apps** (Capacitor 8) with IMAP, POP3 and SMTP through the
  Rust core. Numori Mail's native code is one local plugin package,
  `native/` (`numori-mail-native`): `MailCore` in Kotlin and Swift, passing
  the core's JSON through unchanged, so the core alone validates what the
  page asks. `npm run core:android` and `npm run core:ios` build the core
  into it; `npm run build:phones` builds everything.
- Account discovery on phones runs the shared `discover.js`: SRV and MX from
  the system resolver (Android 10 and later; earlier versions use
  autoconfig and the usual server names), port probes in the core, and the
  public autoconfig documents over the platform's native HTTPS. The answers
  are parsed in JavaScript (`app/mail/setup/dnsMessage.js`).
- The iOS app asks for local network access, which self-hosted servers on
  the LAN need.
- The password field's show and hide icons, and the clear button's, were
  missing from the offline icon bundle.
- **JMAP and Exchange on the phones.** The shared JavaScript transports run
  in the app, over HTTPS in the Rust core (`mail-core/src/http.rs`), which
  behaves as the desktop's main process: verified or pinned certificates,
  `via` addresses, one kept connection per channel for NTLM, the
  certificate's hash for Extended Protection, and push streams. The JMAP,
  EWS and NTLM test suites now run through both (120 tests).
- **Signing in with Microsoft and Google on the phones** (Google on iOS;
  Google does not allow app redirects on Android yet). The provider's page
  opens in the system's sign-in browser and returns to `mail.numori.app`; the
  core exchanges the code and keeps the access tokens, refreshing them and
  reporting rotated refresh tokens as the desktop does. The account stores
  the client it was signed in with, so a Microsoft account moves between the
  desktop and the phones. Development sign-in with the local Stalwart works
  on the phones' debug builds.
- **The phone apps feel like phone apps.**
  - The top bar and the drawer keep clear of the status bar, display
    cut-outs and the gesture bar (Numori UI 0.7.1's `UiAppShell`); the
    status bar's icons follow the app's theme.
  - The Android back button closes the topmost dialog, then the open
    message, then the side drawer; with nothing open it sends the app to
    the background instead of quitting.
  - Swipe a message right for read or unread, left to archive (or to the
    bin where there is no archive), with Undo. A short swipe does nothing,
    and every action is still in the menu.
  - Pull the list down to check every account's server.
  - Coming back to the app checks the servers at once, because phones drop
    idle connections in the background. An account whose password was
    refused is only tried again when you pull to refresh, so returning to
    the app never repeats a failed sign-in.
  - Attachments open the share sheet (save to Files, open in another app);
    the WebViews ignore downloads.
  - Android: Numori Mail is offered for `mailto:` links and other apps'
    "send email", which open the composer.
- **New-mail notifications, made on the device.** Nothing goes through a
  server: the app notices new mail as it syncs, and so do the phones while
  the app is closed.
  - News is new, unread mail in an inbox, from someone else, dated in the
    last two days and not notified before, so mail moved back into the
    inbox or found after a long time offline does not ring. More than three
    at once from one account become one summary. Nothing shows while the
    app is in front.
  - Settings → Notifications (this device only): on or off, whether they
    show the sender and subject (off: "1 new message", for lock screens),
    and which accounts.
  - Clicking or tapping one opens its message; a summary opens the
    account's inbox.
  - Desktop: the system's notifications, from Electron's main process.
  - Phones: native notifications; Android 13 and iOS ask permission when
    the first account is added.
  - Phones, app closed: Android checks every 15 minutes or so
    (WorkManager), iOS when the system allows (background app refresh). The
    Rust core signs in to each IMAP inbox, looks at what arrived since the
    last check, and the same rules decide what to tell
    (`mail-core/src/background.rs`). The accounts it checks are handed to
    the native side encrypted (Android Keystore, iOS Keychain). The app and
    the background check claim messages before telling them, so none is
    told twice. JMAP and Exchange accounts are checked while the app runs.
- **OpenPGP: signed and encrypted mail** (`app/mail/pgp/`, OpenPGP.js),
  on every platform, compatible with GnuPG, Thunderbird and other OpenPGP
  programs (checked both ways against GnuPG 2.4).
  - Settings → Encryption: make a key for an address (Curve25519), import
    keys (pasted or from a file; several at once), save or copy a public
    key, back up a secret key, remove keys. Fingerprints are shown in
    groups of four for comparing with their owner.
  - Secret keys are always stored protected by their passphrase; one
    imported without a passphrase is given one first. A key is unlocked
    when first needed and stays unlocked in memory until the app closes or
    Settings → Encryption locks it. Keys stay on the device: they are not
    synced to the Numori account.
  - Sending: PGP/MIME (RFC 3156), covering the whole content (text, HTML and
    attachments). Encrypting turns itself on when every recipient has a
    key, and for replies to encrypted messages; encrypted messages are
    signed. The sender is always among the recipients, so the Sent copy can
    be read; with Bcc, key IDs are left out of the message. The composer
    names recipients without a key and can look their keys up. A draft that
    will be encrypted stays on the device instead of being copied to the
    server's Drafts folder.
  - Reading: PGP/MIME encrypted and signed messages, and the older inline
    form, are opened each time they are shown (nothing decrypted is
    stored). The reader shows Encrypted and whose signature it is, warns
    when the signature does not match, is by a key that is not the
    sender's, or is by an expired or revoked key, and can look an unknown
    signer's key up. Replying to or forwarding an encrypted message quotes
    the decrypted text.
  - Finding keys: Autocrypt headers (sent with your key on every message;
    the newest key from each sender is kept), Web Key Directory at the
    recipient's own domain, and keys.openpgp.org when allowed in Settings.
    The desktop's main process or the phone's native HTTP fetches; the app
    keeps a key only when it has a user ID for the address asked about.
  - The list no longer shows a paperclip for an encrypted message or a
    signature part.
- **Export.** Save a message as an .eml file (its menu → Save as file), or
  a whole folder as an mbox (Settings → Export): mboxrd, as Thunderbird,
  Apple Mail and mutt read it. Messages are saved exactly as the server has
  them, so encrypted ones stay encrypted and signatures still verify;
  messages not yet on the device are listed and fetched for the file, with
  progress and a Stop button (`app/mail/export.js`).
- **Accessibility audit** (`npm run a11y`, axe-core, WCAG 2.2 AA): the main
  screens in both themes at desktop and phone size come out clean.
  - Zooming is no longer blocked (the viewport had `user-scalable=no`);
    form fields stay at 16px on touch screens so iOS does not zoom in on
    focus.
  - Message rows are named by what they show, with the unread dot, flag,
    attachment icon and account mark added in words; the snippet is left
    out to keep them short.
  - Contrast: sidebar account names, the list's secondary text on a
    selected row, settings descriptions, the reader's technology label and
    the shortcut separators.
  - The keyboard shortcuts list can be scrolled from the keyboard.
  - With numori-ui 0.7.3: selects that work from the keyboard (combobox and
    listbox), toggle rows that are one switch, and its own contrast fixes,
    including select placeholders and sidebar group labels.
- **Smaller desktop package.** The main process is bundled into one file
  (`scripts/bundle-main.mjs`), so the package no longer copies every
  production dependency: the app inside Electron went from 160 MB to 6 MB.
  A test checks the bundle needs nothing but Electron and Node.
- **S/MIME: signed and encrypted mail** (`app/mail/smime/`, PKI.js and
  node-forge), on every platform, checked both ways against OpenSSL 3.
  - Settings → Encryption → S/MIME: import your certificate and key from a
    .p12 or .pfx file (older 3DES/RC2 files too, as the macOS Keychain
    exports), import someone's certificate, trust an authority of your own
    (a company CA), see a certificate's trust, dates and fingerprint, save
    or remove it. Your key is sealed with the file's password and unlocked
    when first needed, like an OpenPGP key.
  - Trust: Mozilla's roots for email (`app/mail/smime/roots.js`, refreshed
    by `npm run smime:roots`), with their distrust dates, plus authorities
    you add. A certificate is trusted when its chain holds, it is within its
    dates and every step allows email.
  - Sending: detached signatures with your chain, and encryption with
    AES-256-CBC to RSA and EC recipients, signed inside. Which technology
    is used is chosen per message: the one you have a key for; with both,
    the one every recipient has a key for, else Settings → Encryption's
    choice; the composer can switch. Replies to S/MIME stay S/MIME.
    Encrypting with Bcc is refused, since S/MIME names every recipient.
  - Reading: detached and opaque signatures, encrypted messages (AES, 3DES,
    RC2; RSA, RSA-OAEP and ECDH recipients), and signed-then-encrypted. The
    reader shows whose signature it is, and why a valid signature's
    certificate is not trusted (self-signed, expired, unknown authority,
    not for email). Certificates of valid signatures are kept, so you can
    encrypt your answer.
  - PKI.js needed one fix: an ECDH recipient without a UKM must leave it
    out of the key derivation, or messages from OpenSSL-based programs
    cannot be read.
  - No paperclip in the list for S/MIME signatures or encrypted messages.
- Sync reports which messages each folder sync added (`newIds`), outside a
  folder's first sync; the engine passes them to `onNewMail`.
- Capacitor no longer logs plugin calls in debug builds: their arguments
  include account passwords and message contents.
- `SETUP.md`: everything a release needs outside the repository, in order:
  tools, the account server, the Microsoft and Google app registrations,
  versions, desktop signing and notarisation, Google Play and the App Store.
- `npm version` keeps the Android and iOS versions in step with
  `package.json` (`scripts/native-version.mjs`, as in Numori Notes).
- The account API always allows the desktop app's origin (`app://.`), as it
  does the phones'.
- The desktop package was missing two modules the main process now imports;
  a test checks the package list against the main process's imports.
- JMAP push: `idle()` now returns once the server's event stream is open, so
  a change made right after is not missed.
- Desktop NTLM: a channel's connection no longer resumes TLS sessions. A
  resumed session has no certificate to read, so a reconnected channel
  signed in without channel binding, which Exchange refuses.
- The interface font now loads weights 400 to 700, so bold and semibold text
  are real weights instead of faint synthesised ones.
- Development services: PostgreSQL for the account API and a Stalwart mail
  server (IMAP, POP3, SMTP, JMAP) for local testing. `npm run dev:mail:setup`
  configures Stalwart, creates the development and contract-test users, and
  seeds sample mail.
