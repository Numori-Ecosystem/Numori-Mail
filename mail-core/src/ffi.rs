//! The UniFFI interface the phone apps use: `MailCore`, with the session
//! API as async methods taking and returning JSON strings, and an event
//! callback implemented in Kotlin or Swift.
//!
//! The core runs on its own Tokio runtime; the foreign side only awaits.

use crate::sessions::Sessions;
use serde_json::Value;
use std::future::Future;
use std::sync::Arc;

/// Implemented by the app: receives `{ sessionId, type, … }` events as JSON.
#[uniffi::export(with_foreign)]
pub trait MailEvents: Send + Sync {
    fn on_event(&self, payload: String);
}

#[derive(uniffi::Object)]
pub struct MailCore {
    runtime: tokio::runtime::Runtime,
    sessions: Arc<Sessions>,
}

impl MailCore {
    async fn run<F, Fut>(&self, f: F) -> String
    where
        F: FnOnce(Arc<Sessions>) -> Fut,
        Fut: Future<Output = String> + Send + 'static,
    {
        let task = self.runtime.spawn(f(self.sessions.clone()));
        task.await.unwrap_or_else(|_| {
            r#"{"ok":false,"error":{"code":"PROTOCOL_ERROR","message":"The mail core stopped"}}"#.to_string()
        })
    }
}

#[uniffi::export]
impl MailCore {
    #[uniffi::constructor]
    pub fn new(events: Arc<dyn MailEvents>) -> Arc<Self> {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("numori-mail-core")
            .enable_all()
            .build()
            .expect("Tokio runtime");
        let sink = Arc::new(move |payload: Value| events.on_event(payload.to_string()));
        Arc::new(MailCore { runtime, sessions: Sessions::new(sink) })
    }

    pub async fn open(&self, config: String) -> String {
        self.run(|s| async move { s.open(&config).await }).await
    }

    pub async fn call(&self, session_id: String, method: String, args: String) -> String {
        self.run(|s| async move { s.call(&session_id, &method, &args).await }).await
    }

    pub async fn idle(&self, session_id: String, path: String) -> String {
        self.run(|s| async move { s.idle(&session_id, &path).await }).await
    }

    pub async fn unidle(&self, session_id: String, idle_id: String) -> String {
        self.run(|s| async move { s.unidle(&session_id, &idle_id).await }).await
    }

    pub async fn close(&self, session_id: String) -> String {
        self.run(|s| async move { s.close(&session_id).await }).await
    }

    pub async fn probe_certificate(&self, server: String) -> String {
        self.run(|s| async move { s.probe_certificate(&server).await }).await
    }

    pub async fn test(&self, config: String) -> String {
        self.run(|s| async move { s.test(&config).await }).await
    }

    pub async fn reachable(&self, server: String) -> String {
        self.run(|s| async move { s.reachable(&server).await }).await
    }

    pub async fn http_open(&self, options: String) -> String {
        self.run(|s| async move { s.http_open(&options).await }).await
    }

    pub async fn http_request(&self, http_id: String, request: String) -> String {
        self.run(|s| async move { s.http_request(&http_id, &request).await }).await
    }

    pub async fn http_stream(&self, http_id: String, stream_id: String, request: String) -> String {
        self.run(|s| async move { s.http_stream(&http_id, &stream_id, &request).await }).await
    }

    pub async fn http_unstream(&self, http_id: String, stream_id: String) -> String {
        self.run(|s| async move { s.http_unstream(&http_id, &stream_id).await }).await
    }

    pub async fn http_close(&self, http_id: String) -> String {
        self.run(|s| async move { s.http_close(&http_id).await }).await
    }

    /// The phones' background check: new mail in an IMAP inbox since `state`.
    pub async fn check_inbox(&self, config: String, state: String) -> String {
        self.run(|s| async move { s.check_inbox(&config, &state).await }).await
    }

    /// The whole background check: snapshot in, the updated snapshot, the
    /// notifications to post and the app's updates out (background.rs).
    pub async fn background_run(&self, snapshot: String) -> String {
        let task = self.runtime.spawn(async move { crate::background::run(&snapshot).await.to_string() });
        task.await.unwrap_or_else(|_| r#"{"snapshot":null,"notifications":[],"updates":{"notified":[],"credentials":[]},"errors":["stopped"]}"#.to_string())
    }

    /// A new snapshot from the app, merged with what the native side learned.
    pub fn background_merge(&self, old: String, new: String) -> String {
        crate::background::merge(&old, &new)
    }

    pub async fn oauth_exchange(&self, request: String) -> String {
        self.run(|s| async move { s.oauth_exchange(&request).await }).await
    }
}
