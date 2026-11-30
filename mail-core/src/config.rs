//! Account configuration, as the app sends it (the same shape and rules as
//! electron/mail/sessions.js `sanitiseConfig`), and the JSON helpers for
//! message bytes.

use crate::error::{code, MailError, Result};
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Security {
    Tls,
    Starttls,
    None,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Server {
    pub host: String,
    pub port: u16,
    pub security: Security,
    #[serde(default)]
    pub username: String,
    #[serde(default, rename = "trustedCertificate")]
    pub trusted_certificate: Option<String>,
}

#[derive(Clone, Deserialize)]
#[serde(tag = "method")]
pub enum Auth {
    #[serde(rename = "password")]
    Password { password: String },
    /// An access token the app obtained (OAuth: XOAUTH2 / OAUTHBEARER).
    #[serde(rename = "oauth2")]
    OAuth2 {
        #[serde(rename = "accessToken")]
        access_token: String,
    },
}

impl std::fmt::Debug for Auth {
    // Never print credentials.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Auth::Password { .. } => write!(f, "Password(…)"),
            Auth::OAuth2 { .. } => write!(f, "OAuth2(…)"),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct AccountConfig {
    pub protocol: String,
    pub incoming: Server,
    #[serde(default)]
    pub outgoing: Option<Server>,
    pub auth: Auth,
}

fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host.chars().all(|c| c.is_ascii_alphanumeric() || ".:[]-".contains(c))
}

fn check_server(s: &Server) -> Result<()> {
    if !valid_host(&s.host) || s.port == 0 || s.username.len() > 320 {
        return Err(MailError::new(code::PROTOCOL_ERROR, "Invalid account configuration"));
    }
    if s.trusted_certificate.as_ref().is_some_and(|c| c.len() >= 20_000) {
        return Err(MailError::new(code::PROTOCOL_ERROR, "Invalid trusted certificate"));
    }
    Ok(())
}

impl AccountConfig {
    pub fn parse(json: &str) -> Result<Self> {
        let config: AccountConfig = serde_json::from_str(json)
            .map_err(|e| MailError::new(code::PROTOCOL_ERROR, format!("Invalid account configuration: {e}")))?;
        if !matches!(config.protocol.as_str(), "imap" | "pop3") {
            return Err(MailError::new(code::UNSUPPORTED, format!("No {} support", config.protocol)));
        }
        check_server(&config.incoming)?;
        if let Some(out) = &config.outgoing {
            check_server(out)?;
        }
        Ok(config)
    }
}

pub fn pinned(server: &Server) -> Option<&str> {
    server.trusted_certificate.as_deref().filter(|c| !c.is_empty())
}

// ── Bytes in JSON ──

/// `{ "$bytes": "<base64>" }` → bytes.
pub fn bytes_from(value: &Value) -> Result<Vec<u8>> {
    let text = value
        .get("$bytes")
        .and_then(Value::as_str)
        .ok_or_else(|| MailError::new(code::PROTOCOL_ERROR, "Expected bytes"))?;
    base64::engine::general_purpose::STANDARD
        .decode(text)
        .map_err(|_| MailError::new(code::PROTOCOL_ERROR, "Invalid base64"))
}

pub fn bytes_to(bytes: &[u8]) -> Value {
    json!({ "$bytes": base64::engine::general_purpose::STANDARD.encode(bytes) })
}

/// A UID as the app passes it: a number (IMAP) or a string (POP3 UIDL).
pub fn uid_number(value: &Value) -> Option<u32> {
    match value {
        Value::Number(n) => n.as_u64().and_then(|n| u32::try_from(n).ok()),
        Value::String(s) => s.parse().ok(),
        _ => None,
    }
}

/// Checks on arguments, mirroring the desktop's allowlist (sessions.js).
pub fn path_arg(args: &[Value], index: usize) -> Result<String> {
    match args.get(index).and_then(Value::as_str) {
        Some(p) if !p.is_empty() && p.len() <= 1024 => Ok(p.to_string()),
        _ => Err(MailError::new(code::PROTOCOL_ERROR, "Invalid folder path")),
    }
}

pub fn uids_arg(args: &[Value], index: usize) -> Result<Vec<Value>> {
    match args.get(index).and_then(Value::as_array) {
        Some(list) if list.len() <= 100_000 => Ok(list.clone()),
        _ => Err(MailError::new(code::PROTOCOL_ERROR, "Invalid UID list")),
    }
}

pub fn object_arg(args: &[Value], index: usize) -> Value {
    match args.get(index) {
        Some(Value::Object(_)) => args[index].clone(),
        _ => json!({}),
    }
}

pub fn flags_arg(value: Option<&Value>) -> Result<Vec<String>> {
    let Some(value) = value else { return Ok(vec![]) };
    let list = value.as_array().ok_or_else(|| MailError::new(code::PROTOCOL_ERROR, "Invalid flags"))?;
    if list.len() > 64 {
        return Err(MailError::new(code::PROTOCOL_ERROR, "Too many flags"));
    }
    list.iter()
        .map(|f| match f.as_str() {
            // Atoms only: no spaces, brackets, quotes or line breaks.
            Some(s) if !s.is_empty() && s.len() <= 128 && s.chars().all(|c| c.is_ascii_graphic() && !"(){]\"%*".contains(c)) => {
                Ok(s.to_string())
            }
            _ => Err(MailError::new(code::PROTOCOL_ERROR, "Invalid flag")),
        })
        .collect()
}
