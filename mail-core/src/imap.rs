//! The IMAP transport: a port of electron/mail/imap.js to async-imap, with
//! the same behaviour under the MailTransport contract (app/mail/transport.js).
//!
//! One connection carries commands, one at a time (a lock, as imapflow's
//! mailbox lock); each watched folder gets a connection of its own for IDLE.
//! STARTTLS is required when chosen, never optional; certificates follow
//! tls.rs. Folder paths are Unicode here and modified UTF-7 on the wire.

use crate::config::{bytes_from, bytes_to, flags_arg, object_arg, path_arg, pinned, uid_number, uids_arg, Auth, Security, Server};
use crate::error::{code, MailError, Result};
use crate::message::{decode_preview, flags_json, has_attachments, parse_headers, preview_part};
use crate::smtp::{self, Sender};
use crate::tls::{self, Conn};
use crate::utf7;
use async_imap::extensions::idle::IdleResponse;
use async_imap::types::{Fetch, Flag, NameAttribute, UnsolicitedResponse};
use async_imap::{Client, Session};
use futures::TryStreamExt;
use imap_proto::{MailboxDatum, MessageSection, Response, ResponseCode, SectionPath, Status};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::sync::{oneshot, Mutex};

const COMMAND_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const IDLE_RESTART: Duration = Duration::from_secs(25 * 60);
const FETCH_BATCH: usize = 200;
const PREVIEW_BYTES: u32 = 2048;
const HEADER_FIELDS: &str = "DATE SUBJECT FROM TO CC REPLY-TO MESSAGE-ID IN-REPLY-TO REFERENCES";

pub type Listener = Arc<dyn Fn(Value) + Send + Sync>;

struct Live {
    session: Session<Conn>,
    selected: Option<String>,
    exists: u32,
}

struct Watcher {
    listeners: Arc<std::sync::Mutex<HashMap<u64, Listener>>>,
    stop: Option<oneshot::Sender<()>>,
}

pub struct Imap {
    incoming: Server,
    auth: Auth,
    smtp: Sender,
    live: Mutex<Option<Live>>,
    caps: std::sync::Mutex<Vec<String>>,
    watchers: Mutex<HashMap<String, Watcher>>,
    closing: AtomicBool,
    next_listener: AtomicU64,
    /// Told when a connection drops unexpectedly (the app reconnects).
    on_close: Listener,
}

struct XOAuth2(String);
impl async_imap::Authenticator for XOAuth2 {
    type Response = String;
    fn process(&mut self, _challenge: &[u8]) -> String {
        std::mem::take(&mut self.0)
    }
}

/// Quote a string for a command (search terms), escaping `"` and `\`.
fn quote(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

fn flag_string(flag: &Flag<'_>) -> String {
    match flag {
        Flag::Seen => "\\Seen".into(),
        Flag::Answered => "\\Answered".into(),
        Flag::Flagged => "\\Flagged".into(),
        Flag::Deleted => "\\Deleted".into(),
        Flag::Draft => "\\Draft".into(),
        Flag::Recent => "\\Recent".into(),
        Flag::MayCreate => "\\*".into(),
        Flag::Custom(s) => s.to_string(),
    }
}

/// A UID set from the app's list; refuses anything that is not a UID.
fn uid_set(uids: &[Value]) -> Result<String> {
    let numbers: Vec<u32> = uids
        .iter()
        .map(|u| uid_number(u).ok_or_else(|| MailError::new(code::PROTOCOL_ERROR, "Invalid UID")))
        .collect::<Result<_>>()?;
    Ok(numbers.iter().map(u32::to_string).collect::<Vec<_>>().join(","))
}

fn imap_date(ms: i64) -> String {
    let date = chrono::DateTime::from_timestamp_millis(ms).unwrap_or_default();
    date.format("%-d-%b-%Y").to_string()
}

async fn timed<T>(future: impl std::future::Future<Output = std::result::Result<T, async_imap::error::Error>>) -> Result<T> {
    match tokio::time::timeout(COMMAND_TIMEOUT, future).await {
        Ok(result) => result.map_err(MailError::from),
        Err(_) => Err(MailError::new(code::TIMEOUT, "The server took too long")),
    }
}

/// STARTTLS before any IMAP state: read the greeting, ask, upgrade.
async fn starttls(tcp: tokio::net::TcpStream, server: &Server) -> Result<Conn> {
    let mut reader = BufReader::new(tcp);
    let greeting = smtp::read_line(&mut reader).await?;
    if !greeting.to_ascii_uppercase().starts_with("* OK") {
        return Err(MailError::new(code::TLS_ERROR, format!("Unexpected greeting before STARTTLS: {greeting}")));
    }
    reader.get_mut().write_all(b"S1 STARTTLS\r\n").await?;
    loop {
        let line = smtp::read_line(&mut reader).await?;
        if let Some(rest) = line.strip_prefix("S1 ") {
            if !rest.to_ascii_uppercase().starts_with("OK") {
                return Err(MailError::new(code::TLS_ERROR, format!("STARTTLS refused: {rest}")));
            }
            break;
        }
    }
    if !reader.buffer().is_empty() {
        return Err(MailError::new(code::TLS_ERROR, "Data before the TLS handshake"));
    }
    let tcp = reader.into_inner();
    let config = tls::client_config(pinned(server))?;
    Ok(Conn::Tls(Box::new(tls::upgrade(tcp, &server.host, config).await?)))
}

/// Run a block with the command connection; a lost connection is dropped
/// and reported, so the app reconnects.
macro_rules! with_live {
    ($self:ident, $live:ident, $body:block) => {{
        let mut guard = $self.live.lock().await;
        match guard.as_mut() {
            None => Err(MailError::new(code::CONNECTION_LOST, "Not connected")),
            Some($live) => {
                let result: Result<_> = async { $body }.await;
                if let Err(e) = &result {
                    if e.code == code::CONNECTION_LOST || e.code == code::TIMEOUT {
                        *guard = None;
                        drop(guard);
                        $self.announce_drop(e);
                    }
                }
                result
            }
        }
    }};
}

impl Imap {
    pub fn new(incoming: Server, outgoing: Option<Server>, auth: Auth, on_close: Listener) -> Arc<Self> {
        Arc::new(Imap {
            smtp: Sender { server: outgoing, auth: auth.clone() },
            incoming,
            auth,
            live: Mutex::new(None),
            caps: std::sync::Mutex::new(vec![]),
            watchers: Mutex::new(HashMap::new()),
            closing: AtomicBool::new(false),
            next_listener: AtomicU64::new(1),
            on_close,
        })
    }

    fn has(&self, cap: &str) -> bool {
        self.caps.lock().unwrap().iter().any(|c| c.eq_ignore_ascii_case(cap))
    }

    fn capabilities(&self) -> Value {
        json!({
            "folders": true,
            "idle": true,
            "orderedUids": true,
            "condstore": self.has("CONDSTORE") || self.has("QRESYNC"),
            "move": self.has("MOVE"),
            "search": true,
            "append": true,
            "send": true,
            "manageFolders": true,
        })
    }

    /// A signed-in session on a new connection. An OAuth token the server
    /// refuses is replaced once with a fresh one.
    async fn open_session(&self) -> Result<(Session<Conn>, Vec<String>)> {
        match self.sign_in(false).await {
            Err(e) if e.code == code::AUTH_FAILED && self.auth.refreshable() => {
                self.auth.invalidate();
                self.sign_in(true).await
            }
            result => result,
        }
    }

    async fn sign_in(&self, renew: bool) -> Result<(Session<Conn>, Vec<String>)> {
        let s = &self.incoming;
        let tcp = tls::tcp(&s.host, s.port).await?;
        let conn = match s.security {
            Security::Tls => {
                let config = tls::client_config(pinned(s))?;
                Conn::Tls(Box::new(tls::upgrade(tcp, &s.host, config).await?))
            }
            Security::Starttls => starttls(tcp, s).await?,
            Security::None => Conn::Plain(tcp),
        };
        let mut client = Client::new(conn);
        if s.security != Security::Starttls {
            let greeting = tokio::time::timeout(tls::CONNECT_TIMEOUT, client.read_response())
                .await
                .map_err(|_| MailError::new(code::TIMEOUT, "No greeting from the server"))??;
            if greeting.is_none() {
                return Err(MailError::new(code::CONNECTION_LOST, "The server closed the connection"));
            }
        }
        if s.username.contains(['\r', '\n']) {
            return Err(MailError::new(code::AUTH_FAILED, "Invalid username"));
        }
        let signed_in = match &self.auth {
            Auth::Password { password } => client.login(&s.username, password).await,
            Auth::OAuth2 { .. } => {
                let access_token = self.auth.bearer(renew).await?;
                let token = format!("user={}\x01auth=Bearer {}\x01\x01", s.username, access_token);
                client.authenticate("XOAUTH2", XOAuth2(token)).await
            }
        };
        let mut session = match signed_in {
            Ok(session) => session,
            Err((async_imap::error::Error::No(m), _)) | Err((async_imap::error::Error::Bad(m), _)) => {
                return Err(MailError::new(code::AUTH_FAILED, m))
            }
            Err((e, _)) => return Err(e.into()),
        };
        let caps = timed(session.capabilities()).await?;
        let names = caps.iter().map(|c| format!("{c:?}")).collect::<Vec<_>>();
        // Capability's Debug is Atom("MOVE") / Auth("PLAIN") / Imap4rev1: keep the atom.
        let names = names
            .into_iter()
            .map(|n| n.trim_start_matches("Atom(\"").trim_end_matches("\")").to_string())
            .collect();
        Ok((session, names))
    }

    fn announce_drop(&self, error: &MailError) {
        if !self.closing.load(Ordering::SeqCst) {
            (self.on_close)(json!({ "code": error.code, "message": error.message }));
        }
    }

    /// Select `path` (if it is not already), keeping the message count current.
    async fn select(live: &mut Live, path: &str) -> Result<()> {
        while let Ok(update) = live.session.unsolicited_responses.try_recv() {
            match update {
                UnsolicitedResponse::Exists(n) => live.exists = n,
                UnsolicitedResponse::Expunge(_) => live.exists = live.exists.saturating_sub(1),
                _ => {}
            }
        }
        if live.selected.as_deref() == Some(path) {
            return Ok(());
        }
        live.selected = None;
        match timed(live.session.select(utf7::encode(path))).await {
            Ok(mailbox) => {
                live.exists = mailbox.exists;
                live.selected = Some(path.to_string());
                Ok(())
            }
            Err(e) if e.code == code::SERVER_ERROR || e.code == code::FOLDER_NOT_FOUND || e.code == code::PROTOCOL_ERROR => {
                Err(MailError::new(code::FOLDER_NOT_FOUND, format!("No folder {path}: {}", e.message)))
            }
            Err(e) => Err(e),
        }
    }

    async fn fetch_all(session: &mut Session<Conn>, set: &str, query: &str, uid: bool) -> Result<Vec<Fetch>> {
        if uid {
            let stream = timed(session.uid_fetch(set, query)).await?;
            timed(stream.try_collect::<Vec<_>>()).await
        } else {
            let stream = timed(session.fetch(set, query)).await?;
            timed(stream.try_collect::<Vec<_>>()).await
        }
    }

    async fn envelopes(&self, live: &mut Live, set: &str, uid: bool) -> Result<Vec<Value>> {
        let condstore = self.has("CONDSTORE") || self.has("QRESYNC");
        let query = format!(
            "(UID FLAGS INTERNALDATE RFC822.SIZE BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS ({HEADER_FIELDS})]{})",
            if condstore { " MODSEQ" } else { "" }
        );
        let messages = Self::fetch_all(&mut live.session, set, &query, uid).await?;

        // Previews: the first bytes of the text part, one FETCH per section.
        let mut groups: BTreeMap<Vec<u32>, Vec<u32>> = BTreeMap::new();
        let mut parts = HashMap::new();
        for m in &messages {
            let (Some(id), Some(structure)) = (m.uid, m.bodystructure()) else { continue };
            if let Some(part) = preview_part(structure) {
                groups.entry(part.section.clone()).or_default().push(id);
                parts.insert(id, part);
            }
        }
        let mut previews = HashMap::new();
        for (section, ids) in groups {
            let key = section.iter().map(u32::to_string).collect::<Vec<_>>().join(".");
            let list = ids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
            let fetched =
                Self::fetch_all(&mut live.session, &list, &format!("(UID BODY.PEEK[{key}]<0.{PREVIEW_BYTES}>)"), true).await?;
            for f in fetched {
                let Some(id) = f.uid else { continue };
                if let (Some(bytes), Some(part)) = (f.section(&SectionPath::Part(section.clone(), None)), parts.get(&id)) {
                    previews.insert(id, decode_preview(bytes, part));
                }
            }
        }

        Ok(messages
            .iter()
            .filter_map(|m| {
                let id = m.uid?;
                let headers = parse_headers(m.section(&SectionPath::Full(MessageSection::Header)).unwrap_or(b""));
                let internal = m.internal_date().map(|d| d.timestamp_millis());
                Some(json!({
                    "uid": id,
                    "messageId": headers.message_id,
                    "inReplyTo": headers.in_reply_to,
                    "references": headers.references,
                    "subject": headers.subject,
                    "from": headers.from,
                    "to": headers.to,
                    "cc": headers.cc,
                    "replyTo": headers.reply_to,
                    "date": headers.date.or(internal).unwrap_or_else(|| chrono::Utc::now().timestamp_millis()),
                    "size": m.size.unwrap_or(0),
                    "flags": flags_json(m.flags().map(|f| flag_string(&f))),
                    "hasAttachments": m.bodystructure().is_some_and(has_attachments),
                    "preview": previews.get(&id).cloned().unwrap_or_default(),
                    "modseq": m.modseq.map(|n| n.to_string()),
                }))
            })
            .collect())
    }

    // ── The contract ──

    pub async fn connect(&self) -> Result<Value> {
        let mut guard = self.live.lock().await;
        if guard.is_none() {
            self.closing.store(false, Ordering::SeqCst);
            let (session, caps) = self.open_session().await?;
            *self.caps.lock().unwrap() = caps;
            *guard = Some(Live { session, selected: None, exists: 0 });
        }
        Ok(json!({ "capabilities": self.capabilities() }))
    }

    pub async fn close(&self) {
        self.closing.store(true, Ordering::SeqCst);
        for (_, mut watcher) in self.watchers.lock().await.drain() {
            if let Some(stop) = watcher.stop.take() {
                let _ = stop.send(());
            }
        }
        if let Some(mut live) = self.live.lock().await.take() {
            let _ = tokio::time::timeout(Duration::from_secs(5), live.session.logout()).await;
        }
    }

    pub async fn verify_outgoing(&self) -> Result<()> {
        self.smtp.verify().await
    }

    pub async fn call(&self, method: &str, args: &[Value]) -> Result<Value> {
        match method {
            "connect" => self.connect().await,
            "listFolders" => self.list_folders().await,
            "status" => self.status(&path_arg(args, 0)?).await,
            "fetchEnvelopes" => self.fetch_envelopes(&path_arg(args, 0)?, &object_arg(args, 1)).await,
            "fetchFlags" => self.fetch_flags(&path_arg(args, 0)?, &object_arg(args, 1)).await,
            "fetchRaw" => {
                let uid = args.get(1).and_then(uid_number).ok_or_else(|| MailError::new(code::MESSAGE_NOT_FOUND, "Invalid UID"))?;
                self.fetch_raw(&path_arg(args, 0)?, uid).await
            }
            "setFlags" => {
                let change = object_arg(args, 2);
                self.set_flags(&path_arg(args, 0)?, &uids_arg(args, 1)?, flags_arg(change.get("add"))?, flags_arg(change.get("remove"))?)
                    .await
            }
            "move" => self.move_or_copy(&path_arg(args, 0)?, &uids_arg(args, 1)?, &path_arg(args, 2)?, true).await,
            "copy" => self.move_or_copy(&path_arg(args, 0)?, &uids_arg(args, 1)?, &path_arg(args, 2)?, false).await,
            "remove" => self.remove(&path_arg(args, 0)?, &uids_arg(args, 1)?).await,
            "append" => {
                let raw = bytes_from(args.get(1).unwrap_or(&Value::Null))?;
                let options = object_arg(args, 2);
                self.append(&path_arg(args, 0)?, &raw, flags_arg(options.get("flags"))?, options.get("date").and_then(Value::as_i64))
                    .await
            }
            "search" => self.search(&path_arg(args, 0)?, &object_arg(args, 1)).await,
            "send" => {
                let raw = bytes_from(args.first().unwrap_or(&Value::Null))?;
                let envelope = object_arg(args, 1);
                let from = envelope.get("from").and_then(Value::as_str).unwrap_or("");
                let to: Vec<String> = envelope
                    .get("to")
                    .and_then(Value::as_array)
                    .map(|l| l.iter().filter_map(|a| a.as_str().map(str::to_string)).collect())
                    .unwrap_or_default();
                self.smtp.send(&raw, from, &to).await
            }
            "createFolder" => self.folder_command("CREATE", &path_arg(args, 0)?, None).await,
            "renameFolder" => self.folder_command("RENAME", &path_arg(args, 0)?, Some(path_arg(args, 1)?)).await,
            "deleteFolder" => self.folder_command("DELETE", &path_arg(args, 0)?, None).await,
            other => Err(MailError::new(code::PROTOCOL_ERROR, format!("Refused {other}"))),
        }
    }

    async fn list_folders(&self) -> Result<Value> {
        with_live!(self, live, {
                let stream = timed(live.session.list(Some(""), Some("*"))).await?;
                let names = timed(stream.try_collect::<Vec<_>>()).await?;
                Ok(Value::Array(
                    names
                        .iter()
                        .map(|n| {
                            let path = utf7::decode(n.name());
                            let delimiter = n.delimiter().unwrap_or("").to_string();
                            let attributes: Vec<String> = n
                                .attributes()
                                .iter()
                                .map(|a| match a {
                                    NameAttribute::NoSelect => "\\Noselect".to_string(),
                                    NameAttribute::NoInferiors => "\\Noinferiors".to_string(),
                                    NameAttribute::All => "\\All".to_string(),
                                    NameAttribute::Archive => "\\Archive".to_string(),
                                    NameAttribute::Drafts => "\\Drafts".to_string(),
                                    NameAttribute::Flagged => "\\Flagged".to_string(),
                                    NameAttribute::Junk => "\\Junk".to_string(),
                                    NameAttribute::Sent => "\\Sent".to_string(),
                                    NameAttribute::Trash => "\\Trash".to_string(),
                                    NameAttribute::Extension(s) => s.to_string(),
                                    other => format!("{other:?}"),
                                })
                                .collect();
                            let mut special: Vec<String> = attributes
                                .iter()
                                .filter(|a| {
                                    ["\\all", "\\archive", "\\drafts", "\\flagged", "\\junk", "\\sent", "\\trash"]
                                        .contains(&a.to_ascii_lowercase().as_str())
                                })
                                .cloned()
                                .collect();
                            if path.eq_ignore_ascii_case("INBOX") {
                                special.push("\\Inbox".into());
                            }
                            let name = if delimiter.is_empty() {
                                path.clone()
                            } else {
                                path.rsplit(delimiter.as_str()).next().unwrap_or(&path).to_string()
                            };
                            let selectable = !attributes.iter().any(|a| {
                                a.eq_ignore_ascii_case("\\Noselect") || a.eq_ignore_ascii_case("\\NonExistent")
                            });
                            json!({ "path": path, "name": name, "delimiter": delimiter, "specialUse": special, "selectable": selectable })
                        })
                        .collect(),
                ))
        })
    }

    async fn status(&self, path: &str) -> Result<Value> {
        let condstore = self.has("CONDSTORE") || self.has("QRESYNC");
        let unselect = self.has("UNSELECT");
        let path = path.to_string();
        with_live!(self, live, {
                // RFC 9051 §6.3.11: STATUS on the selected mailbox may be
                // answered from stale state. Unselect it first.
                if live.selected.as_deref() == Some(path.as_str()) {
                    let command = if unselect { "UNSELECT" } else { "CLOSE" };
                    timed(live.session.run_command_and_check_ok(command)).await?;
                    live.selected = None;
                }
                let items = format!("(MESSAGES UIDNEXT UIDVALIDITY UNSEEN{})", if condstore { " HIGHESTMODSEQ" } else { "" });
                let mailbox = match timed(live.session.status(utf7::encode(&path), items)).await {
                    Ok(m) => m,
                    Err(e) if e.code == code::SERVER_ERROR || e.code == code::FOLDER_NOT_FOUND || e.code == code::PROTOCOL_ERROR => {
                        return Err(MailError::new(code::FOLDER_NOT_FOUND, format!("No folder {path}")))
                    }
                    Err(e) => return Err(e),
                };
                Ok(json!({
                    "uidValidity": mailbox.uid_validity.map(|v| v.to_string()).unwrap_or_default(),
                    "uidNext": mailbox.uid_next,
                    "messages": mailbox.exists,
                    "unseen": mailbox.unseen.unwrap_or(0),
                    "highestModseq": mailbox.highest_modseq.map(|v| v.to_string()),
                }))
        })
    }

    async fn fetch_envelopes(&self, path: &str, query: &Value) -> Result<Value> {
        let path = path.to_string();
        let query = query.clone();
        with_live!(self, live, {
                Self::select(live, &path).await?;
                let exists = live.exists;
                if exists == 0 {
                    return Ok(json!([]));
                }
                let mut out = vec![];
                if let Some(uids) = query.get("uids").and_then(Value::as_array) {
                    for chunk in uids.chunks(FETCH_BATCH) {
                        out.extend(self.envelopes(live, &uid_set(chunk)?, true).await?);
                    }
                } else if let Some(after) = query.get("after").and_then(uid_number) {
                    // `n:*` always includes the highest UID, even below n.
                    let list = self.envelopes(live, &format!("{}:*", after + 1), true).await?;
                    out.extend(list.into_iter().filter(|m| m["uid"].as_u64().is_some_and(|u| u > after as u64)));
                } else {
                    // Sequence numbers are positions: 1 is the oldest, `exists` the newest.
                    let skip = query.get("skip").and_then(Value::as_u64).unwrap_or(0) as u32;
                    if exists <= skip {
                        return Ok(json!([]));
                    }
                    let end = exists - skip;
                    let last = query.get("last").and_then(Value::as_u64).map(|n| n as u32).unwrap_or(exists);
                    let start = end.saturating_sub(last.max(1) - 1).max(1);
                    out.extend(self.envelopes(live, &format!("{start}:{end}"), false).await?);
                }
                Ok(Value::Array(out))
        })
    }

    async fn fetch_flags(&self, path: &str, query: &Value) -> Result<Value> {
        let path = path.to_string();
        let query = query.clone();
        with_live!(self, live, {
                Self::select(live, &path).await?;
                if live.exists == 0 {
                    return Ok(json!([]));
                }
                let set = match query.get("uids").and_then(Value::as_array) {
                    Some(list) if list.is_empty() => return Ok(json!([])),
                    Some(list) => uid_set(list)?,
                    None => "1:*".to_string(),
                };
                let changed = query.get("changedSince").and_then(|v| v.as_str().and_then(|s| s.parse::<u64>().ok()).or(v.as_u64()));
                let q = match changed {
                    Some(n) => format!("(UID FLAGS MODSEQ) (CHANGEDSINCE {n})"),
                    None => "(UID FLAGS)".to_string(),
                };
                let list = Self::fetch_all(&mut live.session, &set, &q, true).await?;
                Ok(Value::Array(
                    list.iter()
                        .filter_map(|m| {
                            Some(json!({
                                "uid": m.uid?,
                                "flags": flags_json(m.flags().map(|f| flag_string(&f))),
                                "modseq": m.modseq.map(|n| n.to_string()),
                            }))
                        })
                        .collect(),
                ))
        })
    }

    async fn fetch_raw(&self, path: &str, uid: u32) -> Result<Value> {
        let path = path.to_string();
        with_live!(self, live, {
                Self::select(live, &path).await?;
                let not_found = || MailError::new(code::MESSAGE_NOT_FOUND, format!("No message {uid} in {path}"));
                if live.exists == 0 {
                    return Err(not_found());
                }
                let list = Self::fetch_all(&mut live.session, &uid.to_string(), "(UID BODY.PEEK[])", true).await?;
                let body = list.iter().find(|m| m.uid == Some(uid)).and_then(|m| m.body()).ok_or_else(not_found)?;
                Ok(bytes_to(body))
        })
    }

    async fn store(live: &mut Live, set: &str, query: &str) -> Result<()> {
        let stream = timed(live.session.uid_store(set, query)).await?;
        timed(stream.try_collect::<Vec<_>>()).await?;
        Ok(())
    }

    async fn set_flags(&self, path: &str, uids: &[Value], add: Vec<String>, remove: Vec<String>) -> Result<Value> {
        if uids.is_empty() {
            return Ok(Value::Null);
        }
        let set = uid_set(uids)?;
        let path = path.to_string();
        with_live!(self, live, {
                Self::select(live, &path).await?;
                if !add.is_empty() {
                    Self::store(live, &set, &format!("+FLAGS.SILENT ({})", add.join(" "))).await?;
                }
                if !remove.is_empty() {
                    Self::store(live, &set, &format!("-FLAGS.SILENT ({})", remove.join(" "))).await?;
                }
                Ok(Value::Null)
        })
    }

    async fn expunge(&self, live: &mut Live, set: &str) -> Result<()> {
        if self.has("UIDPLUS") {
            let stream = timed(live.session.uid_expunge(set)).await?;
            timed(stream.try_collect::<Vec<_>>()).await?;
        } else {
            let stream = timed(live.session.expunge()).await?;
            timed(stream.try_collect::<Vec<_>>()).await?;
        }
        Ok(())
    }

    async fn move_or_copy(&self, path: &str, uids: &[Value], destination: &str, moving: bool) -> Result<Value> {
        if uids.is_empty() {
            return Ok(Value::Null);
        }
        let set = uid_set(uids)?;
        let path = path.to_string();
        let target = utf7::encode(destination);
        let destination = destination.to_string();
        let native_move = self.has("MOVE");
        with_live!(self, live, {
                Self::select(live, &path).await?;
                let missing = |e: MailError| {
                    if e.code == code::SERVER_ERROR || e.code == code::FOLDER_NOT_FOUND {
                        MailError::new(code::FOLDER_NOT_FOUND, format!("Cannot reach {destination}: {}", e.message))
                    } else {
                        e
                    }
                };
                if moving && native_move {
                    timed(live.session.uid_mv(&set, &target)).await.map_err(missing)?;
                } else {
                    timed(live.session.uid_copy(&set, &target)).await.map_err(missing)?;
                    if moving {
                        Self::store(live, &set, "+FLAGS.SILENT (\\Deleted)").await?;
                        self.expunge(live, &set).await?;
                    }
                }
                Ok(Value::Null)
        })
    }

    async fn remove(&self, path: &str, uids: &[Value]) -> Result<Value> {
        if uids.is_empty() {
            return Ok(Value::Null);
        }
        let set = uid_set(uids)?;
        let path = path.to_string();
        with_live!(self, live, {
                Self::select(live, &path).await?;
                Self::store(live, &set, "+FLAGS.SILENT (\\Deleted)").await?;
                self.expunge(live, &set).await?;
                Ok(Value::Null)
        })
    }

    /// APPEND, reading the new UID from APPENDUID (RFC 4315) when the server gives it.
    async fn append(&self, path: &str, raw: &[u8], flags: Vec<String>, date: Option<i64>) -> Result<Value> {
        let mailbox = utf7::encode(path);
        let raw = raw.to_vec();
        with_live!(self, live, {
                let date = date
                    .and_then(chrono::DateTime::from_timestamp_millis)
                    .map(|d| format!(" \"{}\"", d.format("%d-%b-%Y %H:%M:%S +0000")))
                    .unwrap_or_default();
                let command = format!("APPEND {} ({}){} {{{}}}", quote(&mailbox), flags.join(" "), date, raw.len());
                let id = timed(live.session.run_command(&command)).await?;
                // Wait for the go-ahead, then send the message.
                loop {
                    let response = tokio::time::timeout(COMMAND_TIMEOUT, live.session.read_response())
                        .await
                        .map_err(|_| MailError::new(code::TIMEOUT, "The server took too long"))??
                        .ok_or_else(|| MailError::new(code::CONNECTION_LOST, "Connection closed"))?;
                    match response.parsed() {
                        Response::Continue(_) => break,
                        Response::Done { tag, status, outcome } if *tag == id => {
                            let message = outcome.information.as_deref().unwrap_or("").to_string();
                            return Err(match status {
                                Status::No if message.to_lowercase().contains("quota") => MailError::new(code::QUOTA_EXCEEDED, message),
                                Status::No => MailError::new(code::FOLDER_NOT_FOUND, message),
                                _ => MailError::new(code::SERVER_ERROR, message),
                            });
                        }
                        _ => {}
                    }
                }
                let stream = live.session.get_mut();
                stream.write_all(&raw).await?;
                stream.write_all(b"\r\n").await?;
                stream.flush().await?;
                loop {
                    let response = tokio::time::timeout(COMMAND_TIMEOUT, live.session.read_response())
                        .await
                        .map_err(|_| MailError::new(code::TIMEOUT, "The server took too long"))??
                        .ok_or_else(|| MailError::new(code::CONNECTION_LOST, "Connection closed"))?;
                    if let Response::Done { tag, status, outcome } = response.parsed() {
                        if *tag != id {
                            continue;
                        }
                        if *status != Status::Ok {
                            let message = outcome.information.as_deref().unwrap_or("Append failed").to_string();
                            return Err(if message.to_lowercase().contains("quota") {
                                MailError::new(code::QUOTA_EXCEEDED, message)
                            } else {
                                MailError::new(code::SERVER_ERROR, message)
                            });
                        }
                        let uid = match &outcome.code {
                            Some(ResponseCode::AppendUid(_, set)) => set.first().map(|m| match m {
                                imap_proto::rfc4315::UidSetMember::Uid(u) => *u,
                                imap_proto::rfc4315::UidSetMember::UidRange(r) => *r.start(),
                            }),
                            _ => None,
                        };
                        return Ok(json!({ "uid": uid }));
                    }
                }
        })
    }

    async fn search(&self, path: &str, query: &Value) -> Result<Value> {
        let literal_plus = self.has("LITERAL+");
        let mut terms = vec![];
        let mut utf8 = false;
        let mut text_term = |key: &str, value: Option<&Value>| -> Result<()> {
            let Some(value) = value.and_then(Value::as_str).filter(|v| !v.is_empty()) else { return Ok(()) };
            if value.contains(['\r', '\n']) {
                return Err(MailError::new(code::PROTOCOL_ERROR, "Invalid search text"));
            }
            if value.is_ascii() {
                terms.push(format!("{key} {}", quote(value)));
            } else if literal_plus {
                utf8 = true;
                terms.push(format!("{key} {{{}+}}\r\n{value}", value.len()));
            } else {
                // No way to send it safely without a continuation; search the ASCII part.
                terms.push(format!("{key} {}", quote(&value.chars().filter(char::is_ascii).collect::<String>())));
            }
            Ok(())
        };
        text_term("TEXT", query.get("text"))?;
        text_term("FROM", query.get("from"))?;
        text_term("TO", query.get("to"))?;
        text_term("SUBJECT", query.get("subject"))?;
        if let Some(since) = query.get("since").and_then(Value::as_i64) {
            terms.push(format!("SINCE {}", imap_date(since)));
        }
        if let Some(before) = query.get("before").and_then(Value::as_i64) {
            terms.push(format!("BEFORE {}", imap_date(before)));
        }
        if query.get("unseen").and_then(Value::as_bool) == Some(true) {
            terms.push("UNSEEN".into());
        }
        if query.get("flagged").and_then(Value::as_bool) == Some(true) {
            terms.push("FLAGGED".into());
        }
        if terms.is_empty() {
            terms.push("ALL".into());
        }
        let criteria = format!("{}{}", if utf8 { "CHARSET UTF-8 " } else { "" }, terms.join(" "));
        let path = path.to_string();
        with_live!(self, live, {
                Self::select(live, &path).await?;
                let found = timed(live.session.uid_search(&criteria)).await?;
                let mut uids: Vec<u32> = found.into_iter().collect();
                uids.sort_unstable();
                Ok(json!(uids))
        })
    }

    async fn folder_command(&self, command: &'static str, path: &str, to: Option<String>) -> Result<Value> {
        let from = utf7::encode(path);
        let to = to.map(|t| utf7::encode(&t));
        with_live!(self, live, {
                live.selected = None;
                match (command, to) {
                    ("RENAME", Some(to)) => timed(live.session.rename(&from, &to)).await?,
                    ("CREATE", _) => timed(live.session.create(&from)).await?,
                    _ => timed(live.session.delete(&from)).await?,
                }
                Ok(Value::Null)
        })
    }

    // ── Push ──

    /// Watch a folder; `listener` gets `{ type, path }` events. Returns a token for `unidle`.
    pub async fn idle(self: &Arc<Self>, path: &str, listener: Listener) -> Result<u64> {
        let token = self.next_listener.fetch_add(1, Ordering::SeqCst);
        let mut watchers = self.watchers.lock().await;
        if let Some(watcher) = watchers.get(path) {
            watcher.listeners.lock().unwrap().insert(token, listener);
            return Ok(token);
        }
        let (mut session, caps) = self.open_session().await?;
        let mailbox = match timed(session.examine(utf7::encode(path))).await {
            Ok(m) => m,
            Err(e) => {
                let _ = session.logout().await;
                return Err(if e.code == code::SERVER_ERROR { MailError::new(code::FOLDER_NOT_FOUND, e.message) } else { e });
            }
        };
        let listeners = Arc::new(std::sync::Mutex::new(HashMap::from([(token, listener)])));
        let (stop_tx, stop_rx) = oneshot::channel();
        watchers.insert(path.to_string(), Watcher { listeners: listeners.clone(), stop: Some(stop_tx) });
        drop(watchers);
        let this = self.clone();
        let path = path.to_string();
        let has_idle = caps.iter().any(|c| c.eq_ignore_ascii_case("IDLE"));
        tokio::spawn(async move {
            let error = this.watch(session, &path, mailbox.exists, has_idle, listeners, stop_rx).await;
            let mut watchers = this.watchers.lock().await;
            let ours = watchers.get(&path).is_some_and(|w| w.stop.is_none() || w.stop.as_ref().is_some_and(|s| s.is_closed()));
            if let Some(error) = error {
                if ours {
                    watchers.remove(&path);
                }
                drop(watchers);
                this.announce_drop(&error);
            }
        });
        Ok(token)
    }

    /// The watch loop; returns the error that ended it, or None when stopped.
    async fn watch(
        &self,
        mut session: Session<Conn>,
        path: &str,
        mut exists: u32,
        has_idle: bool,
        listeners: Arc<std::sync::Mutex<HashMap<u64, Listener>>>,
        mut stop: oneshot::Receiver<()>,
    ) -> Option<MailError> {
        let emit = |kind: &str| {
            let event = json!({ "type": kind, "path": path });
            for listener in listeners.lock().unwrap().values() {
                listener(event.clone());
            }
        };
        loop {
            if !has_idle {
                // No IDLE: look every minute.
                tokio::select! {
                    _ = &mut stop => { let _ = session.logout().await; return None }
                    _ = tokio::time::sleep(Duration::from_secs(60)) => {}
                }
                if let Err(e) = timed(session.noop()).await {
                    return Some(e);
                }
                while let Ok(update) = session.unsolicited_responses.try_recv() {
                    match update {
                        UnsolicitedResponse::Exists(n) if n > exists => {
                            exists = n;
                            emit("exists")
                        }
                        UnsolicitedResponse::Exists(n) => exists = n,
                        UnsolicitedResponse::Expunge(_) => {
                            exists = exists.saturating_sub(1);
                            emit("expunge")
                        }
                        _ => {}
                    }
                }
                continue;
            }
            let mut handle = session.idle();
            if let Err(e) = handle.init().await {
                return Some(e.into());
            }
            let mut stopping = false;
            let outcome = {
                let (wait, interrupt) = handle.wait_with_timeout(IDLE_RESTART);
                tokio::pin!(wait);
                tokio::select! {
                    r = &mut wait => r,
                    _ = &mut stop => {
                        stopping = true;
                        drop(interrupt);
                        wait.await
                    }
                }
            };
            match outcome {
                Ok(IdleResponse::NewData(data)) => match data.parsed() {
                    Response::MailboxData(MailboxDatum::Exists(n)) => {
                        if *n > exists {
                            emit("exists");
                        }
                        exists = *n;
                    }
                    // Some servers (Stalwart) report new mail as a STATUS update.
                    Response::MailboxData(MailboxDatum::Status { status, .. }) => {
                        let messages = status.iter().find_map(|a| match a {
                            imap_proto::StatusAttribute::Messages(n) => Some(*n),
                            _ => None,
                        });
                        if let Some(n) = messages {
                            if n > exists {
                                emit("exists");
                            } else if n < exists {
                                emit("expunge");
                            }
                            exists = n;
                        }
                    }
                    Response::Expunge(_) => {
                        exists = exists.saturating_sub(1);
                        emit("expunge");
                    }
                    Response::Fetch(..) => emit("flags"),
                    Response::Data { status: Status::Bye, .. } => {
                        return Some(MailError::new(code::CONNECTION_LOST, "The server ended the session"))
                    }
                    _ => {}
                },
                Ok(_) => {}
                Err(e) => return Some(e.into()),
            }
            session = match handle.done().await {
                Ok(s) => s,
                Err(e) => return if stopping { None } else { Some(e.into()) },
            };
            // Updates that arrived while IDLE was ending.
            while let Ok(update) = session.unsolicited_responses.try_recv() {
                match update {
                    UnsolicitedResponse::Exists(n) => {
                        if n > exists {
                            emit("exists");
                        }
                        exists = n;
                    }
                    UnsolicitedResponse::Expunge(_) => {
                        exists = exists.saturating_sub(1);
                        emit("expunge");
                    }
                    _ => {}
                }
            }
            if stopping {
                let _ = tokio::time::timeout(Duration::from_secs(5), session.logout()).await;
                return None;
            }
        }
    }

    pub async fn unidle(&self, token: u64) {
        let mut watchers = self.watchers.lock().await;
        let mut empty = None;
        for (path, watcher) in watchers.iter() {
            let mut listeners = watcher.listeners.lock().unwrap();
            if listeners.remove(&token).is_some() && listeners.is_empty() {
                empty = Some(path.clone());
            }
        }
        if let Some(path) = empty {
            if let Some(mut watcher) = watchers.remove(&path) {
                if let Some(stop) = watcher.stop.take() {
                    let _ = stop.send(());
                }
            }
        }
    }
}
