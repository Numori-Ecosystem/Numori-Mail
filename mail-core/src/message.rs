//! Envelopes and previews: header fields decoded, the preview text made the
//! same way as app/mail/mime/envelope.js (makePreview), and the body
//! structure read for attachments and the part a preview comes from.

use imap_proto::{BodyStructure, ContentEncoding};
use mail_parser::{AddressList, MessageParser, TextList};
use serde::Serialize;
use serde_json::{json, Value};

const PREVIEW_LENGTH: usize = 200;

#[derive(Debug, Clone, Serialize)]
pub struct Addr {
    pub name: String,
    pub address: String,
}

/// Header fields an envelope needs, decoded (RFC 2047, charsets).
#[derive(Debug, Default)]
pub struct Headers {
    pub subject: String,
    pub from: Option<Addr>,
    pub to: Vec<Addr>,
    pub cc: Vec<Addr>,
    pub reply_to: Vec<Addr>,
    pub date: Option<i64>,
    pub message_id: Option<String>,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
}

fn addresses(value: Option<AddressList<'_>>) -> Vec<Addr> {
    let Some(value) = value else { return vec![] };
    value
        .mailboxes()
        .filter_map(|a| {
            let address = a.address()?.to_lowercase();
            Some(Addr { name: a.name().unwrap_or("").to_string(), address })
        })
        .collect()
}

/// `<a@x> <b@y>` → ["<a@x>", "<b@y>"], from the raw header value.
fn id_list(raw: &str) -> Vec<String> {
    let mut out = vec![];
    let mut rest = raw;
    while let Some(start) = rest.find('<') {
        let Some(end) = rest[start..].find('>') else { break };
        let id = &rest[start..start + end + 1];
        if id.len() > 2 && !id[1..id.len() - 1].contains('<') {
            out.push(id.to_string());
        }
        rest = &rest[start + end + 1..];
    }
    out
}

fn first_id(value: Option<TextList<'_>>) -> Option<String> {
    value?.first().map(|t| format!("<{}>", t.trim_matches(|c| c == '<' || c == '>')))
}

/// Parse a header block (as fetched with BODY.PEEK[HEADER.FIELDS (...)]).
pub fn parse_headers(block: &[u8]) -> Headers {
    let mut bytes = block.to_vec();
    if !bytes.ends_with(b"\r\n\r\n") && !bytes.ends_with(b"\n\n") {
        bytes.extend_from_slice(b"\r\n");
    }
    let Some(message) = MessageParser::default().parse_headers(&bytes) else {
        return Headers::default();
    };
    // References from the raw text: the parser's list drops the brackets.
    let raw = String::from_utf8_lossy(block);
    let references = unfold_header(&raw, "references").map(|v| id_list(&v)).unwrap_or_default();
    Headers {
        subject: message.subject().unwrap_or("").to_string(),
        from: addresses(message.from()).into_iter().next(),
        to: addresses(message.to()),
        cc: addresses(message.cc()),
        reply_to: addresses(message.reply_to()),
        date: message.date().map(|d| d.to_timestamp() * 1000),
        message_id: message.message_id().map(|id| format!("<{id}>")),
        in_reply_to: first_id(message.in_reply_to()),
        references,
    }
}

/// The unfolded value of a header in a raw block, by name.
fn unfold_header(raw: &str, name: &str) -> Option<String> {
    let mut value: Option<String> = None;
    for line in raw.split('\n') {
        let line = line.trim_end_matches('\r');
        if let Some(v) = value.as_mut() {
            if line.starts_with(' ') || line.starts_with('\t') {
                v.push(' ');
                v.push_str(line.trim());
                continue;
            }
            break;
        }
        if let Some((key, rest)) = line.split_once(':') {
            if key.trim().eq_ignore_ascii_case(name) {
                value = Some(rest.trim().to_string());
            }
        }
    }
    value
}

/// makePreview from app/mail/mime/envelope.js: text, or HTML with tags,
/// styles and scripts removed; quoted lines and "On … wrote:" skipped.
pub fn make_preview(text: &str, html: &str) -> String {
    let source = if !text.is_empty() {
        text.to_string()
    } else if !html.is_empty() {
        html_to_text(html)
    } else {
        return String::new();
    };
    let lines: Vec<&str> = source
        .split('\n')
        .map(|l| l.trim_end_matches('\r'))
        .filter(|l| !l.trim_start().starts_with('>'))
        .filter(|l| {
            let t = l.trim_end();
            !(t.starts_with("On ") && t.ends_with("wrote:"))
        })
        .collect();
    let joined = lines.join(" ");
    let collapsed: String = joined.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(PREVIEW_LENGTH).collect()
}

fn html_to_text(html: &str) -> String {
    let lower = html.to_lowercase();
    let mut out = String::with_capacity(html.len());
    let mut i = 0;
    let bytes = html.as_bytes();
    while i < bytes.len() {
        if bytes[i] == b'<' {
            // Drop whole <style>, <script>, <head>, <title> elements.
            let rest = &lower[i..];
            let skipped = ["style", "script", "head", "title"].iter().find_map(|tag| {
                let open = format!("<{tag}");
                if rest.starts_with(&open) && rest[open.len()..].starts_with(|c: char| c == '>' || c.is_whitespace()) {
                    let close = format!("</{tag}>");
                    rest.find(&close).map(|end| end + close.len())
                } else {
                    None
                }
            });
            if let Some(len) = skipped {
                out.push(' ');
                i += len;
                continue;
            }
            let Some(end) = html[i..].find('>') else { break };
            let tag = &lower[i..i + end + 1];
            let block_end = tag.starts_with("<br")
                || ["</p>", "</div>", "</li>", "</tr>"].contains(&tag)
                || (tag.starts_with("</h") && tag.len() == 5);
            out.push(if block_end { '\n' } else { ' ' });
            i += end + 1;
            continue;
        }
        let ch = html[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
}

// ── Body structure ──

fn lower(s: &str) -> String {
    s.to_ascii_lowercase()
}

fn disposition(structure: &BodyStructure<'_>) -> Option<String> {
    let common = match structure {
        BodyStructure::Basic { common, .. }
        | BodyStructure::Text { common, .. }
        | BodyStructure::Message { common, .. }
        | BodyStructure::Multipart { common, .. } => common,
    };
    common.disposition.as_ref().map(|d| lower(&d.ty))
}

/// An S/MIME encrypted (or opaque signed) message's only part, which is the
/// message itself rather than an attachment.
const ENVELOPES: [&str; 2] = ["pkcs7-mime", "x-pkcs7-mime"];

/// Signature parts (OpenPGP, S/MIME), which are not attachments.
const SIGNATURES: [&str; 3] = ["pgp-signature", "pkcs7-signature", "x-pkcs7-signature"];

fn content_type(structure: &BodyStructure<'_>) -> (String, String) {
    let common = match structure {
        BodyStructure::Basic { common, .. }
        | BodyStructure::Text { common, .. }
        | BodyStructure::Message { common, .. }
        | BodyStructure::Multipart { common, .. } => common,
    };
    (lower(&common.ty.ty), lower(&common.ty.subtype))
}

/// Whether any leaf part is an attachment (as electron/mail/imap.js decides).
/// An encrypted message's parts and a signature are the message's envelope,
/// not attachments; what is inside is only known once it is opened.
pub fn has_attachments(structure: &BodyStructure<'_>) -> bool {
    match structure {
        BodyStructure::Multipart { .. } if content_type(structure).1 == "encrypted" => false,
        BodyStructure::Multipart { bodies, .. } => bodies.iter().any(has_attachments),
        other => {
            let (major, minor) = content_type(other);
            if major == "application" && (SIGNATURES.contains(&minor.as_str()) || ENVELOPES.contains(&minor.as_str())) {
                return false;
            }
            let disposition = disposition(other);
            if disposition.as_deref() == Some("attachment") {
                return true;
            }
            let (major, _) = content_type(other);
            major != "text" && major != "multipart" && disposition.as_deref() != Some("inline")
        }
    }
}

/// The part a preview is made from: the first text/plain, else the first
/// text/html, not an attachment.
#[derive(Debug, Clone)]
pub struct PreviewPart {
    pub section: Vec<u32>,
    pub html: bool,
    pub charset: String,
    pub encoding: String,
}

pub fn preview_part(structure: &BodyStructure<'_>) -> Option<PreviewPart> {
    let mut html = None;
    // Leaves depth-first, with their section numbers: a non-multipart message
    // is part 1; a multipart's children are 1, 2, … within it.
    fn walk<'a>(node: &'a BodyStructure<'a>, path: Vec<u32>, top: bool, out: &mut Vec<(Vec<u32>, &'a BodyStructure<'a>)>) {
        match node {
            BodyStructure::Multipart { bodies, .. } => {
                for (i, child) in bodies.iter().enumerate() {
                    let mut p = if top { vec![] } else { path.clone() };
                    p.push(i as u32 + 1);
                    walk(child, p, false, out);
                }
            }
            leaf => out.push((if top { vec![1] } else { path }, leaf)),
        }
    }
    let mut leaves = vec![];
    walk(structure, vec![], true, &mut leaves);
    for (path, node) in leaves {
        if disposition(node).as_deref() == Some("attachment") {
            continue;
        }
        let (major, minor) = content_type(node);
        if major != "text" || (minor != "plain" && minor != "html") {
            continue;
        }
        let (charset, encoding) = match node {
            BodyStructure::Text { common, other, .. } | BodyStructure::Basic { common, other, .. } => {
                let charset = common
                    .ty
                    .params
                    .as_ref()
                    .and_then(|ps| ps.iter().find(|(k, _)| k.eq_ignore_ascii_case("charset")).map(|(_, v)| v.to_string()))
                    .unwrap_or_else(|| "utf-8".into());
                let encoding = match &other.transfer_encoding {
                    ContentEncoding::Base64 => "base64".to_string(),
                    ContentEncoding::QuotedPrintable => "quoted-printable".to_string(),
                    _ => "8bit".to_string(),
                };
                (charset, encoding)
            }
            _ => ("utf-8".into(), "8bit".into()),
        };
        let part = PreviewPart { section: path, html: minor == "html", charset, encoding };
        if minor == "plain" {
            return Some(part);
        }
        if html.is_none() {
            html = Some(part);
        }
    }
    html
}

/// Decode the first bytes of a body part into a preview.
pub fn decode_preview(bytes: &[u8], part: &PreviewPart) -> String {
    let mut body = bytes.to_vec();
    if part.encoding == "base64" {
        // A truncated part: keep whole base64 quads only.
        body.retain(|b| b.is_ascii_alphanumeric() || *b == b'+' || *b == b'/');
        body.truncate(body.len() - body.len() % 4);
    }
    let mut synthetic = format!(
        "Content-Type: text/{}; charset=\"{}\"\r\nContent-Transfer-Encoding: {}\r\nMIME-Version: 1.0\r\n\r\n",
        if part.html { "html" } else { "plain" },
        part.charset.replace('"', ""),
        part.encoding
    )
    .into_bytes();
    synthetic.extend_from_slice(&body);
    let Some(message) = MessageParser::default().parse(&synthetic) else { return String::new() };
    if part.html {
        make_preview("", &message.body_html(0).unwrap_or_default())
    } else {
        make_preview(&message.body_text(0).unwrap_or_default(), "")
    }
}

/// IMAP flag strings → MessageFlags (app/mail/transport.js flagsFromList).
pub fn flags_json(flags: impl Iterator<Item = String>) -> Value {
    let mut seen = false;
    let mut flagged = false;
    let mut answered = false;
    let mut draft = false;
    let mut keywords = vec![];
    for flag in flags {
        match flag.to_ascii_lowercase().as_str() {
            "\\seen" => seen = true,
            "\\flagged" => flagged = true,
            "\\answered" => answered = true,
            "\\draft" => draft = true,
            "\\recent" | "\\deleted" => {}
            _ => keywords.push(flag),
        }
    }
    json!({ "seen": seen, "flagged": flagged, "answered": answered, "draft": draft, "keywords": keywords })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn previews_like_the_app() {
        assert_eq!(make_preview("Hello\n> quoted\nOn Mon, Ana wrote:\nthere  friend", ""), "Hello there friend");
        assert_eq!(
            make_preview("", "<html><head><title>x</title></head><style>p{}</style><p>One</p><p>Two&amp;three</p></html>"),
            "One Two&three"
        );
        assert_eq!(make_preview(&"a".repeat(300), "").len(), 200);
    }

    #[test]
    fn decodes_headers() {
        let h = parse_headers(
            b"Subject: =?UTF-8?B?SMOpbGxv?=\r\nFrom: \"Ana\" <Ana@Example.com>\r\nTo: a@x.org, B <b@y.org>\r\nMessage-ID: <id1@x>\r\nIn-Reply-To: <id0@x>\r\nReferences: <r1@x>\r\n <r2@x>\r\nDate: Mon, 02 Nov 2026 09:00:00 +0000\r\n",
        );
        assert_eq!(h.subject, "Héllo");
        assert_eq!(h.from.unwrap().address, "ana@example.com");
        assert_eq!(h.to.len(), 2);
        assert_eq!(h.message_id.as_deref(), Some("<id1@x>"));
        assert_eq!(h.in_reply_to.as_deref(), Some("<id0@x>"));
        assert_eq!(h.references, vec!["<r1@x>", "<r2@x>"]);
        assert_eq!(h.date, Some(1_793_610_000_000));
    }

    #[test]
    fn decodes_truncated_parts() {
        let part = PreviewPart { section: vec![1], html: false, charset: "utf-8".into(), encoding: "base64".into() };
        // "Héllo wörld" in base64, cut mid-quad.
        assert_eq!(decode_preview(b"SMOpbGxvIHfDtnJsZA=", &part), "Héllo wörl");
        let qp = PreviewPart { encoding: "quoted-printable".into(), ..part };
        assert_eq!(decode_preview(b"H=C3=A9llo =\r\nthere", &qp), "Héllo there");
    }
}
