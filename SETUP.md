# Setting up Numori Mail for release

Everything outside this repository that a release of Numori Mail needs: the
tools, the server, the accounts with Microsoft, Google, Apple and Google
Play, the keys, and the build commands. Development needs only the first
section and the [README](README.md#getting-started).

Values in `CAPITALS` are environment variables. They are listed in
[`.env.example`](.env.example) as well.

## 1. Tools

| Tool                          | For                                    | Notes                                                                                                                               |
| ----------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Node.js 22.5 or later         | Everything                             | 24 is used for the server image.                                                                                                    |
| Docker                        | The development servers; the API image | Docker Desktop on macOS.                                                                                                            |
| rustup, Rust 1.98 or later    | The phone apps' mail core              | Homebrew's `rust` has no phone targets. Homebrew's `rustup` works and can sit next to it.                                           |
| Rust phone targets, cargo-ndk | The phone apps                         | See below.                                                                                                                          |
| Android Studio                | The Android app                        | Android SDK 36, an NDK, and a JDK 21 (Gradle 8.14 does not run on Java 25; Android Studio's own JDK or JetBrains Runtime 21 works). |
| Xcode 27 or later, on macOS   | The iOS app                            | With an iOS simulator runtime for testing.                                                                                          |

Installing the Rust parts with Homebrew:

```bash
brew install rustup
export PATH="$(brew --prefix rustup)/bin:$PATH"   # add to your shell profile
rustup toolchain install stable --profile minimal --component clippy
rustup default stable
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
cargo install cargo-ndk --locked
```

In Android Studio, open Settings → Languages & Frameworks → Android SDK →
SDK Tools and install **NDK (Side by side)**. `scripts/mail-core.mjs` uses
the newest NDK in the SDK, or `ANDROID_NDK_HOME` if set.

If Gradle complains about the Java version, point it at a JDK 21:

```bash
export JAVA_HOME=$(/usr/libexec/java_home -v 21)
```

## 2. The Numori account server

The optional Numori account (sign-in, plans, encrypted sync of account
settings) is the Nitro API in `server/`. It never connects to anyone's mail
server and cannot read what it stores.

1. Pick a host name for it, for example `mail.numori.app`, with a TLS
   certificate. Run it behind a reverse proxy (Caddy, nginx, Traefik) that
   terminates HTTPS and forwards to port 3000.
2. Create a `.env` next to `docker-compose.yml`:

   ```bash
   JWT_SECRET=$(openssl rand -hex 32)   # paste the value, keep it secret
   POSTGRES_USER=numori_mail
   POSTGRES_PASSWORD=$(openssl rand -hex 24)
   POSTGRES_DB=numori_mail
   SMTP_HOST=smtp.example.com          # for sign-up codes and password recovery
   SMTP_PORT=587
   SMTP_SECURE=false
   SMTP_USER=…
   SMTP_PASS=…
   SMTP_FROM=noreply@numori.app
   ```

   `JWT_SECRET` signs sessions: changing it signs everyone out. Without
   `SMTP_HOST` the server only logs the emails it would send.
   `CORS_ORIGINS` can stay empty: the apps' own origins (`app://.` for the
   desktop, `https://localhost` and `capacitor://localhost` for the phones)
   are always allowed, and there is no web version.

3. Start it: `docker compose up -d --build`. The tables are created on first
   start.
4. Plans: until billing exists, set an account's plan by hand. Google sign-in
   is on the paid plan.

   ```bash
   node scripts/set-plan.mjs someone@example.com paid
   ```

5. Back up the Postgres volume (`postgres_data`). It holds accounts and the
   encrypted settings; losing it means people sign in again and their
   devices upload their settings again.

Every app build then needs the server's address:
`NUXT_PUBLIC_API_BASE=https://mail.numori.app`. A build without it has no
Numori account.

## 3. Signing in with Microsoft

One Entra app registration serves the desktop and the phones.

1. Sign in to the [Microsoft Entra admin centre](https://entra.microsoft.com)
   with the account that will own the app. Go to **Applications → App
   registrations → New registration**.
2. Name: `Numori Mail`. Supported account types: **Accounts in any
   organizational directory and personal Microsoft accounts**. Leave the
   redirect URI empty for now. Register.
3. Copy the **Application (client) ID**: that is
   `NUMORI_MICROSOFT_CLIENT_ID`.
4. **Authentication → Add a platform → Mobile and desktop applications.**
   Add these two custom redirect URIs, then save:
   - `http://localhost` (the desktop app; any port matches)
   - `mail.numori.app://oauth2redirect` (the phone apps)
5. **API permissions → Add a permission → APIs my organization uses**, search
   for **Office 365 Exchange Online**, choose **Delegated permissions**, and
   tick `IMAP.AccessAsUser.All` and `SMTP.Send`. Add **Microsoft Graph →
   Delegated** `offline_access`, `openid` and `email` as well. Do not grant
   admin consent: each user consents for themselves.
6. **Branding & properties:** set the publisher domain to `numori.app`, the
   home page, terms and privacy statement URLs, and a logo.
7. **Publisher verification:** link a verified Microsoft Partner Network
   account (Branding & properties → Publisher verification). Without it,
   many organisations do not let their users consent to a multi-tenant app.
8. No client secret: the app is a public client.

Accounts at Microsoft 365 organisations may still need their administrator
to allow the app, or to turn on IMAP/SMTP AUTH for the mailbox.

## 4. Signing in with Google

Google sign-in is offered on the desktop and on iOS, to paid accounts.
Google does not allow app redirects for Android clients, so Android uses an
app password for Gmail and needs no client.

1. In the [Google Cloud console](https://console.cloud.google.com), create a
   project, for example `numori-mail`.
2. **APIs & Services → OAuth consent screen** (Google Auth Platform →
   Branding): user type **External**; app name `Numori Mail`; support email;
   logo; home page, privacy policy and terms URLs on `numori.app`; add
   `numori.app` as an authorised domain (verify it in Search Console if
   asked).
3. **Data access → Add or remove scopes:** `https://mail.google.com/`,
   `openid` and `email`. The first is a restricted scope (full Gmail access;
   Gmail has no narrower one for IMAP).
4. **Clients → Create client:**
   - **Desktop app**, named `Numori Mail desktop`. Copy the client ID and
     secret: `NUMORI_GOOGLE_CLIENT_ID` and `NUMORI_GOOGLE_CLIENT_SECRET`.
     Google documents the secret of a desktop client as not secret; the
     token endpoint asks for it all the same.
   - **iOS**, named `Numori Mail iOS`, bundle ID `mail.numori.app`. Copy the
     client ID: `NUMORI_GOOGLE_IOS_CLIENT_ID`. It has no secret.
5. While the app is in **Testing**, add up to 100 test users under
   **Audience**. Their refresh tokens expire after seven days.
6. To publish, submit the app for verification (**Verification centre**).
   Because of the restricted scope Google requires:
   - a demonstration video of the sign-in and of how mail is used;
   - a privacy policy that says the mail stays on the device and is never
     sent to Numori;
   - a **CASA** security assessment by an authorised lab, repeated every
     year. This is the cost that keeps Google sign-in on the paid plan.
7. After the first test build: sign in with a test user on an iPhone. The
   app redirects to `mail.numori.app:/oauth2redirect`. If Google answers
   `redirect_uri_mismatch` there, the iOS client needs Google's
   reversed-client-ID scheme instead; tell the developers, as that is a code
   change.

A Google account added on the desktop signs in again on an iPhone (the
desktop client's secret is not on the phone). Microsoft accounts move
between devices as they are.

## 5. Versions

The version in `package.json` is the app's version everywhere. Bump it with
npm, which also updates the Android and iOS projects
(`scripts/native-version.mjs`):

```bash
npm version 0.2.0
```

The phones' build number is major × 10000 + minor × 100 + patch (0.2.0 →
200), so it always grows, as both stores require. Resubmitting the same
version to a store needs a patch bump.

## 6. The desktop app

Required in `icons/` before the first build: `icon.png` (1024 × 1024),
`icon.icns` (macOS) and `icon.ico` (Windows). The folder is not in the
repository yet.

```bash
export NUXT_PUBLIC_API_BASE=https://mail.numori.app
export NUMORI_MICROSOFT_CLIENT_ID=…
export NUMORI_GOOGLE_CLIENT_ID=… NUMORI_GOOGLE_CLIENT_SECRET=…
npm run build:desktop        # output in dist-electron/
```

This builds the page, bundles the main process into `electron-dist/`
(`scripts/bundle-main.mjs`), and packages both, with no node_modules. To try
a package without signing it: `CSC_IDENTITY_AUTO_DISCOVERY=false npx
electron-builder --config electron-builder.config.js --dir` after
`npx nuxt generate && node scripts/bundle-main.mjs`.

A provider without a client ID is not offered by the build.

### macOS signing and notarisation

1. Join the [Apple Developer Program](https://developer.apple.com/programs/).
2. In Certificates, IDs & Profiles create a **Developer ID Application**
   certificate. Install it in the build machine's keychain, or export it as
   a `.p12` and set `CSC_LINK=/path/to/cert.p12` and `CSC_KEY_PASSWORD`.
3. For notarisation, create an app-specific password at
   [account.apple.com](https://account.apple.com) and set `APPLE_ID`,
   `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`. (Or an App Store
   Connect API key: `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`.)
4. `npm run build:desktop` then signs and notarises the `.dmg` and `.zip`.

### Windows signing

Buy a code-signing certificate (an EV certificate avoids SmartScreen
warnings from the first download). For a `.pfx`, set `WIN_CSC_LINK` and
`WIN_CSC_KEY_PASSWORD`. Certificates on a hardware token or in a cloud HSM
need electron-builder's `win.signtoolOptions` instead.

### Linux

No signing. The build makes an AppImage and an RPM; the Flatpak needs its
manifest submitted to Flathub separately.

## 7. The phone apps

Both builds start the same way:

```bash
export NUXT_PUBLIC_API_BASE=https://mail.numori.app
export NUMORI_MICROSOFT_CLIENT_ID=…
export NUMORI_GOOGLE_IOS_CLIENT_ID=…
npm run build:phones   # versions, the Rust core for both, the SPA, cap sync
```

The client IDs are baked into the app page at this step; changing them
means building again.

### Android (Google Play)

1. Create a [Google Play Console](https://play.google.com/console) developer
   account, then an app with package name **`mail.numori.app`**.
2. Create an upload key once, keep it outside the repository and back it up
   (`*.jks` files are ignored by git):

   ```bash
   keytool -genkeypair -v -keystore ~/keys/numori-mail-upload.jks \
     -keyalg RSA -keysize 4096 -validity 10000 -alias numori-mail
   ```

3. Build a signed App Bundle:

   ```bash
   npx cap build android --androidreleasetype AAB \
     --keystorepath ~/keys/numori-mail-upload.jks --keystorealias numori-mail \
     --keystorepass … --keystorealiaspass …
   ```

   The signed bundle is `android/app/build/outputs/bundle/release/app-release-signed.aab`.

4. Upload it to an internal testing track first. Accept **Play App
   Signing**: Google keeps the app signing key, and a lost upload key can be
   replaced.
5. Store listing, content rating, the data-safety form (mail is stored on the
   device and sent only to the user's own mail servers; account settings are
   synced end-to-end encrypted when the user has a Numori account), and the
   privacy policy URL.

   The app asks for the notification permission (Android 13 and later) and
   runs a periodic background check (WorkManager) for new mail; neither
   needs a declaration in Play Console. Notifications are made on the
   device, so the data-safety form does not change for them.

The native libraries are built for 16 KB memory pages, which Google Play
requires. The target SDK is 36.

### iOS (App Store)

1. In the Apple Developer account, **Identifiers → +**, App ID
   **`mail.numori.app`**. No extra capabilities are needed yet.
2. In [App Store Connect](https://appstoreconnect.apple.com), **Apps → +**,
   with that bundle ID.
3. `npm run open:ios`. In Xcode, select the **App** target → **Signing &
   Capabilities**, tick _Automatically manage signing_ and choose the team.
4. Choose **Any iOS Device**, then **Product → Archive**, then **Distribute
   App → App Store Connect**.
5. In App Store Connect: the app privacy answers (as for Google Play above),
   screenshots, and the export compliance question: the app uses encryption,
   and only standard encryption (TLS), which is exempt.
6. Test with TestFlight before submitting for review.

The app uses background app refresh (`UIBackgroundModes: fetch`, task
`mail.numori.app.check`) to check IMAP inboxes for new mail while closed. In
App Review's notes, say so: it signs in to the user's own mail server and
posts a local notification; nothing goes to Numori.

The app asks for local network access, which self-hosted mail servers on a
LAN need; the wording is in `ios/App/App/Info.plist`
(`NSLocalNetworkUsageDescription`).

## 8. Before each release

- [ ] `npm test`, `npm run lint`, `npm run core:test` pass, with the
      development servers running (`npm run dev:db`, `npm run dev:mail:setup`,
      `npm run dev:exchange`) so the contract suites run instead of skipping.
- [ ] `npm run a11y` passes (with `npm run dev -- --port 3100` running).
- [ ] `npm run smime:roots`, and commit `app/mail/smime/roots.js` if it
      changed: the S/MIME root certificates, from Mozilla's list (CCADB),
      so authorities Mozilla added or distrusted since the last release are
      followed.
- [ ] `npm version x.y.z`, then update `CHANGELOG.md`.
- [ ] The account server is updated first if the release needs it.
- [ ] Desktop: built with the client IDs and `NUXT_PUBLIC_API_BASE`, signed,
      notarised; a test install signs in to an IMAP account and to Microsoft.
- [ ] Android: signed bundle on the internal track; test on a device.
- [ ] iOS: archive on TestFlight; test on a device, including Google sign-in
      on a paid account.
