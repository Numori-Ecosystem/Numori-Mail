//! The Numori Mail core for the phone apps: IMAP, POP3 and SMTP, with the
//! same behaviour as the desktop's transports (electron/mail), behind the
//! same session API (electron/mail/sessions.js), so the app's JavaScript
//! drives both the same way (app/mail/transports/ipc.js).
//!
//! The API is JSON in and out: requests as the app sends them over IPC, and
//! replies as `{ ok: true, value }` or `{ ok: false, error: { code, message,
//! details } }`. Message bytes travel as `{ "$bytes": "<base64>" }`.
//! Kotlin and Swift reach it through UniFFI (`MailCore`); the test harness
//! (src/bin/harness.rs) through stdin and stdout.

uniffi::setup_scaffolding!();

pub mod error;
pub mod message;
pub mod tls;
pub mod config;
pub mod imap;
pub mod smtp;
pub mod utf7;
pub mod certificate;
pub mod reachable;
pub mod http;
pub mod oauth;
pub mod check;
pub mod background;
pub mod pop3;
pub mod ffi;
pub mod sessions;
