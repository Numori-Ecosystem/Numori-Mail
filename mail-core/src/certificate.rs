//! Read a server's certificate without trusting it, so the user can decide
//! whether to (electron/mail/certificate.js). The only place a handshake is
//! completed without verification; nothing is sent over the connection
//! except what STARTTLS needs, and it is closed at once.

use crate::error::{code, MailError, Result};
use crate::smtp::read_line;
use crate::tls;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rustls::pki_types::CertificateDer;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncWriteExt, BufReader};
use x509_parser::prelude::*;

fn refused(what: &str) -> MailError {
    MailError::new(code::PROTOCOL_ERROR, format!("The server did not offer {what}"))
}

async fn expect<R: tokio::io::AsyncBufRead + Unpin>(reader: &mut R, done: impl Fn(&str) -> Option<bool>, what: &str) -> Result<()> {
    loop {
        let line = read_line(reader).await?;
        match done(&line) {
            Some(true) => return Ok(()),
            Some(false) => return Err(refused(what)),
            None => {}
        }
    }
}

pub fn pem(der: &[u8]) -> String {
    let body = B64.encode(der);
    let lines: Vec<&str> = body.as_bytes().chunks(64).map(|c| std::str::from_utf8(c).unwrap()).collect();
    format!("-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----\n", lines.join("\n"))
}

/// `AB:CD:…`, as Node writes fingerprint256.
fn fingerprint(der: &[u8]) -> String {
    Sha256::digest(der).iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":")
}

/// What verification would say about it, with the codes Node uses (the app
/// turns them into an explanation).
fn problem(host: &str, der: &CertificateDer<'static>) -> Option<String> {
    use rustls::client::danger::ServerCertVerifier;
    let roots = rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
    let verifier = rustls::client::WebPkiServerVerifier::builder_with_provider(
        std::sync::Arc::new(roots),
        std::sync::Arc::new(rustls::crypto::ring::default_provider()),
    )
    .build()
    .ok()?;
    let name = tls::server_name(host).ok()?;
    match verifier.verify_server_cert(der, &[], &name, &[], rustls::pki_types::UnixTime::now()) {
        Ok(_) => None,
        Err(rustls::Error::InvalidCertificate(e)) => Some(
            match e {
                rustls::CertificateError::Expired | rustls::CertificateError::ExpiredContext { .. } => "CERT_HAS_EXPIRED",
                rustls::CertificateError::NotValidYet | rustls::CertificateError::NotValidYetContext { .. } => "CERT_NOT_YET_VALID",
                rustls::CertificateError::NotValidForName | rustls::CertificateError::NotValidForNameContext { .. } => {
                    "ERR_TLS_CERT_ALTNAME_INVALID"
                }
                rustls::CertificateError::UnknownIssuer => {
                    let self_signed = X509Certificate::from_der(der).map(|(_, c)| c.subject() == c.issuer()).unwrap_or(false);
                    if self_signed {
                        "DEPTH_ZERO_SELF_SIGNED_CERT"
                    } else {
                        "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
                    }
                }
                _ => "UNKNOWN",
            }
            .to_string(),
        ),
        Err(_) => Some("UNKNOWN".into()),
    }
}

/// `{ host, port, starttls?: 'imap' | 'pop3' | 'smtp' }` → the certificate's details.
pub async fn probe(host: &str, port: u16, starttls: Option<&str>) -> Result<Value> {
    let tcp = tls::tcp(host, port).await?;
    let tcp = if let Some(kind) = starttls {
        let mut reader = BufReader::new(tcp);
        match kind {
            "pop3" => {
                expect(&mut reader, |l| if l.starts_with("+OK") { Some(true) } else if l.starts_with("-ERR") { Some(false) } else { None }, "POP3").await?;
                reader.get_mut().write_all(b"STLS\r\n").await?;
                expect(&mut reader, |l| if l.starts_with("+OK") { Some(true) } else if l.starts_with("-ERR") { Some(false) } else { None }, "STLS").await?;
            }
            "imap" => {
                expect(&mut reader, |l| {
                    let u = l.to_ascii_uppercase();
                    if u.starts_with("* OK") || u.starts_with("* PREAUTH") { Some(true) } else if u.starts_with("* BYE") { Some(false) } else { None }
                }, "IMAP").await?;
                reader.get_mut().write_all(b"a1 STARTTLS\r\n").await?;
                expect(&mut reader, |l| {
                    let u = l.to_ascii_uppercase();
                    if u.starts_with("A1 OK") { Some(true) } else if u.starts_with("A1 NO") || u.starts_with("A1 BAD") { Some(false) } else { None }
                }, "STARTTLS").await?;
            }
            "smtp" => {
                let reply = |l: &str| -> Option<bool> {
                    if l.len() >= 4 && &l[3..4] == " " {
                        Some(l.starts_with('2'))
                    } else {
                        None
                    }
                };
                expect(&mut reader, reply, "SMTP").await?;
                reader.get_mut().write_all(b"EHLO numori.invalid\r\n").await?;
                expect(&mut reader, reply, "EHLO").await?;
                reader.get_mut().write_all(b"STARTTLS\r\n").await?;
                expect(&mut reader, reply, "STARTTLS").await?;
            }
            _ => return Err(MailError::new(code::PROTOCOL_ERROR, "Unknown STARTTLS kind")),
        }
        reader.into_inner()
    } else {
        tcp
    };
    let stream = tls::upgrade(tcp, host, tls::inspect_config()).await?;
    let der = stream
        .get_ref()
        .1
        .peer_certificates()
        .and_then(|c| c.first())
        .map(|c| c.clone().into_owned())
        .ok_or_else(|| MailError::new(code::TLS_ERROR, "The server presented no certificate"))?;
    drop(stream);
    let (_, cert) = X509Certificate::from_der(der.as_ref()).map_err(|_| MailError::new(code::TLS_ERROR, "Unreadable certificate"))?;
    let cn = |name: &X509Name<'_>| name.iter_common_name().next().and_then(|c| c.as_str().ok()).unwrap_or("").to_string();
    let org = |name: &X509Name<'_>| name.iter_organization().next().and_then(|c| c.as_str().ok()).unwrap_or("").to_string();
    let issuer = {
        let c = cn(cert.issuer());
        if c.is_empty() { org(cert.issuer()) } else { c }
    };
    let alt_names = cert
        .subject_alternative_name()
        .ok()
        .flatten()
        .map(|ext| {
            ext.value
                .general_names
                .iter()
                .map(|n| match n {
                    GeneralName::DNSName(d) => format!("DNS:{d}"),
                    GeneralName::IPAddress(ip) if ip.len() == 4 => format!("IP Address:{}.{}.{}.{}", ip[0], ip[1], ip[2], ip[3]),
                    other => format!("{other}"),
                })
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    let problem = problem(host, &der);
    Ok(json!({
        "pem": pem(der.as_ref()),
        "fingerprint": fingerprint(der.as_ref()),
        "subject": cn(cert.subject()),
        "issuer": issuer,
        "validFrom": cert.validity().not_before.to_rfc2822().unwrap_or_default(),
        "validTo": cert.validity().not_after.to_rfc2822().unwrap_or_default(),
        "altNames": alt_names,
        "trusted": problem.is_none(),
        "problem": problem,
    }))
}
