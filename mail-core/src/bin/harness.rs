//! Test harness: the mail core over stdin and stdout, one JSON object per
//! line, so the app's JavaScript contract tests can drive it exactly as the
//! phone apps do (test adapter: app/mail/transports/__tests__/harnessCore.js).
//!
//!   in:  { "id": 1, "op": "open" | "call" | "idle" | "unidle" | "close" | "probeCertificate" | "test" | "reachable"
//!                       | "httpOpen" | "httpRequest" | "httpStream" | "httpUnstream" | "httpClose"
//!                       | "oauthExchange", "args": [...] }
//!   out: { "id": 1, "reply": "<the reply JSON>" }   and   { "event": { … } }

use numori_mail_core::sessions::Sessions;
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::Mutex;

#[tokio::main]
async fn main() {
    let out = Arc::new(Mutex::new(tokio::io::stdout()));
    let write = {
        let out = out.clone();
        move |line: String| {
            let out = out.clone();
            tokio::spawn(async move {
                let mut out = out.lock().await;
                let _ = out.write_all(format!("{line}\n").as_bytes()).await;
                let _ = out.flush().await;
            });
        }
    };
    let events = write.clone();
    let sessions = Sessions::new(Arc::new(move |payload: Value| events(json!({ "event": payload }).to_string())));
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(request) = serde_json::from_str::<Value>(&line) else { continue };
        let sessions = sessions.clone();
        let write = write.clone();
        tokio::spawn(async move {
            let id = request["id"].clone();
            let arg = |i: usize| request["args"].get(i).and_then(Value::as_str).unwrap_or("").to_string();
            let reply = match request["op"].as_str().unwrap_or("") {
                "open" => sessions.open(&arg(0)).await,
                "call" => sessions.call(&arg(0), &arg(1), &arg(2)).await,
                "idle" => sessions.idle(&arg(0), &arg(1)).await,
                "unidle" => sessions.unidle(&arg(0), &arg(1)).await,
                "close" => sessions.close(&arg(0)).await,
                "probeCertificate" => sessions.probe_certificate(&arg(0)).await,
                "test" => sessions.test(&arg(0)).await,
                "reachable" => sessions.reachable(&arg(0)).await,
                "httpOpen" => sessions.http_open(&arg(0)).await,
                "httpRequest" => sessions.http_request(&arg(0), &arg(1)).await,
                "httpStream" => sessions.http_stream(&arg(0), &arg(1), &arg(2)).await,
                "httpUnstream" => sessions.http_unstream(&arg(0), &arg(1)).await,
                "httpClose" => sessions.http_close(&arg(0)).await,
                "oauthExchange" => sessions.oauth_exchange(&arg(0)).await,
                "checkInbox" => sessions.check_inbox(&arg(0), &arg(1)).await,
                "backgroundRun" => numori_mail_core::background::run(&arg(0)).await.to_string(),
                "backgroundMerge" => numori_mail_core::background::merge(&arg(0), &arg(1)),
                _ => r#"{"ok":false,"error":{"code":"PROTOCOL_ERROR","message":"Unknown op"}}"#.to_string(),
            };
            write(json!({ "id": id, "reply": reply }).to_string());
        });
    }
}
