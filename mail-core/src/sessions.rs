//! Sessions, as electron/mail/sessions.js keeps them: the app opens one per
//! account with its configuration, calls transport methods on it by name,
//! starts and stops push, and closes it. Events (push, a dropped connection)
//! go to one sink as `{ sessionId, type: 'idle' | 'close', … }`.
//!
//! Every reply is JSON: `{ ok: true, value }` or `{ ok: false, error }`.

use crate::certificate;
use crate::config::{AccountConfig, Auth};
use crate::http::Http;
use crate::oauth;
use crate::error::{code, MailError, Result};
use crate::imap::{Imap, Listener};
use crate::pop3::Pop3;
use crate::reachable;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;

pub type EventSink = Arc<dyn Fn(Value) + Send + Sync>;

/// Methods the app may call, as on the desktop (sessions.js METHODS).
const METHODS: &[&str] = &[
    "connect",
    "listFolders",
    "status",
    "fetchEnvelopes",
    "fetchFlags",
    "fetchRaw",
    "setFlags",
    "move",
    "copy",
    "remove",
    "append",
    "search",
    "send",
    "createFolder",
    "renameFolder",
    "deleteFolder",
];

#[derive(Clone)]
enum Transport {
    Imap(Arc<Imap>),
    Pop3(Arc<Pop3>),
}

impl Transport {
    async fn call(&self, method: &str, args: &[Value]) -> Result<Value> {
        match self {
            Transport::Imap(t) => t.call(method, args).await,
            Transport::Pop3(t) => t.call(method, args).await,
        }
    }
    async fn close(&self) {
        match self {
            Transport::Imap(t) => t.close().await,
            Transport::Pop3(t) => t.close().await,
        }
    }
    async fn verify_outgoing(&self) -> Result<()> {
        match self {
            Transport::Imap(t) => t.verify_outgoing().await,
            Transport::Pop3(t) => t.verify_outgoing().await,
        }
    }
}

struct Entry {
    transport: Transport,
    idles: HashMap<String, u64>,
}

pub fn reply(result: Result<Value>) -> String {
    match result {
        Ok(value) => json!({ "ok": true, "value": value }).to_string(),
        Err(e) => json!({ "ok": false, "error": { "code": e.code, "message": e.message, "details": e.details } }).to_string(),
    }
}

fn build(config: AccountConfig, on_close: Listener) -> Transport {
    match config.protocol.as_str() {
        "pop3" => Transport::Pop3(Pop3::new(config.incoming, config.outgoing, config.auth)),
        _ => Transport::Imap(Imap::new(config.incoming, config.outgoing, config.auth, on_close)),
    }
}

pub struct Sessions {
    map: Mutex<HashMap<String, Entry>>,
    /// HTTPS clients for the JavaScript JMAP and EWS transports (http.rs).
    https: Mutex<HashMap<String, Arc<Http>>>,
    sink: EventSink,
}

impl Sessions {
    pub fn new(sink: EventSink) -> Arc<Self> {
        Arc::new(Sessions { map: Mutex::new(HashMap::new()), https: Mutex::new(HashMap::new()), sink })
    }

    async fn transport(&self, id: &str) -> Result<Transport> {
        self.map
            .lock()
            .await
            .get(id)
            .map(|e| e.transport.clone())
            .ok_or_else(|| MailError::new(code::PROTOCOL_ERROR, "Unknown session"))
    }

    pub async fn open(&self, config_json: &str) -> String {
        reply(async {
            let mut config = AccountConfig::parse(config_json)?;
            let id = uuid::Uuid::new_v4().to_string();
            // A rotated refresh token goes back to the app, which stores it.
            if let Auth::OAuth2 { provider: Some(provider), .. } = &config.auth {
                let (sink, session_id, provider) = (self.sink.clone(), id.clone(), provider.clone());
                config.auth.set_rotate(Arc::new(move |refresh_token| {
                    sink(json!({
                        "sessionId": session_id,
                        "type": "credentials",
                        "auth": { "method": "oauth2", "provider": provider, "refreshToken": refresh_token },
                    }))
                }));
            }
            let sink = self.sink.clone();
            let session_id = id.clone();
            let on_close: Listener = Arc::new(move |error| sink(json!({ "sessionId": session_id, "type": "close", "error": error })));
            let transport = build(config, on_close);
            self.map.lock().await.insert(id.clone(), Entry { transport, idles: HashMap::new() });
            Ok(json!(id))
        }
        .await)
    }

    pub async fn call(&self, id: &str, method: &str, args_json: &str) -> String {
        reply(async {
            if !METHODS.contains(&method) {
                return Err(MailError::new(code::PROTOCOL_ERROR, format!("Refused {}", &method[..method.len().min(40)])));
            }
            let args: Vec<Value> =
                serde_json::from_str(args_json).map_err(|_| MailError::new(code::PROTOCOL_ERROR, "Arguments must be a list"))?;
            self.transport(id).await?.call(method, &args).await
        }
        .await)
    }

    pub async fn idle(&self, id: &str, path: &str) -> String {
        reply(async {
            if path.is_empty() || path.len() > 1024 {
                return Err(MailError::new(code::PROTOCOL_ERROR, "Invalid path"));
            }
            let Transport::Imap(imap) = self.transport(id).await? else {
                return Err(MailError::new(code::UNSUPPORTED, "POP3 has no push"));
            };
            let idle_id = uuid::Uuid::new_v4().to_string();
            let sink = self.sink.clone();
            let (session_id, event_idle) = (id.to_string(), idle_id.clone());
            let listener: Listener = Arc::new(move |event| {
                sink(json!({ "sessionId": session_id, "type": "idle", "idleId": event_idle, "event": event }))
            });
            let token = imap.idle(path, listener).await?;
            if let Some(entry) = self.map.lock().await.get_mut(id) {
                entry.idles.insert(idle_id.clone(), token);
            }
            Ok(json!(idle_id))
        }
        .await)
    }

    pub async fn unidle(&self, id: &str, idle_id: &str) -> String {
        reply(async {
            let (transport, token) = {
                let mut map = self.map.lock().await;
                let entry = map.get_mut(id).ok_or_else(|| MailError::new(code::PROTOCOL_ERROR, "Unknown session"))?;
                (entry.transport.clone(), entry.idles.remove(idle_id))
            };
            if let (Transport::Imap(imap), Some(token)) = (transport, token) {
                imap.unidle(token).await;
            }
            Ok(Value::Null)
        }
        .await)
    }

    pub async fn close(&self, id: &str) -> String {
        let entry = self.map.lock().await.remove(id);
        if let Some(entry) = entry {
            entry.transport.close().await;
        }
        reply(Ok(Value::Null))
    }

    /// `{ host, port, starttls? }` → the certificate's details.
    pub async fn probe_certificate(&self, server_json: &str) -> String {
        reply(async {
            let server: Value = serde_json::from_str(server_json).map_err(|_| MailError::new(code::PROTOCOL_ERROR, "Invalid server"))?;
            let host = server.get("host").and_then(Value::as_str).unwrap_or("");
            let port = server.get("port").and_then(Value::as_u64).and_then(|p| u16::try_from(p).ok()).unwrap_or(0);
            let starttls = server.get("starttls").and_then(Value::as_str);
            let valid_host = !host.is_empty() && host.len() <= 253 && host.chars().all(|c| c.is_ascii_alphanumeric() || ".:[]-".contains(c));
            if !valid_host || port == 0 || starttls.is_some_and(|k| !matches!(k, "imap" | "pop3" | "smtp")) {
                return Err(MailError::new(code::PROTOCOL_ERROR, "Invalid server"));
            }
            certificate::probe(host, port, starttls).await
        }
        .await)
    }

    /// `{ host, port, security }` → whether something answers there
    /// (account discovery). Always a reply with a boolean.
    pub async fn reachable(&self, server_json: &str) -> String {
        reply(async {
            let server: Value = serde_json::from_str(server_json).map_err(|_| MailError::new(code::PROTOCOL_ERROR, "Invalid server"))?;
            let host = server.get("host").and_then(Value::as_str).unwrap_or("");
            let port = server.get("port").and_then(Value::as_u64).and_then(|p| u16::try_from(p).ok()).unwrap_or(0);
            let valid_host = !host.is_empty() && host.len() <= 253 && host.chars().all(|c| c.is_ascii_alphanumeric() || ".:[]-".contains(c));
            if !valid_host || port == 0 {
                return Ok(json!(false));
            }
            let implicit_tls = server.get("security").and_then(Value::as_str) == Some("tls");
            Ok(json!(reachable::reachable(host, port, implicit_tls).await))
        }
        .await)
    }

    /// Sign in to both servers and sign out again (electron/mail/setup.js
    /// testAccount), each reported on its own.
    pub async fn test(&self, config_json: &str) -> String {
        reply(async {
            let mut config = AccountConfig::parse(config_json)?;
            if config.outgoing.is_none() {
                return Err(MailError::new(code::PROTOCOL_ERROR, "Invalid account configuration"));
            }
            // A refresh token rotated during the test goes back with the result.
            let rotated: Arc<std::sync::Mutex<Option<String>>> = Arc::default();
            let provider = match &config.auth {
                Auth::OAuth2 { provider, .. } => provider.clone(),
                _ => None,
            };
            let keep = rotated.clone();
            config.auth.set_rotate(Arc::new(move |token| *keep.lock().unwrap() = Some(token)));
            let transport = build(config, Arc::new(|_| {}));
            let side = |r: Result<Value>| match r {
                Ok(_) => json!({ "ok": true }),
                Err(e) => json!({ "ok": false, "error": { "code": e.code, "message": e.message } }),
            };
            let limit = Duration::from_secs(25);
            let timeout = |what: &str| MailError::new(code::TIMEOUT, format!("{what} took too long"));
            let incoming = tokio::time::timeout(limit, transport.call("connect", &[]))
                .await
                .unwrap_or_else(|_| Err(timeout("Signing in")));
            let outgoing = tokio::time::timeout(limit, transport.verify_outgoing())
                .await
                .unwrap_or_else(|_| Err(timeout("Signing in to the outgoing server")))
                .map(|_| Value::Null);
            transport.close().await;
            let mut result = json!({ "incoming": side(incoming), "outgoing": side(outgoing) });
            if let (Some(token), Some(provider)) = (rotated.lock().unwrap().take(), provider) {
                result["credentials"] = json!({ "method": "oauth2", "provider": provider, "refreshToken": token });
            }
            Ok(result)
        }
        .await)
    }

    // ── HTTPS for JMAP and EWS ──

    async fn http(&self, id: &str) -> Result<Arc<Http>> {
        self.https.lock().await.get(id).cloned().ok_or_else(|| MailError::new(code::PROTOCOL_ERROR, "Unknown HTTP client"))
    }

    /// `{ trustedCertificate? }` → a client id.
    pub async fn http_open(&self, options_json: &str) -> String {
        reply(async {
            let options: Value = serde_json::from_str(options_json).map_err(|_| MailError::new(code::PROTOCOL_ERROR, "Invalid options"))?;
            let id = uuid::Uuid::new_v4().to_string();
            let http = Http::new(id.clone(), &options, self.sink.clone())?;
            let mut https = self.https.lock().await;
            if https.len() >= 256 {
                return Err(MailError::new(code::PROTOCOL_ERROR, "Too many HTTP clients"));
            }
            https.insert(id.clone(), http);
            Ok(json!(id))
        }
        .await)
    }

    pub async fn http_request(&self, id: &str, request_json: &str) -> String {
        reply(async { self.http(id).await?.request(request_json).await }.await)
    }

    pub async fn http_stream(&self, id: &str, stream_id: &str, request_json: &str) -> String {
        reply(async { self.http(id).await?.stream(stream_id, request_json).await }.await)
    }

    pub async fn http_unstream(&self, id: &str, stream_id: &str) -> String {
        reply(async {
            self.http(id).await?.unstream(stream_id);
            Ok(Value::Null)
        }
        .await)
    }

    pub async fn http_close(&self, id: &str) -> String {
        let http = self.https.lock().await.remove(id);
        if let Some(http) = http {
            http.close().await;
        }
        reply(Ok(Value::Null))
    }

    // ── Background check (phones) ──

    /// IMAP inbox: anything new since `state`? (check.rs)
    pub async fn check_inbox(&self, config_json: &str, state_json: &str) -> String {
        reply(crate::check::check_inbox(config_json, state_json).await)
    }

    // ── OAuth ──

    /// The code the browser brought back → `{ refreshToken, email }`.
    pub async fn oauth_exchange(&self, request_json: &str) -> String {
        reply(oauth::exchange(request_json).await)
    }
}
