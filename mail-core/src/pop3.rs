//! POP3 (RFC 1939, CAPA RFC 2449, STLS RFC 2595): a port of
//! electron/mail/pop3client.js and pop3.js. Binary-safe, STLS required when
//! chosen, credentials refused if they contain a line break.
//!
//! The transport keeps the desktop's rules (see pop3.js): one folder, flags
//! on the device only, short sessions opened on demand and ended ten seconds
//! after the last use, a fresh session for every question about what is in
//! the mailbox now, and QUIT after deleting so the server applies it.

use crate::config::{bytes_to, path_arg, pinned, uids_arg, Auth, Security, Server};
use crate::error::{code, MailError, Result};
use crate::message::{make_preview, parse_headers};
use crate::smtp::{read_line, Sender};
use crate::tls::{self, Conn};
use mail_parser::MessageParser;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::Mutex;

const INBOX: &str = "INBOX";
const PREVIEW_LINES: u32 = 20;
const UID_VALIDITY: &str = "pop3-uidl";
const SESSION_IDLE: Duration = Duration::from_secs(10);
const MAX_RESPONSE: usize = 100 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(30);

struct Client {
    stream: BufReader<Conn>,
}

impl Client {
    async fn status(&mut self) -> Result<String> {
        let line = read_line(&mut self.stream).await?;
        if let Some(rest) = line.strip_prefix("-ERR") {
            return Err(MailError::new(code::SERVER_ERROR, rest.trim().to_string()).with_details(json!({ "pop3": true })));
        }
        if !line.starts_with('+') {
            return Err(MailError::new(code::PROTOCOL_ERROR, format!("Unexpected reply: {}", &line[..line.len().min(80)])));
        }
        Ok(line)
    }

    async fn command(&mut self, line: &str) -> Result<String> {
        self.stream.get_mut().write_all(format!("{line}\r\n").as_bytes()).await?;
        self.stream.get_mut().flush().await?;
        self.status().await
    }

    /// A multi-line reply's body, the final "." removed and dot-stuffing undone.
    async fn multiline(&mut self, line: &str) -> Result<Vec<u8>> {
        self.command(line).await?;
        let mut body = Vec::new();
        let read = tokio::time::timeout(TIMEOUT * 4, async {
            loop {
                let mut raw = Vec::new();
                let n = self.stream.read_until(b'\n', &mut raw).await?;
                if n == 0 {
                    return Err(MailError::new(code::CONNECTION_LOST, "Connection closed"));
                }
                if raw == b".\r\n" || raw == b".\n" {
                    return Ok(());
                }
                if raw.starts_with(b"..") {
                    raw.remove(0);
                }
                body.extend_from_slice(&raw);
                if body.len() > MAX_RESPONSE {
                    return Err(MailError::new(code::PROTOCOL_ERROR, "Response too large"));
                }
            }
        })
        .await;
        match read {
            Ok(Ok(())) => Ok(body),
            Ok(Err(e)) => Err(e),
            Err(_) => Err(MailError::new(code::TIMEOUT, "The POP3 server stopped answering")),
        }
    }

    async fn capa(&mut self) -> Vec<String> {
        match self.multiline("CAPA").await {
            Ok(data) => String::from_utf8_lossy(&data)
                .lines()
                .filter_map(|l| l.split_whitespace().next().map(str::to_ascii_uppercase))
                .collect(),
            Err(_) => vec![],
        }
    }

    async fn open(server: &Server, password: &str) -> Result<Client> {
        if server.username.contains(['\r', '\n']) || password.contains(['\r', '\n']) {
            return Err(MailError::new(code::AUTH_FAILED, "Username or password contains a line break"));
        }
        let tcp = tls::tcp(&server.host, server.port).await?;
        let config = tls::client_config(pinned(server))?;
        let conn = match server.security {
            Security::Tls => Conn::Tls(Box::new(tls::upgrade(tcp, &server.host, config.clone()).await?)),
            _ => Conn::Plain(tcp),
        };
        let mut client = Client { stream: BufReader::new(conn) };
        client.status().await?; // greeting
        if server.security == Security::Starttls {
            if !client.capa().await.iter().any(|c| c == "STLS") {
                return Err(MailError::new(code::TLS_ERROR, "The server does not offer STARTTLS"));
            }
            client.command("STLS").await?;
            if !client.stream.buffer().is_empty() {
                return Err(MailError::new(code::TLS_ERROR, "Data before the TLS handshake"));
            }
            let Conn::Plain(tcp) = client.stream.into_inner() else { unreachable!() };
            client = Client { stream: BufReader::new(Conn::Tls(Box::new(tls::upgrade(tcp, &server.host, config).await?))) };
        }
        let signed_in = async {
            client.command(&format!("USER {}", server.username)).await?;
            client.command(&format!("PASS {password}")).await
        }
        .await;
        if let Err(e) = signed_in {
            if e.details.get("pop3").is_some() {
                let lower = e.message.to_lowercase();
                let code = if lower.contains("in-use") || lower.contains("lock") { code::SERVER_ERROR } else { code::AUTH_FAILED };
                return Err(MailError::new(code, e.message));
            }
            return Err(e);
        }
        Ok(client)
    }

    async fn quit(mut self) {
        let _ = tokio::time::timeout(Duration::from_secs(5), self.command("QUIT")).await;
    }
}

struct State {
    client: Option<Client>,
    connected: bool,
    /// uid → (number, size) for the current session; uids in mailbox order.
    index: HashMap<String, (u32, u64)>,
    order: Vec<String>,
    /// Incremented with every use, so an idle timer knows if it is stale.
    generation: u64,
}

pub struct Pop3 {
    incoming: Server,
    password: Option<String>,
    smtp: Sender,
    state: Mutex<State>,
}

fn inbox_only(path: &str) -> Result<()> {
    if path.eq_ignore_ascii_case(INBOX) {
        Ok(())
    } else {
        Err(MailError::new(code::FOLDER_NOT_FOUND, format!("POP3 has no folder {path}")))
    }
}

fn no_flags() -> Value {
    json!({ "seen": false, "flagged": false, "answered": false, "draft": false, "keywords": [] })
}

impl Pop3 {
    pub fn new(incoming: Server, outgoing: Option<Server>, auth: Auth) -> Arc<Self> {
        let password = match &auth {
            Auth::Password { password } => Some(password.clone()),
            Auth::OAuth2 { .. } => None,
        };
        Arc::new(Pop3 {
            incoming,
            password,
            smtp: Sender { server: outgoing, auth },
            state: Mutex::new(State { client: None, connected: false, index: HashMap::new(), order: vec![], generation: 0 }),
        })
    }

    pub fn capabilities(&self) -> Value {
        json!({
            "folders": false, "idle": false, "orderedUids": false, "condstore": false, "move": false,
            "search": false, "append": false, "send": self.smtp.server.is_some(), "manageFolders": false,
            "serverFlags": false,
        })
    }

    async fn start(&self, state: &mut State) -> Result<()> {
        let password = self
            .password
            .as_deref()
            .ok_or_else(|| MailError::new(code::UNSUPPORTED, "POP3 accounts sign in with a password"))?;
        let mut client = Client::open(&self.incoming, password).await?;
        let uidl = client.multiline("UIDL").await?;
        let list = client.multiline("LIST").await?;
        let sizes: HashMap<u32, u64> = String::from_utf8_lossy(&list)
            .lines()
            .filter_map(|l| {
                let mut it = l.split_whitespace();
                Some((it.next()?.parse().ok()?, it.next()?.parse().ok()?))
            })
            .collect();
        let mut entries: Vec<(u32, String)> = String::from_utf8_lossy(&uidl)
            .lines()
            .filter_map(|l| {
                let mut it = l.split_whitespace();
                Some((it.next()?.parse().ok()?, it.next()?.to_string()))
            })
            .collect();
        entries.sort_by_key(|(n, _)| *n);
        state.index = entries.iter().map(|(n, u)| (u.clone(), (*n, sizes.get(n).copied().unwrap_or(0)))).collect();
        state.order = entries.into_iter().map(|(_, u)| u).collect();
        state.client = Some(client);
        Ok(())
    }

    async fn end(state: &mut State) {
        if let Some(client) = state.client.take() {
            client.quit().await;
        }
    }

    async fn restart(&self, state: &mut State) -> Result<()> {
        Self::end(state).await;
        self.start(state).await
    }

    /// The session, opening one when there is none.
    async fn session<'a>(&self, state: &'a mut State) -> Result<&'a mut Client> {
        if !state.connected {
            return Err(MailError::new(code::CONNECTION_LOST, "Not connected"));
        }
        if state.client.is_none() {
            self.start(state).await?;
        }
        Ok(state.client.as_mut().unwrap())
    }

    /// End the session a little after its last use.
    fn schedule_end(self: &Arc<Self>, generation: u64) {
        let this = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(SESSION_IDLE).await;
            let mut state = this.state.lock().await;
            if state.generation == generation {
                Self::end(&mut state).await;
            }
        });
    }

    async fn envelope_of(client: &mut Client, uid: &str, number: u32, size: u64) -> Result<Value> {
        let head = client.multiline(&format!("TOP {number} {PREVIEW_LINES}")).await?;
        let header_end = head.windows(4).position(|w| w == b"\r\n\r\n").map(|i| i + 4).unwrap_or(head.len());
        let headers = parse_headers(&head[..header_end]);
        let message = MessageParser::default().parse(&head);
        let preview = message
            .as_ref()
            .map(|m| make_preview(&m.body_text(0).unwrap_or_default(), &m.body_html(0).unwrap_or_default()))
            .unwrap_or_default();
        let attachments = message
            .as_ref()
            .is_some_and(|m| m.attachments().any(|a| !a.is_inline() || a.content_id().is_none()));
        let mixed = String::from_utf8_lossy(&head[..header_end]).to_ascii_lowercase().contains("content-type: multipart/mixed");
        Ok(json!({
            "uid": uid,
            "messageId": headers.message_id,
            "inReplyTo": headers.in_reply_to,
            "references": headers.references,
            "subject": headers.subject,
            "from": headers.from,
            "to": headers.to,
            "cc": headers.cc,
            "replyTo": headers.reply_to,
            "date": headers.date.unwrap_or_else(|| chrono::Utc::now().timestamp_millis()),
            "size": size,
            "flags": no_flags(),
            "hasAttachments": attachments || mixed,
            "preview": preview,
            "modseq": null,
        }))
    }

    pub async fn call(self: &Arc<Self>, method: &str, args: &[Value]) -> Result<Value> {
        let mut state = self.state.lock().await;
        state.generation += 1;
        let generation = state.generation;
        let result = self.run(&mut state, method, args).await;
        drop(state);
        self.schedule_end(generation);
        result
    }

    async fn run(&self, state: &mut State, method: &str, args: &[Value]) -> Result<Value> {
        let as_uids = |list: Vec<Value>| -> Vec<String> {
            list.iter().map(|u| u.as_str().map(str::to_string).unwrap_or_else(|| u.to_string())).collect()
        };
        match method {
            "connect" => {
                if !state.connected {
                    self.start(state).await?;
                    state.connected = true;
                }
                Ok(json!({ "capabilities": self.capabilities() }))
            }
            "listFolders" => {
                if !state.connected {
                    return Err(MailError::new(code::CONNECTION_LOST, "Not connected"));
                }
                Ok(json!([{ "path": INBOX, "name": "Inbox", "delimiter": "", "specialUse": ["\\Inbox"], "selectable": true }]))
            }
            "status" => {
                inbox_only(&path_arg(args, 0)?)?;
                self.session(state).await?;
                self.restart(state).await?;
                Ok(json!({ "uidValidity": UID_VALIDITY, "uidNext": null, "messages": state.order.len(), "unseen": 0, "highestModseq": null }))
            }
            "fetchEnvelopes" => {
                inbox_only(&path_arg(args, 0)?)?;
                let query = args.get(1).cloned().unwrap_or(json!({}));
                self.session(state).await?;
                let uids: Vec<String> = if let Some(list) = query.get("uids").and_then(Value::as_array) {
                    let wanted = as_uids(list.clone());
                    if wanted.iter().any(|u| !state.index.contains_key(u)) {
                        self.restart(state).await?;
                    }
                    wanted.into_iter().filter(|u| state.index.contains_key(u)).collect()
                } else {
                    self.restart(state).await?;
                    match query.get("last").and_then(Value::as_u64) {
                        None => state.order.clone(),
                        Some(last) => {
                            let skip = query.get("skip").and_then(Value::as_u64).unwrap_or(0) as usize;
                            let end = state.order.len().saturating_sub(skip);
                            state.order[end.saturating_sub(last as usize)..end].to_vec()
                        }
                    }
                };
                let mut out = vec![];
                for uid in uids {
                    let (number, size) = state.index[&uid];
                    let client = state.client.as_mut().unwrap();
                    out.push(Self::envelope_of(client, &uid, number, size).await?);
                }
                Ok(Value::Array(out))
            }
            "fetchFlags" => {
                inbox_only(&path_arg(args, 0)?)?;
                let query = args.get(1).cloned().unwrap_or(json!({}));
                self.session(state).await?;
                let uids = match query.get("uids").and_then(Value::as_array) {
                    Some(list) => as_uids(list.clone()).into_iter().filter(|u| state.index.contains_key(u)).collect(),
                    None => {
                        self.restart(state).await?;
                        state.order.clone()
                    }
                };
                Ok(Value::Array(uids.into_iter().map(|uid| json!({ "uid": uid, "flags": no_flags(), "modseq": null })).collect()))
            }
            "fetchRaw" => {
                inbox_only(&path_arg(args, 0)?)?;
                let uid = args.get(1).map(|u| u.as_str().map(str::to_string).unwrap_or_else(|| u.to_string())).unwrap_or_default();
                self.session(state).await?;
                if !state.index.contains_key(&uid) {
                    self.restart(state).await?;
                }
                let (number, _) = *state.index.get(&uid).ok_or_else(|| MailError::new(code::MESSAGE_NOT_FOUND, format!("No message {uid}")))?;
                let raw = state.client.as_mut().unwrap().multiline(&format!("RETR {number}")).await?;
                Ok(bytes_to(&raw))
            }
            "setFlags" => {
                inbox_only(&path_arg(args, 0)?)?;
                Ok(Value::Null)
            }
            "remove" => {
                inbox_only(&path_arg(args, 0)?)?;
                let uids = as_uids(uids_arg(args, 1)?);
                self.session(state).await?;
                if uids.iter().any(|u| !state.index.contains_key(u)) {
                    self.restart(state).await?;
                }
                let numbers: Vec<u32> = uids.iter().filter_map(|u| state.index.get(u).map(|(n, _)| *n)).collect();
                if numbers.is_empty() {
                    return Ok(Value::Null);
                }
                for n in numbers {
                    state.client.as_mut().unwrap().command(&format!("DELE {n}")).await?;
                }
                self.restart(state).await?;
                Ok(Value::Null)
            }
            "move" | "copy" => Err(MailError::new(code::UNSUPPORTED, "POP3 has only one folder")),
            "append" => Err(MailError::new(code::UNSUPPORTED, "POP3 cannot store messages")),
            "search" => Err(MailError::new(code::UNSUPPORTED, "POP3 cannot search")),
            "send" => {
                let raw = crate::config::bytes_from(args.first().unwrap_or(&Value::Null))?;
                let envelope = args.get(1).cloned().unwrap_or(json!({}));
                let from = envelope.get("from").and_then(Value::as_str).unwrap_or("").to_string();
                let to: Vec<String> = envelope
                    .get("to")
                    .and_then(Value::as_array)
                    .map(|l| l.iter().filter_map(|a| a.as_str().map(str::to_string)).collect())
                    .unwrap_or_default();
                self.smtp.send(&raw, &from, &to).await
            }
            other => Err(MailError::new(code::PROTOCOL_ERROR, format!("Refused {other}"))),
        }
    }

    pub async fn close(&self) {
        let mut state = self.state.lock().await;
        state.connected = false;
        state.generation += 1;
        Self::end(&mut state).await;
    }

    pub async fn verify_outgoing(&self) -> Result<()> {
        self.smtp.verify().await
    }
}
