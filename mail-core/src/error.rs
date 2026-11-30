//! Typed mail errors, with the same codes as app/mail/errors.js, so the app
//! handles a failure the same way whichever platform reported it.

use serde::Serialize;
use std::fmt;
use std::io;

#[derive(Debug, Clone, Serialize)]
pub struct MailError {
    pub code: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "serde_json::Value::is_null")]
    pub details: serde_json::Value,
}

pub type Result<T> = std::result::Result<T, MailError>;

pub mod code {
    pub const AUTH_FAILED: &str = "AUTH_FAILED";
    pub const AUTH_EXPIRED: &str = "AUTH_EXPIRED";
    pub const TLS_ERROR: &str = "TLS_ERROR";
    pub const CONNECT_FAILED: &str = "CONNECT_FAILED";
    pub const CONNECTION_LOST: &str = "CONNECTION_LOST";
    pub const TIMEOUT: &str = "TIMEOUT";
    pub const FOLDER_NOT_FOUND: &str = "FOLDER_NOT_FOUND";
    pub const MESSAGE_NOT_FOUND: &str = "MESSAGE_NOT_FOUND";
    pub const UNSUPPORTED: &str = "UNSUPPORTED";
    pub const QUOTA_EXCEEDED: &str = "QUOTA_EXCEEDED";
    pub const SEND_REJECTED: &str = "SEND_REJECTED";
    pub const SERVER_ERROR: &str = "SERVER_ERROR";
    pub const PROTOCOL_ERROR: &str = "PROTOCOL_ERROR";
}

impl MailError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        MailError { code, message: message.into(), details: serde_json::Value::Null }
    }

    pub fn with_details(mut self, details: serde_json::Value) -> Self {
        self.details = details;
        self
    }
}

impl fmt::Display for MailError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for MailError {}

/// Is this I/O error a TLS failure (certificate, handshake)?
fn is_tls(error: &io::Error) -> bool {
    error.get_ref().is_some_and(|inner| inner.downcast_ref::<rustls::Error>().is_some())
}

impl From<io::Error> for MailError {
    fn from(error: io::Error) -> Self {
        use io::ErrorKind::*;
        if is_tls(&error) {
            return MailError::new(code::TLS_ERROR, error.to_string());
        }
        let code = match error.kind() {
            ConnectionRefused | NotFound | AddrNotAvailable | HostUnreachable | NetworkUnreachable => {
                code::CONNECT_FAILED
            }
            TimedOut => code::TIMEOUT,
            _ => code::CONNECTION_LOST,
        };
        MailError::new(code, error.to_string())
    }
}

impl From<async_imap::error::Error> for MailError {
    fn from(error: async_imap::error::Error) -> Self {
        use async_imap::error::Error::*;
        match error {
            Io(e) => e.into(),
            ConnectionLost => MailError::new(code::CONNECTION_LOST, "Connection lost"),
            No(message) => {
                let lower = message.to_lowercase();
                if lower.contains("overquota") || lower.contains("quota") {
                    MailError::new(code::QUOTA_EXCEEDED, message)
                } else if lower.contains("nonexistent") || lower.contains("not exist") || lower.contains("no such") {
                    MailError::new(code::FOLDER_NOT_FOUND, message)
                } else {
                    MailError::new(code::SERVER_ERROR, message)
                }
            }
            Bad(message) => MailError::new(code::PROTOCOL_ERROR, message),
            other => MailError::new(code::PROTOCOL_ERROR, other.to_string()),
        }
    }
}
