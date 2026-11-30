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
- The interface font now loads weights 400 to 700, so bold and semibold text
  are real weights instead of faint synthesised ones.
- Development services: PostgreSQL for the account API and a Stalwart mail
  server (IMAP, POP3, SMTP, JMAP) for local testing. `npm run dev:mail:setup`
  configures Stalwart, creates the development and contract-test users, and
  seeds sample mail.
