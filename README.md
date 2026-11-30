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

### Platforms

macOS, Windows and Linux (Electron), Android and iOS (Capacitor). There is
deliberately no web build: a browser cannot open the connections mail
protocols need, so a web version would require our servers to relay your mail.

### Protocols

| Protocol            | Status                                                           |
| ------------------- | ---------------------------------------------------------------- |
| IMAP, SMTP          | Planned for the first release                                    |
| POP3                | Planned for the first release                                    |
| JMAP                | Planned for the first release                                    |
| Exchange (EWS)      | On-premises Exchange Server only                                 |
| Exchange ActiveSync | Not yet — it needs a Microsoft licence. We plan to add it later. |

Microsoft 365 and Outlook.com accounts connect over IMAP and SMTP with OAuth.
Microsoft starts blocking EWS in Exchange Online on 1 October 2026.

## Prerequisites

- Node.js >= 22.5.0
- Docker, for the development database and mail server

## Getting started

```bash
npm install
cp .env.example .env
npm run dev:db       # PostgreSQL on 5433, Stalwart mail server (see below)
npm run dev          # http://localhost:3000
```

### Development mail server

`docker-compose.dev.yml` runs [Stalwart](https://stalw.art), which speaks
IMAP, POP3, SMTP and JMAP. Its ports are offset by 10000 (IMAP 10143/10993,
SMTP 10587/10465, POP3 10110/10995, HTTP and JMAP 18080). The admin password
is printed on first start:

```bash
docker logs numori-mail-stalwart-dev
```

### Working on numori-ui at the same time

```bash
# in ../numori-ui
npm link
# in this repository
npm link numori-ui
```

## Scripts

| Script                | What it does                           |
| --------------------- | -------------------------------------- |
| `npm run dev`         | Dev server on `0.0.0.0:3000`           |
| `npm run dev:db`      | Start PostgreSQL and Stalwart          |
| `npm run dev:db:stop` | Stop them                              |
| `npm run build`       | Build the SPA and the account API      |
| `npm run generate`    | Static SPA build (`.output/public`)    |
| `npm run lint`        | ESLint, zero warnings tolerated        |
| `npm run format`      | Prettier over everything except `.vue` |
| `npm test`            | Vitest                                 |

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
`app/mail/__tests__/contract.js`. The mock passes it in `npm test`.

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
