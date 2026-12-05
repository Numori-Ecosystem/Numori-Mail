//! HTTPS for the HTTP-based mail protocols (JMAP, Exchange EWS) on the
//! phones, with the same behaviour as the desktop's electron/mail/http.js:
//! the JavaScript transports (app/mail/transports/jmap.js, ews/) run in the
//! app, and reach servers through this.
//!
//! - https:// only, and the same TLS rules as IMAP and SMTP (tls.rs):
//!   verified certificates, or the account's one pinned certificate.
//! - `via` ("host:port"): connect there instead of the URL's host. The Host
//!   header, SNI and the certificate check keep the URL's name.
//! - `channel`: requests on one channel share one kept-alive connection, one
//!   at a time. NTLM signs in a connection, not a request.
//! - Each response carries `tlsServerEndPoint`, the RFC 5929 hash of the
//!   server's certificate, for NTLM's channel binding (Extended Protection).
//! - Streams (server-sent events, EWS streaming notifications) deliver their
//!   body as it arrives, as events.

use crate::config::{bytes_from, bytes_to};
use crate::error::{code, MailError, Result};
use crate::tls;
use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::client::conn::http1::SendRequest;
use hyper_util::rt::TokioIo;
use rustls::ClientConfig;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256, Sha384, Sha512};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;
use tokio::task::AbortHandle;
use x509_parser::prelude::*;

const TIMEOUT: Duration = Duration::from_secs(60);
const MAX_BODY: usize = 150 * 1024 * 1024;
const METHODS: &[&str] = &["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

pub type Sink = Arc<dyn Fn(Value) + Send + Sync>;

/// RFC 5929 tls-server-end-point: the certificate hashed with its
/// signature's hash algorithm, SHA-256 when that is MD5 or SHA-1.
pub fn tls_server_end_point(der: &[u8]) -> Vec<u8> {
    let oid = X509Certificate::from_der(der)
        .map(|(_, c)| c.signature_algorithm.algorithm.to_id_string())
        .unwrap_or_default();
    match oid.as_str() {
        // sha384WithRSAEncryption, ecdsa-with-SHA384
        "1.2.840.113549.1.1.12" | "1.2.840.10045.4.3.3" => Sha384::digest(der).to_vec(),
        // sha512WithRSAEncryption, ecdsa-with-SHA512
        "1.2.840.113549.1.1.13" | "1.2.840.10045.4.3.4" => Sha512::digest(der).to_vec(),
        _ => Sha256::digest(der).to_vec(),
    }
}

struct Conn {
    sender: SendRequest<Full<Bytes>>,
    end_point: Option<Vec<u8>>,
}

type Slot = Arc<Mutex<Option<Conn>>>;

/// A request as the app sends it.
struct Request {
    method: http::Method,
    uri: http::Uri,
    host: String,
    port: u16,
    /// The Host header: the URL's host, and its port unless 443.
    authority: String,
    headers: Vec<(http::HeaderName, http::HeaderValue)>,
    body: Bytes,
    via: Option<(String, u16)>,
    channel: Option<String>,
}

fn invalid(what: &str) -> MailError {
    MailError::new(code::PROTOCOL_ERROR, format!("Invalid request: {what}"))
}

fn split_host_port(value: &str) -> Option<(String, u16)> {
    let (host, port) = value.rsplit_once(':')?;
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let port: u16 = port.parse().ok()?;
    let valid = !host.is_empty() && host.len() <= 253 && host.chars().all(|c| c.is_ascii_alphanumeric() || ".:-".contains(c));
    (valid && port > 0).then(|| (host.to_string(), port))
}

impl Request {
    fn parse(value: &Value) -> Result<Request> {
        let method = value.get("method").and_then(Value::as_str).unwrap_or("GET").to_ascii_uppercase();
        if !METHODS.contains(&method.as_str()) {
            return Err(invalid("method"));
        }
        let url = value.get("url").and_then(Value::as_str).filter(|u| u.len() <= 8192).ok_or_else(|| invalid("url"))?;
        let uri: http::Uri = url.parse().map_err(|_| invalid("url"))?;
        if uri.scheme_str() != Some("https") {
            return Err(MailError::new(code::TLS_ERROR, "Only https:// addresses are used"));
        }
        let authority = uri.authority().ok_or_else(|| invalid("url"))?;
        if authority.as_str().contains('@') {
            return Err(invalid("credentials in the url"));
        }
        let host = authority.host().trim_start_matches('[').trim_end_matches(']').to_string();
        let port = authority.port_u16().unwrap_or(443);
        let host_header = if port == 443 { authority.host().to_string() } else { format!("{}:{port}", authority.host()) };

        let mut headers = vec![];
        if let Some(map) = value.get("headers").and_then(Value::as_object) {
            if map.len() > 64 {
                return Err(invalid("too many headers"));
            }
            for (name, v) in map {
                let lower = name.to_ascii_lowercase();
                // Set here, from the URL and the body.
                if matches!(lower.as_str(), "host" | "content-length" | "transfer-encoding" | "connection") {
                    continue;
                }
                let text = match v {
                    Value::String(s) => s.clone(),
                    Value::Number(n) => n.to_string(),
                    _ => return Err(invalid("header value")),
                };
                let name = http::HeaderName::from_bytes(lower.as_bytes()).map_err(|_| invalid("header name"))?;
                let value = http::HeaderValue::from_str(&text).map_err(|_| invalid("header value"))?;
                headers.push((name, value));
            }
        }
        let body = match value.get("body") {
            None | Some(Value::Null) => Bytes::new(),
            Some(Value::String(s)) => Bytes::from(s.clone().into_bytes()),
            Some(v) => Bytes::from(bytes_from(v)?),
        };
        if body.len() > MAX_BODY {
            return Err(invalid("body too large"));
        }
        let via = match value.get("via").and_then(Value::as_str) {
            Some(v) => Some(split_host_port(v).ok_or_else(|| invalid("via"))?),
            None => None,
        };
        let channel = match value.get("channel").and_then(Value::as_str) {
            Some(c) if !c.is_empty() && c.len() <= 1100 => Some(c.to_string()),
            Some(_) => return Err(invalid("channel")),
            None => None,
        };
        Ok(Request { method: method.parse().map_err(|_| invalid("method"))?, uri, host, port, authority: host_header, headers, body, via, channel })
    }

    fn build(&self) -> Result<http::Request<Full<Bytes>>> {
        let path = self.uri.path_and_query().map(|p| p.as_str()).unwrap_or("/");
        let mut builder = http::Request::builder().method(self.method.clone()).uri(path).header(http::header::HOST, &self.authority);
        for (name, value) in &self.headers {
            builder = builder.header(name, value);
        }
        if self.body.is_empty() && matches!(self.method, http::Method::POST | http::Method::PUT | http::Method::PATCH) {
            builder = builder.header(http::header::CONTENT_LENGTH, "0");
        }
        builder.body(Full::new(self.body.clone())).map_err(|_| invalid("request"))
    }
}

fn hyper_error(error: hyper::Error) -> MailError {
    if error.is_timeout() {
        MailError::new(code::TIMEOUT, "The server took too long")
    } else {
        MailError::new(code::CONNECTION_LOST, format!("The connection failed: {error}"))
    }
}

/// Response headers as Node gives them: lower-case names, repeated headers
/// joined with ", ", except set-cookie, which is a list.
fn headers_json(headers: &http::HeaderMap) -> Value {
    let mut out = Map::new();
    for name in headers.keys() {
        let values: Vec<String> = headers.get_all(name).iter().map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned()).collect();
        let value = if name == http::header::SET_COOKIE { json!(values) } else { json!(values.join(", ")) };
        out.insert(name.as_str().to_string(), value);
    }
    Value::Object(out)
}

/// One account's HTTPS: its TLS settings, its channels and its streams.
pub struct Http {
    id: String,
    tls: Arc<ClientConfig>,
    channels: Mutex<HashMap<String, Slot>>,
    streams: std::sync::Mutex<HashMap<String, AbortHandle>>,
    sink: Sink,
}

impl Http {
    /// `{ trustedCertificate? }`
    pub fn new(id: String, options: &Value, sink: Sink) -> Result<Arc<Http>> {
        let pinned = options.get("trustedCertificate").and_then(Value::as_str).filter(|c| !c.is_empty());
        if pinned.is_some_and(|c| c.len() >= 20_000) {
            return Err(MailError::new(code::PROTOCOL_ERROR, "Invalid trusted certificate"));
        }
        Ok(Arc::new(Http {
            id,
            tls: tls::client_config(pinned)?,
            channels: Mutex::new(HashMap::new()),
            streams: std::sync::Mutex::new(HashMap::new()),
            sink,
        }))
    }

    async fn connect(&self, request: &Request) -> Result<Conn> {
        let (host, port) = request.via.clone().unwrap_or((request.host.clone(), request.port));
        let tcp = tls::tcp(&host, port).await?;
        let stream = tls::upgrade(tcp, &request.host, self.tls.clone()).await?;
        let end_point = stream.get_ref().1.peer_certificates().and_then(|c| c.first()).map(|c| tls_server_end_point(c.as_ref()));
        let (sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream)).await.map_err(hyper_error)?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        Ok(Conn { sender, end_point })
    }

    async fn slot(&self, channel: &Option<String>) -> Slot {
        match channel {
            Some(name) => {
                let mut channels = self.channels.lock().await;
                if channels.len() > 64 && !channels.contains_key(name) {
                    channels.clear();
                }
                channels.entry(name.clone()).or_insert_with(|| Arc::new(Mutex::new(None))).clone()
            }
            None => Arc::new(Mutex::new(None)),
        }
    }

    /// Send on the slot's connection, reusing it when it is still open; a
    /// kept-alive connection the server has since closed is replaced once.
    async fn send(&self, conn: &mut Option<Conn>, request: &Request) -> Result<http::Response<hyper::body::Incoming>> {
        if let Some(existing) = conn.as_mut() {
            if !existing.sender.is_closed() && existing.sender.ready().await.is_ok() {
                match existing.sender.send_request(request.build()?).await {
                    Ok(response) => return Ok(response),
                    // Not sent: the connection went away first. Try a new one.
                    Err(e) if e.is_canceled() || e.is_closed() => {}
                    Err(e) => {
                        *conn = None;
                        return Err(hyper_error(e));
                    }
                }
            }
        }
        *conn = Some(self.connect(request).await?);
        let fresh = conn.as_mut().expect("just connected");
        fresh.sender.ready().await.map_err(hyper_error)?;
        fresh.sender.send_request(request.build()?).await.map_err(|e| {
            *conn = None;
            hyper_error(e)
        })
    }

    /// A request, read in full: `{ status, headers, body, tlsServerEndPoint }`.
    pub async fn request(&self, request_json: &str) -> Result<Value> {
        let value: Value = serde_json::from_str(request_json).map_err(|_| invalid("not JSON"))?;
        let request = Request::parse(&value)?;
        let slot = self.slot(&request.channel).await;
        let mut conn = slot.lock().await;
        let exchange = async {
            let response = self.send(&mut conn, &request).await?;
            let status = response.status().as_u16();
            let headers = headers_json(response.headers());
            let body = Limited::new(response.into_body(), MAX_BODY)
                .collect()
                .await
                .map_err(|e| match e.downcast::<hyper::Error>() {
                    Ok(e) => hyper_error(*e),
                    Err(_) => MailError::new(code::PROTOCOL_ERROR, "Response too large"),
                })?
                .to_bytes();
            Ok::<_, MailError>((status, headers, body))
        };
        let outcome = match tokio::time::timeout(TIMEOUT, exchange).await {
            Ok(outcome) => outcome,
            Err(_) => Err(MailError::new(code::TIMEOUT, "The server took too long")),
        };
        let (status, headers, body) = match outcome {
            Ok(parts) => parts,
            Err(e) => {
                *conn = None;
                return Err(e);
            }
        };
        let end_point = conn.as_ref().and_then(|c| c.end_point.clone());
        if request.channel.is_none() {
            *conn = None;
        }
        let mut reply = json!({ "status": status, "headers": headers, "body": bytes_to(&body) });
        if let Some(hash) = end_point {
            reply["tlsServerEndPoint"] = bytes_to(&hash);
        }
        Ok(reply)
    }

    /// A long-lived response, delivered as one `{ type: 'httpStart', httpId,
    /// streamId }` when the server accepts it, `{ type: 'http', httpId,
    /// streamId, data }` events, and one `{ type: 'httpEnd', httpId,
    /// streamId, error? }`.
    /// The app names the stream, so no event can arrive before it knows it.
    pub async fn stream(self: &Arc<Self>, stream_id: &str, request_json: &str) -> Result<Value> {
        if stream_id.is_empty() || stream_id.len() > 64 || !stream_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return Err(invalid("stream id"));
        }
        let value: Value = serde_json::from_str(request_json).map_err(|_| invalid("not JSON"))?;
        let request = Request::parse(&value)?;
        if self.streams.lock().unwrap().contains_key(stream_id) {
            return Err(invalid("stream id in use"));
        }
        let this = self.clone();
        let id = stream_id.to_string();
        let task = tokio::spawn(async move {
            let error = this.run_stream(&id, request).await.err();
            this.streams.lock().unwrap().remove(&id);
            let mut end = json!({ "type": "httpEnd", "httpId": this.id, "streamId": id });
            if let Some(e) = error {
                end["error"] = json!({ "code": e.code, "message": e.message, "details": e.details });
            }
            (this.sink)(end);
        });
        self.streams.lock().unwrap().insert(stream_id.to_string(), task.abort_handle());
        Ok(Value::Null)
    }

    async fn run_stream(&self, id: &str, request: Request) -> Result<()> {
        // The channel's connection is the stream's from now on (EWS signs it
        // in first); requests on the channel wait, as with one socket.
        let slot = self.slot(&request.channel).await;
        let mut held = slot.lock_owned().await;
        let mut conn = held.take();
        let response = tokio::time::timeout(TIMEOUT, self.send(&mut conn, &request))
            .await
            .map_err(|_| MailError::new(code::TIMEOUT, "The server took too long"))??;
        // Kept until the stream ends; never reused after it.
        let _conn = conn;
        let status = response.status().as_u16();
        if status != 200 {
            let failure = if status == 401 { code::AUTH_FAILED } else { code::SERVER_ERROR };
            return Err(MailError::new(failure, format!("Stream refused ({status})")).with_details(json!({ "status": status })));
        }
        // The server accepted it: push is live from here.
        (self.sink)(json!({ "type": "httpStart", "httpId": self.id, "streamId": id }));
        let mut body = response.into_body();
        while let Some(frame) = body.frame().await {
            let frame = frame.map_err(hyper_error)?;
            if let Some(data) = frame.data_ref() {
                (self.sink)(json!({ "type": "http", "httpId": self.id, "streamId": id, "data": bytes_to(data) }));
            }
        }
        drop(held);
        Ok(())
    }

    /// Stop a stream. No end event follows, as on the desktop.
    pub fn unstream(&self, stream_id: &str) {
        if let Some(task) = self.streams.lock().unwrap().remove(stream_id) {
            task.abort();
        }
    }

    /// Stop every stream and drop the kept-alive connections.
    pub async fn close(&self) {
        for (_, task) in self.streams.lock().unwrap().drain() {
            task.abort();
        }
        self.channels.lock().await.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_requests_and_refuses_what_it_should() {
        let ok = Request::parse(&json!({
            "method": "post",
            "url": "https://mail.example.com:8443/EWS/Exchange.asmx?x=1",
            "headers": { "Content-Type": "text/xml", "Host": "evil.example", "Content-Length": "9" },
            "body": "<x/>",
            "via": "192.168.1.5:443",
            "channel": "main",
        }))
        .unwrap();
        assert_eq!(ok.method, http::Method::POST);
        assert_eq!(ok.host, "mail.example.com");
        assert_eq!(ok.authority, "mail.example.com:8443");
        assert_eq!(ok.via, Some(("192.168.1.5".to_string(), 443)));
        assert_eq!(ok.headers.len(), 1, "Host and Content-Length are set here");
        assert_eq!(ok.build().unwrap().uri().to_string(), "/EWS/Exchange.asmx?x=1");

        let refused = |v: Value| Request::parse(&v).err().map(|e| e.code);
        assert_eq!(refused(json!({ "url": "http://example.com/" })), Some(code::TLS_ERROR));
        assert_eq!(refused(json!({ "url": "https://user:pw@example.com/" })), Some(code::PROTOCOL_ERROR));
        assert_eq!(refused(json!({ "method": "CONNECT", "url": "https://example.com/" })), Some(code::PROTOCOL_ERROR));
        assert_eq!(refused(json!({ "url": "https://example.com/", "headers": { "X": "a\r\nInjected: 1" } })), Some(code::PROTOCOL_ERROR));
        assert_eq!(refused(json!({ "url": "https://example.com/", "via": "nowhere" })), Some(code::PROTOCOL_ERROR));
    }

    #[test]
    fn default_port_is_left_out_of_host() {
        let r = Request::parse(&json!({ "url": "https://[::1]/jmap" })).unwrap();
        assert_eq!(r.host, "::1");
        assert_eq!(r.authority, "[::1]");
    }

    #[test]
    fn joins_repeated_headers_like_node() {
        let mut map = http::HeaderMap::new();
        map.append("www-authenticate", "Negotiate".parse().unwrap());
        map.append("www-authenticate", "NTLM".parse().unwrap());
        map.append("set-cookie", "a=1".parse().unwrap());
        map.append("set-cookie", "b=2".parse().unwrap());
        let json = headers_json(&map);
        assert_eq!(json["www-authenticate"], "Negotiate, NTLM");
        assert_eq!(json["set-cookie"], json!(["a=1", "b=2"]));
    }
}
