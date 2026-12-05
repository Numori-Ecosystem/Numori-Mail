//! The phones' background check for new mail, from start to the
//! notifications to post: what the Android worker and the iOS background
//! refresh run while the app is not open. The same rules as the app's own
//! notifications (app/mail/notifications.js), so a message is told once,
//! the same way, whichever noticed it.
//!
//! The app hands the native side a snapshot (`setBackgroundChecks`): the
//! IMAP accounts to check, with their settings and credentials, where each
//! inbox stood, the user's notification settings, and the words to use.
//! The native side keeps it encrypted (Android Keystore, iOS Keychain) and
//! runs `run` on it; `run` returns the updated snapshot, the notifications,
//! and what the app should learn next time it opens (keys notified, refresh
//! tokens a provider rotated). Each notification names the keys it tells,
//! so the native side can claim them first: whichever of the app and the
//! background check claims a message first announces it, the other not.

use crate::check;
use serde_json::{json, Value};
use std::collections::HashSet;

/// Older than this is not news (notifications.js RECENT_MS).
const RECENT_MS: u64 = 2 * 24 * 60 * 60 * 1000;
/// Up to this many from one account are told one by one (MAX_SINGLE).
const MAX_SINGLE: usize = 3;
/// Keys remembered (REMEMBER).
const REMEMBER: usize = 500;

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// What a message is remembered as (notifications.js notificationKey).
fn key(account_id: &str, folder_id: &str, envelope: &Value) -> String {
    match envelope.get("messageId").and_then(Value::as_str).filter(|m| !m.is_empty()) {
        Some(message_id) => format!("{account_id}|{message_id}"),
        None => format!("{account_id}|{folder_id}:{}", envelope.get("uid").map(Value::to_string).unwrap_or_default()),
    }
}

fn encode(value: &str) -> String {
    value
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn open_url(account_id: &str, message_id: Option<&str>) -> String {
    match message_id {
        Some(id) => format!("mail.numori.app://open?account={}&message={}", encode(account_id), encode(id)),
        None => format!("mail.numori.app://open?account={}", encode(account_id)),
    }
}

/// The notifications for one account's news (notifications.js notificationsFor).
fn notifications_for(account: &Value, news: &[(String, &Value)], snapshot: &Value) -> Vec<Value> {
    if news.is_empty() {
        return vec![];
    }
    let strings = &snapshot["strings"];
    let account_id = text(account, "id");
    let folder_id = text(account, "folderId");
    let preview = snapshot.get("preview").and_then(Value::as_bool).unwrap_or(true);
    let multiple = snapshot.get("multiple").and_then(Value::as_bool).unwrap_or(false);
    let place = if multiple { text(account, "name") } else { "" };
    let row_id = |e: &Value| format!("{folder_id}:{}", e.get("uid").map(Value::to_string).unwrap_or_default());
    if news.len() > MAX_SINGLE || !preview {
        let count = news.len();
        let title = if count == 1 { text(strings, "newMailOne").to_string() } else { text(strings, "newMailMany").replace("{count}", &count.to_string()) };
        let only = (count == 1).then(|| row_id(news[0].1));
        return vec![json!({
            "id": format!("{account_id}|summary"),
            "title": title,
            "body": place,
            "url": open_url(account_id, only.as_deref()),
            "accountId": account_id,
            "keys": news.iter().map(|(k, _)| k.clone()).collect::<Vec<_>>(),
        })];
    }
    news.iter()
        .map(|(k, e)| {
            let from = &e["from"];
            let sender = [text(from, "name"), text(from, "address")].into_iter().find(|s| !s.is_empty()).unwrap_or(text(strings, "unknownSender"));
            let subject = Some(text(e, "subject")).filter(|s| !s.is_empty()).unwrap_or(text(strings, "noSubject"));
            let id = row_id(e);
            json!({
                "id": id,
                "title": sender,
                "body": if place.is_empty() { subject.to_string() } else { format!("{subject}\n{place}") },
                "url": open_url(account_id, Some(&id)),
                "accountId": account_id,
                "keys": [k],
            })
        })
        .collect()
}

/// A new snapshot from the app, keeping what the native side learned since:
/// the keys it notified, and an inbox's position when it is further along.
pub fn merge(old_json: &str, new_json: &str) -> String {
    let old: Value = serde_json::from_str(old_json).unwrap_or(Value::Null);
    let Ok(mut new) = serde_json::from_str::<Value>(new_json) else { return old_json.to_string() };
    let mut notified: Vec<Value> = old["notified"].as_array().cloned().unwrap_or_default();
    for k in new["notified"].as_array().cloned().unwrap_or_default() {
        if !notified.contains(&k) {
            notified.push(k);
        }
    }
    let skip = notified.len().saturating_sub(REMEMBER);
    new["notified"] = Value::Array(notified.into_iter().skip(skip).collect());
    if let Some(accounts) = new["accounts"].as_array_mut() {
        for account in accounts {
            let previous = old["accounts"].as_array().and_then(|list| list.iter().find(|a| a["id"] == account["id"]));
            let Some(previous) = previous else { continue };
            let (was, is) = (&previous["state"], &account["state"]);
            let same_inbox = was["path"] == is["path"] && was["uidValidity"] == is["uidValidity"];
            if same_inbox && was["uidNext"].as_u64() > is["uidNext"].as_u64() {
                account["state"]["uidNext"] = was["uidNext"].clone();
            }
        }
    }
    new.to_string()
}

/// Check every account in the snapshot.
/// → `{ snapshot, notifications: [...], updates: { notified: [...], credentials: [{ accountId, auth }] }, errors: [...] }`
pub async fn run(snapshot_json: &str) -> Value {
    let Ok(mut snapshot) = serde_json::from_str::<Value>(snapshot_json) else {
        return json!({ "snapshot": null, "notifications": [], "updates": { "notified": [], "credentials": [] }, "errors": ["Invalid snapshot"] });
    };
    let now = now_ms();
    let mut known: Vec<String> = snapshot["notified"].as_array().map(|l| l.iter().filter_map(|k| k.as_str().map(str::to_string)).collect()).unwrap_or_default();
    let mut seen: HashSet<String> = known.iter().cloned().collect();
    let mut notifications = vec![];
    let mut notified = vec![];
    let mut credentials = vec![];
    let mut errors = vec![];
    let accounts = snapshot["accounts"].as_array().cloned().unwrap_or_default();
    let mut updated = vec![];
    for mut account in accounts {
        let account_id = text(&account, "id").to_string();
        let folder_id = text(&account, "folderId").to_string();
        let own: HashSet<String> = account["own"].as_array().map(|l| l.iter().filter_map(|a| a.as_str().map(str::to_lowercase)).collect()).unwrap_or_default();
        match check::check_inbox(&account["config"].to_string(), &account["state"].to_string()).await {
            Ok(result) => {
                account["state"] = result["state"].clone();
                if let Some(rotated) = result.get("credentials") {
                    if let Some(token) = rotated.get("refreshToken") {
                        account["config"]["auth"]["refreshToken"] = token.clone();
                    }
                    let mut auth = account["config"]["auth"].clone();
                    if let Some(map) = auth.as_object_mut() {
                        map.remove("tokenUrl");
                        map.remove("trustedCertificate");
                    }
                    credentials.push(json!({ "accountId": account_id, "auth": auth }));
                }
                let mut news = vec![];
                for envelope in result["messages"].as_array().into_iter().flatten() {
                    let k = key(&account_id, &folder_id, envelope);
                    let unread = envelope["flags"].get("seen").and_then(Value::as_bool) != Some(true);
                    let from = text(&envelope["from"], "address").to_lowercase();
                    let date = envelope["date"].as_u64().unwrap_or(now);
                    if unread && !own.contains(&from) && date + RECENT_MS >= now && !seen.contains(&k) {
                        news.push((k, envelope));
                    }
                }
                for (k, _) in &news {
                    seen.insert(k.clone());
                    known.push(k.clone());
                    notified.push(k.clone());
                }
                notifications.extend(notifications_for(&account, &news, &snapshot));
            }
            Err(e) => errors.push(json!({ "accountId": account_id, "code": e.code, "message": e.message })),
        }
        updated.push(account);
    }
    snapshot["accounts"] = Value::Array(updated);
    let skip = known.len().saturating_sub(REMEMBER);
    snapshot["notified"] = json!(known.into_iter().skip(skip).collect::<Vec<_>>());
    json!({
        "snapshot": snapshot,
        "notifications": notifications,
        "updates": { "notified": notified, "credentials": credentials },
        "errors": errors,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(preview: bool) -> Value {
        json!({
            "preview": preview,
            "multiple": true,
            "strings": { "newMailOne": "1 new message", "newMailMany": "{count} new messages", "noSubject": "(no subject)", "unknownSender": "Unknown" },
            "accounts": [],
        })
    }

    #[test]
    fn says_what_the_app_would_say() {
        let account = json!({ "id": "a1", "name": "Work", "folderId": "a1:INBOX" });
        let e = json!({ "uid": 7, "subject": "", "from": { "name": "", "address": "ana@example.net" } });
        let news = vec![("k".to_string(), &e)];
        let one = notifications_for(&account, &news, &snapshot(true));
        assert_eq!(one[0]["id"], "a1:INBOX:7");
        assert_eq!(one[0]["title"], "ana@example.net");
        assert_eq!(one[0]["body"], "(no subject)\nWork");
        assert_eq!(one[0]["url"], "mail.numori.app://open?account=a1&message=a1%3AINBOX%3A7");
        let hidden = notifications_for(&account, &news, &snapshot(false));
        assert_eq!(hidden[0]["title"], "1 new message");
        assert!(!hidden[0].to_string().contains("ana@"));
        let many: Vec<(String, &Value)> = (0..4).map(|i| (i.to_string(), &e)).collect();
        let summary = notifications_for(&account, &many, &snapshot(true));
        assert_eq!(summary.len(), 1);
        assert_eq!(summary[0]["title"], "4 new messages");
        assert_eq!(summary[0]["url"], "mail.numori.app://open?account=a1");
        assert_eq!(summary[0]["keys"].as_array().unwrap().len(), 4);
        assert_eq!(one[0]["keys"], json!(["k"]));
        assert!(notifications_for(&account, &[], &snapshot(false)).is_empty());
    }

    #[test]
    fn keys_match_the_app() {
        let e = json!({ "uid": 7, "messageId": "<x@y>" });
        assert_eq!(key("a1", "a1:INBOX", &e), "a1|<x@y>");
        assert_eq!(key("a1", "a1:INBOX", &json!({ "uid": 7 })), "a1|a1:INBOX:7");
    }

    #[test]
    fn a_new_snapshot_keeps_what_was_learned() {
        let old = json!({
            "notified": ["a|1", "a|2"],
            "accounts": [{ "id": "a", "state": { "path": "INBOX", "uidValidity": "5", "uidNext": 40 } }],
        });
        let new = json!({
            "notified": ["a|2", "a|3"],
            "accounts": [
                { "id": "a", "state": { "path": "INBOX", "uidValidity": "5", "uidNext": 30 } },
                { "id": "b", "state": { "path": "INBOX", "uidValidity": "1", "uidNext": 3 } },
            ],
        });
        let merged: Value = serde_json::from_str(&merge(&old.to_string(), &new.to_string())).unwrap();
        assert_eq!(merged["notified"], json!(["a|1", "a|2", "a|3"]));
        assert_eq!(merged["accounts"][0]["state"]["uidNext"], 40);
        assert_eq!(merged["accounts"][1]["state"]["uidNext"], 3);
        // A changed UIDVALIDITY is the app's to decide.
        let moved = json!({ "accounts": [{ "id": "a", "state": { "path": "INBOX", "uidValidity": "6", "uidNext": 2 } }] });
        let merged: Value = serde_json::from_str(&merge(&old.to_string(), &moved.to_string())).unwrap();
        assert_eq!(merged["accounts"][0]["state"]["uidNext"], 2);
    }
}
