# Numori Mail core

IMAP, POP3 and SMTP for the Numori Mail phone apps, in Rust. Phones cannot run
the desktop's Node mail libraries, and JavaScript in a WebView cannot open
sockets, so this crate does on Android and iOS what `electron/mail/` does in
the desktop app's main process.

It keeps the desktop's session API (`electron/mail/sessions.js`) unchanged.
The app's JavaScript talks to it through `createNativeBridge` in
`app/mail/transports/native.js` and the same IPC transport the desktop uses,
so sync, the cache and the interface don't know which platform they run on.
Every value crosses the boundary as JSON: replies are `{ ok, value }` or
`{ ok: false, error: { code, message, details } }`, message bytes are
`{ "$bytes": "<base64>" }`, and error codes are those of `app/mail/errors.js`.

## Layout

```
src/
├── lib.rs           Crate root (UniFFI scaffolding)
├── ffi.rs           MailCore: the object Kotlin and Swift call, and MailEvents
├── sessions.rs      Sessions by id, the allowlist of methods, push events
├── config.rs        Account configuration, validated as on the desktop
├── error.rs         MailError and its codes
├── tls.rs           Verified TLS, or one pinned certificate
├── certificate.rs   Read a certificate so the user can choose to trust it
├── imap.rs          The IMAP transport (async-imap), with IDLE
├── pop3.rs          The POP3 transport
├── smtp.rs          Sending over SMTP submission
├── message.rs       Envelopes, previews and body structure (mail-parser)
├── utf7.rs          Modified UTF-7 folder names
└── bin/
    ├── harness.rs        The core over stdin/stdout, for the JS contract tests
    └── uniffi-bindgen.rs Generates the Kotlin and Swift bindings
```

## Building

Needs Rust 1.98 or later (mail-parser's minimum).

```sh
npm run core          # cargo build + Kotlin and Swift bindings into bindings/
npm run core:test     # the crate's unit tests
```

`npm test` runs the shared contract suite (`app/mail/__tests__/contract.js`)
against the core's IMAP and POP3 transports through the harness, as long as
the harness is built and the development Stalwart server is running
(`npm run dev:db`, `npm run dev:mail:setup`). Otherwise those tests are
skipped.

The bindings are generated from the compiled library and are not committed.
Building for the phones needs the Android and iOS Rust targets
(`rustup target add aarch64-linux-android aarch64-apple-ios …`) and, for
Android, the NDK; the Capacitor plugins that wrap the core build it.

## Security

- Certificates are always verified against Mozilla's root store
  (`webpki-roots`), not the operating system's. A certificate the user chose
  to trust for an account is then that account's only accepted certificate,
  matched byte for byte.
- STARTTLS, when chosen, is required; the connection is refused if the server
  doesn't offer it.
- Only allowlisted methods can be called on a session, and the configuration
  is validated before anything connects. Credentials are never logged or
  included in errors.
- OAuth accounts pass an access token the app obtained. The core does not
  refresh tokens yet.
