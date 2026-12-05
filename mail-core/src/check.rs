//! The phones' background check for new mail (Android WorkManager, iOS
//! background app refresh): sign in to an IMAP inbox, see whether anything
//! arrived since a known point, sign out. Only what a notification needs is
//! fetched: envelopes, no bodies.
//!
//! The state is the inbox's UIDVALIDITY and UIDNEXT. Without one, or when
//! UIDVALIDITY changed, the call only records where the inbox stands: what
//! is already there is not news.

use crate::config::{AccountConfig, Auth};
use crate::error::{code, MailError, Result};
use crate::imap::Imap;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// At most this many new messages are reported (the newest).
const MAX_REPORTED: usize = 20;
const TIMEOUT: Duration = Duration::from_secs(60);

/// `config`: an IMAP account as for `open`. `state`: `{ path, uidValidity?, uidNext? }`.
/// → `{ state: { path, uidValidity, uidNext }, messages: [envelope…], credentials? }`
pub async fn check_inbox(config_json: &str, state_json: &str) -> Result<Value> {
    let mut config = AccountConfig::parse(config_json)?;
    if config.protocol != "imap" {
        return Err(MailError::new(code::UNSUPPORTED, "Background checks are for IMAP accounts"));
    }
    let state: Value = serde_json::from_str(state_json).map_err(|_| MailError::new(code::PROTOCOL_ERROR, "Invalid state"))?;
    let path = crate::config::path_arg(&[state.get("path").cloned().unwrap_or(Value::Null)], 0)?;
    let known_validity = state.get("uidValidity").and_then(|v| v.as_str().map(str::to_string).or_else(|| v.as_u64().map(|n| n.to_string())));
    let known_next = state.get("uidNext").and_then(Value::as_u64);

    // A refresh token the provider rotates during the check goes back with the result.
    let rotated: Arc<Mutex<Option<String>>> = Arc::default();
    let keep = rotated.clone();
    config.auth.set_rotate(Arc::new(move |token| *keep.lock().unwrap() = Some(token)));
    let provider = match &config.auth {
        Auth::OAuth2 { provider, .. } => provider.clone(),
        _ => None,
    };

    let imap = Imap::new(config.incoming, None, config.auth, Arc::new(|_| {}));
    let work = async {
        imap.call("connect", &[]).await?;
        let status = imap.call("status", &[json!(path)]).await?;
        let validity = status.get("uidValidity").map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()));
        let next = status.get("uidNext").and_then(Value::as_u64);
        let mut messages = vec![];
        if let (Some(known_next), Some(next), true) = (known_next, next, known_validity.is_some() && known_validity == validity) {
            if next > known_next {
                let found = imap.call("fetchEnvelopes", &[json!(path), json!({ "after": known_next.saturating_sub(1) })]).await?;
                let mut list: Vec<Value> = found.as_array().cloned().unwrap_or_default();
                list.retain(|e| e.get("uid").and_then(Value::as_u64).is_some_and(|uid| uid >= known_next));
                list.sort_by_key(|e| std::cmp::Reverse(e.get("uid").and_then(Value::as_u64).unwrap_or(0)));
                list.truncate(MAX_REPORTED);
                messages = list;
            }
        }
        Ok::<_, MailError>(json!({
            "state": { "path": path, "uidValidity": validity, "uidNext": next },
            "messages": messages,
        }))
    };
    let outcome = tokio::time::timeout(TIMEOUT, work).await.unwrap_or_else(|_| Err(MailError::new(code::TIMEOUT, "The check took too long")));
    imap.close().await;
    let mut result = outcome?;
    if let (Some(token), Some(provider)) = (rotated.lock().unwrap().take(), provider) {
        result["credentials"] = json!({ "method": "oauth2", "provider": provider, "refreshToken": token });
    }
    Ok(result)
}
