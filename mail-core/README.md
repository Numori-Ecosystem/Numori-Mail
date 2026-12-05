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
├── http.rs          HTTPS for the page's JMAP and EWS transports
├── oauth.rs         Access tokens from refresh tokens; the sign-in code exchange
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

### For the phones

The phone apps get the core through the Capacitor plugin in `../native/`.
These put the compiled core and its bindings there (none of it is
committed):

```sh
npm run core:android  # jniLibs for arm64-v8a, armeabi-v7a and x86_64, Kotlin bindings
npm run core:ios      # an XCFramework (device and Apple-silicon simulator), Swift bindings
```

They need rustup (Homebrew's `rust` has no phone targets; Homebrew's
`rustup` is keg-only, and the script finds it), with:

```sh
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
cargo install cargo-ndk
```

and the Android NDK (the newest in the SDK is used, or `ANDROID_NDK_HOME`).
The Android libraries are built for 16 KB pages, as Google Play requires.

The plugin's Swift tests run the core on the iOS simulator against the
development Stalwart:

```sh
cd native && xcodebuild test -scheme NumoriMailNative -destination 'platform=iOS Simulator,name=iPhone 17 Pro'
```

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
- OAuth accounts give the core their refresh token. Access tokens are made
  and kept here, shared by the account's sessions, refreshed before they
  expire, and renewed once when a server refuses one; a rotated refresh
  token goes back to the app as a `credentials` event. The page never sees
  an access token: the code from the sign-in browser is exchanged here too.
  Token endpoints are fixed per provider (only the development Stalwart's
  can be given, and only on a loopback address).
- HTTPS (`http.rs`) is for the JavaScript JMAP and EWS transports, which run
  in the page on the phones: https only, the same verified or pinned TLS as
  IMAP, `via` to reach a server by another address without relaxing its
  name, and `channel`s that keep one connection each, for NTLM. Responses
  carry the certificate's RFC 5929 hash for NTLM's channel binding.
