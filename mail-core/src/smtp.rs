//! Sending over SMTP submission (RFC 6409), as electron/mail/smtp.js does:
//! implicit TLS or STARTTLS (required, never optional), AUTH PLAIN or LOGIN
//! with a password, XOAUTH2 or OAUTHBEARER with a token, raw bytes sent as
//! they are, to the envelope recipients (Bcc included, never in a header).
//!
//! One connection per send: sends are rare and a phone may sleep between.

use crate::config::{pinned, Auth, Security, Server};
use crate::error::{code, MailError, Result};
use crate::tls::{self, Conn};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde_json::{json, Value};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

const TIMEOUT: Duration = Duration::from_secs(60);
const MAX_LINE: usize = 8 * 1024;

struct Reply {
    code: u16,
    lines: Vec<String>,
}

impl Reply {
    fn text(&self) -> String {
        self.lines.join(" ")
    }
}

pub(crate) async fn read_line<R: tokio::io::AsyncBufRead + Unpin>(reader: &mut R) -> Result<String> {
    let mut buf = Vec::new();
    let read = tokio::time::timeout(TIMEOUT, async {
        loop {
            let available = reader.fill_buf().await?;
            if available.is_empty() {
                return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "Connection closed"));
            }
            if let Some(i) = available.iter().position(|b| *b == b'\n') {
                buf.extend_from_slice(&available[..=i]);
                reader.consume(i + 1);
                return Ok(());
            }
            let n = available.len();
            buf.extend_from_slice(available);
            reader.consume(n);
            if buf.len() > MAX_LINE {
                return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "Line too long"));
            }
        }
    })
    .await;
    match read {
        Ok(Ok(())) => Ok(String::from_utf8_lossy(&buf).trim_end_matches(['\r', '\n']).to_string()),
        Ok(Err(e)) => Err(e.into()),
        Err(_) => Err(MailError::new(code::TIMEOUT, "The server took too long")),
    }
}

struct Smtp {
    stream: BufReader<Conn>,
}

impl Smtp {
    async fn reply(&mut self) -> Result<Reply> {
        let mut lines = vec![];
        loop {
            let line = read_line(&mut self.stream).await?;
            if line.len() < 3 || !line.as_bytes()[..3].iter().all(u8::is_ascii_digit) {
                return Err(MailError::new(code::PROTOCOL_ERROR, format!("Unexpected SMTP reply: {line}")));
            }
            let code: u16 = line[..3].parse().unwrap();
            let last = line.as_bytes().get(3) != Some(&b'-');
            lines.push(line.get(4..).unwrap_or("").to_string());
            if last {
                return Ok(Reply { code, lines });
            }
        }
    }

    async fn command(&mut self, line: &str) -> Result<Reply> {
        self.stream.get_mut().write_all(format!("{line}\r\n").as_bytes()).await?;
        self.stream.get_mut().flush().await?;
        self.reply().await
    }

    async fn expect(&mut self, line: &str, ok: &[u16]) -> Result<Reply> {
        let reply = self.command(line).await?;
        if ok.contains(&reply.code) {
            Ok(reply)
        } else {
            Err(MailError::new(code::SERVER_ERROR, format!("{} {}", reply.code, reply.text())))
        }
    }
}

/// Addresses go into commands: refuse anything that could break out of one.
fn safe_address(address: &str) -> Result<&str> {
    if address.is_empty() || address.len() > 320 || address.chars().any(|c| c.is_control() || "<> ".contains(c)) {
        return Err(MailError::new(code::SEND_REJECTED, format!("Invalid address {address:?}")));
    }
    Ok(address)
}

async fn ehlo(smtp: &mut Smtp) -> Result<Vec<String>> {
    let reply = smtp.expect("EHLO [127.0.0.1]", &[250]).await?;
    Ok(reply.lines.iter().skip(1).map(|l| l.to_ascii_uppercase()).collect())
}

/// A signed-in submission connection. An OAuth token the server refuses is
/// replaced once with a fresh one.
async fn open(server: &Server, auth: &Auth) -> Result<Smtp> {
    match open_once(server, auth, false).await {
        Err(e) if e.code == code::AUTH_FAILED && auth.refreshable() => {
            auth.invalidate();
            open_once(server, auth, true).await
        }
        result => result,
    }
}

async fn open_once(server: &Server, auth: &Auth, renew: bool) -> Result<Smtp> {
    let tcp = tls::tcp(&server.host, server.port).await?;
    let config = tls::client_config(pinned(server))?;
    let mut smtp = match server.security {
        Security::Tls => Smtp { stream: BufReader::new(Conn::Tls(Box::new(tls::upgrade(tcp, &server.host, config.clone()).await?))) },
        _ => Smtp { stream: BufReader::new(Conn::Plain(tcp)) },
    };
    let greeting = smtp.reply().await?;
    if greeting.code != 220 {
        return Err(MailError::new(code::SERVER_ERROR, greeting.text()));
    }
    let mut caps = ehlo(&mut smtp).await?;
    if server.security == Security::Starttls {
        if !caps.iter().any(|c| c == "STARTTLS") {
            return Err(MailError::new(code::TLS_ERROR, "The server does not offer STARTTLS"));
        }
        smtp.expect("STARTTLS", &[220]).await?;
        // Anything already buffered was sent before encryption: an injection.
        if !smtp.stream.buffer().is_empty() {
            return Err(MailError::new(code::TLS_ERROR, "Data before the TLS handshake"));
        }
        let Conn::Plain(tcp) = smtp.stream.into_inner() else { unreachable!() };
        smtp = Smtp { stream: BufReader::new(Conn::Tls(Box::new(tls::upgrade(tcp, &server.host, config).await?))) };
        caps = ehlo(&mut smtp).await?;
    }
    authenticate(&mut smtp, server, auth, &caps, renew).await?;
    Ok(smtp)
}

async fn authenticate(smtp: &mut Smtp, server: &Server, auth: &Auth, caps: &[String], renew: bool) -> Result<()> {
    let mechanisms: Vec<String> = caps
        .iter()
        .filter_map(|c| c.strip_prefix("AUTH").map(|m| m.trim_start_matches([' ', '=']).to_string()))
        .flat_map(|m| m.split_whitespace().map(str::to_string).collect::<Vec<_>>())
        .collect();
    let has = |m: &str| mechanisms.iter().any(|x| x == m);
    let user = &server.username;
    if user.contains(['\r', '\n']) {
        return Err(MailError::new(code::AUTH_FAILED, "Invalid username"));
    }
    let reply = match auth {
        Auth::Password { password } => {
            if has("PLAIN") || !has("LOGIN") {
                let token = B64.encode(format!("\0{user}\0{password}"));
                smtp.command(&format!("AUTH PLAIN {token}")).await?
            } else {
                let r = smtp.command("AUTH LOGIN").await?;
                if r.code != 334 {
                    return Err(MailError::new(code::AUTH_FAILED, r.text()));
                }
                let r = smtp.command(&B64.encode(user)).await?;
                if r.code != 334 {
                    return Err(MailError::new(code::AUTH_FAILED, r.text()));
                }
                smtp.command(&B64.encode(password)).await?
            }
        }
        Auth::OAuth2 { .. } => {
            let access_token = auth.bearer(renew).await?;
            let token = if has("XOAUTH2") || !has("OAUTHBEARER") {
                ("XOAUTH2", B64.encode(format!("user={user}\x01auth=Bearer {access_token}\x01\x01")))
            } else {
                ("OAUTHBEARER", B64.encode(format!("n,a={user},\x01auth=Bearer {access_token}\x01\x01")))
            };
            let mut r = smtp.command(&format!("AUTH {} {}", token.0, token.1)).await?;
            // A refused token comes back as a 334 with details; answer to finish.
            if r.code == 334 {
                r = smtp.command("").await?;
            }
            r
        }
    };
    match reply.code {
        235 => Ok(()),
        535 | 534 | 530 | 454 => Err(MailError::new(code::AUTH_FAILED, reply.text())),
        _ => Err(MailError::new(code::AUTH_FAILED, format!("{} {}", reply.code, reply.text()))),
    }
}

/// Raw message bytes with every line ending CRLF and leading dots doubled.
fn dot_stuff(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len() + raw.len() / 50 + 8);
    let mut line_start = true;
    let mut i = 0;
    while i < raw.len() {
        let b = raw[i];
        if line_start && b == b'.' {
            out.push(b'.');
        }
        if b == b'\n' && (i == 0 || raw[i - 1] != b'\r') {
            out.push(b'\r');
        }
        if b == b'\r' && raw.get(i + 1) != Some(&b'\n') {
            out.extend_from_slice(b"\r\n");
            line_start = true;
            i += 1;
            continue;
        }
        out.push(b);
        line_start = b == b'\n';
        i += 1;
    }
    if !out.ends_with(b"\r\n") {
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(b".\r\n");
    out
}

pub struct Sender {
    pub server: Option<Server>,
    pub auth: Auth,
}

impl Sender {
    fn server(&self) -> Result<&Server> {
        self.server.as_ref().ok_or_else(|| MailError::new(code::UNSUPPORTED, "No outgoing server"))
    }

    pub async fn verify(&self) -> Result<()> {
        let mut smtp = open(self.server()?, &self.auth).await?;
        let _ = smtp.command("QUIT").await;
        Ok(())
    }

    /// Send to the envelope recipients; returns `{ accepted, rejected, response }`.
    pub async fn send(&self, raw: &[u8], from: &str, to: &[String]) -> Result<Value> {
        if to.is_empty() {
            return Err(MailError::new(code::SEND_REJECTED, "No recipients").with_details(json!({ "rejected": [] })));
        }
        let from = safe_address(from)?;
        let recipients: Vec<&str> = to.iter().map(|a| safe_address(a)).collect::<Result<_>>()?;
        let mut smtp = open(self.server()?, &self.auth).await?;
        let r = smtp.command(&format!("MAIL FROM:<{from}>")).await?;
        if r.code != 250 {
            return Err(MailError::new(code::SEND_REJECTED, r.text()).with_details(json!({ "rejected": to })));
        }
        let mut accepted = vec![];
        let mut rejected = vec![];
        for rcpt in &recipients {
            let r = smtp.command(&format!("RCPT TO:<{rcpt}>")).await?;
            if r.code == 250 || r.code == 251 {
                accepted.push(rcpt.to_string());
            } else {
                rejected.push(rcpt.to_string());
            }
        }
        if accepted.is_empty() {
            let _ = smtp.command("RSET").await;
            let _ = smtp.command("QUIT").await;
            return Err(MailError::new(code::SEND_REJECTED, "All recipients rejected").with_details(json!({ "rejected": rejected })));
        }
        let r = smtp.command("DATA").await?;
        if r.code != 354 {
            return Err(MailError::new(code::SEND_REJECTED, r.text()));
        }
        smtp.stream.get_mut().write_all(&dot_stuff(raw)).await?;
        smtp.stream.get_mut().flush().await?;
        let done = smtp.reply().await?;
        let _ = smtp.command("QUIT").await;
        match done.code {
            250 => Ok(json!({ "accepted": accepted, "rejected": rejected, "response": format!("250 {}", done.text()) })),
            552 => Err(MailError::new(code::QUOTA_EXCEEDED, done.text())),
            _ => Err(MailError::new(code::SEND_REJECTED, done.text())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stuffs_dots_and_normalises_line_ends() {
        assert_eq!(dot_stuff(b"a\n.b\r\n..c\rd"), b"a\r\n..b\r\n...c\r\nd\r\n.\r\n".to_vec());
        assert_eq!(dot_stuff(b".\r\n"), b"..\r\n.\r\n".to_vec());
    }

    #[test]
    fn refuses_addresses_that_break_commands() {
        assert!(safe_address("a@b.c").is_ok());
        assert!(safe_address("a@b.c>\r\nRCPT TO:<x@y").is_err());
        assert!(safe_address("").is_err());
    }
}
