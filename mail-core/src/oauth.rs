//! OAuth access tokens on the phones, kept as the desktop keeps them in its
//! main process (electron/mail/oauth/tokens.js): the app stores only the
//! refresh token; access tokens live here, in memory, shared by every
//! session of an account, refreshed a few minutes before they expire, and
//! renewed once when a server refuses one. A provider that rotates refresh
//! tokens (Microsoft) is followed, and the app is told to store the new one.
//!
//! The sign-in itself happens in the system browser (the MailCore plugin);
//! the code it brings back is exchanged here, so the app never holds an
//! access token. The token endpoints are fixed per provider; only the
//! development Stalwart's may be given, and only on a loopback address.

use crate::error::{code, MailError, Result};
use crate::http::Http;
use base64::engine::general_purpose::{STANDARD as B64, URL_SAFE_NO_PAD as B64URL};
use base64::Engine;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

const EARLY: Duration = Duration::from_secs(5 * 60);
/// The redirect the phone apps register with providers (RFC 8252 §7.1).
pub const REDIRECT_SCHEME: &str = "mail.numori.app";

pub type Rotate = Arc<dyn Fn(String) + Send + Sync>;

#[derive(Debug, Clone)]
pub struct Provider {
    pub id: String,
    token_url: String,
    client_id: String,
    client_secret: Option<String>,
    trusted_certificate: Option<String>,
}

fn bad(what: &str) -> MailError {
    MailError::new(code::PROTOCOL_ERROR, format!("Invalid sign-in settings: {what}"))
}

fn safe(value: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && value.chars().all(|c| c.is_ascii_graphic())
}

impl Provider {
    pub fn new(
        id: &str,
        client_id: Option<&str>,
        client_secret: Option<&str>,
        token_url: Option<&str>,
        trusted_certificate: Option<&str>,
    ) -> Result<Provider> {
        let client_id = client_id.filter(|c| safe(c, 512)).ok_or_else(|| bad("client"))?;
        let client_secret = client_secret.filter(|s| !s.is_empty());
        if client_secret.is_some_and(|s| !safe(s, 512)) {
            return Err(bad("client secret"));
        }
        let (token_url, trusted_certificate) = match id {
            "google" => ("https://oauth2.googleapis.com/token".to_string(), None),
            "microsoft" => ("https://login.microsoftonline.com/common/oauth2/v2.0/token".to_string(), None),
            // Development only: the local Stalwart, from the host or the Android emulator.
            "stalwart" => {
                let url = token_url.ok_or_else(|| bad("token endpoint"))?;
                let uri: http::Uri = url.parse().map_err(|_| bad("token endpoint"))?;
                let local = uri.scheme_str() == Some("https")
                    && matches!(uri.host(), Some("127.0.0.1" | "10.0.2.2"))
                    && uri.path() == "/auth/token";
                if !local {
                    return Err(bad("token endpoint"));
                }
                (url.to_string(), trusted_certificate.filter(|c| !c.is_empty() && c.len() < 20_000).map(str::to_string))
            }
            _ => return Err(MailError::new(code::UNSUPPORTED, format!("Sign-in with {id} is not available"))),
        };
        Ok(Provider {
            id: id.to_string(),
            token_url,
            client_id: client_id.to_string(),
            client_secret: client_secret.map(str::to_string),
            trusted_certificate,
        })
    }

    fn from_json(value: &Value) -> Result<Provider> {
        let text = |key: &str| value.get(key).and_then(Value::as_str);
        Provider::new(
            text("provider").unwrap_or(""),
            text("clientId"),
            text("clientSecret"),
            text("tokenUrl"),
            text("trustedCertificate"),
        )
    }
}

struct Entry {
    access_token: String,
    expires_at: Instant,
    next: Option<String>,
}

/// refresh token → its access token, and its successor once rotated.
static CACHE: LazyLock<std::sync::Mutex<HashMap<String, Entry>>> = LazyLock::new(Default::default);
/// One refresh at a time: concurrent sessions wait for it and share the result.
static REFRESHING: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(Default::default);

/// The newest refresh token in a chain of rotations.
fn latest(refresh_token: &str) -> String {
    let cache = CACHE.lock().unwrap();
    let mut token = refresh_token.to_string();
    for _ in 0..20 {
        match cache.get(&token).and_then(|e| e.next.clone()) {
            Some(next) => token = next,
            None => break,
        }
    }
    token
}

fn cached(refresh_token: &str) -> Option<String> {
    let cache = CACHE.lock().unwrap();
    cache.get(refresh_token).filter(|e| e.expires_at > Instant::now() + EARLY).map(|e| e.access_token.clone())
}

/// Forget an access token a server refused, so the next one is fresh.
pub fn invalidate(refresh_token: &str) {
    let current = latest(refresh_token);
    if let Some(entry) = CACHE.lock().unwrap().get_mut(&current) {
        entry.expires_at = Instant::now();
    }
}

/// A valid access token for an account.
pub async fn access_token(provider: &Provider, refresh_token: &str, renew: bool, rotate: Option<&Rotate>) -> Result<String> {
    let before = latest(refresh_token);
    if before != refresh_token {
        if let Some(rotate) = rotate {
            rotate(before.clone());
        }
    }
    if !renew {
        if let Some(token) = cached(&before) {
            return Ok(token);
        }
    }
    let _one = REFRESHING.lock().await;
    // Someone else may have refreshed while this waited.
    let current = latest(refresh_token);
    if let Some(token) = cached(&current).filter(|_| !renew || current != before) {
        return Ok(token);
    }
    let tokens = token_request(provider, &[("grant_type", "refresh_token"), ("refresh_token", &current)]).await?;
    let next = tokens.refresh_token.clone().filter(|t| *t != current);
    let expires_at = Instant::now() + tokens.expires_in;
    {
        let mut cache = CACHE.lock().unwrap();
        cache.insert(current.clone(), Entry { access_token: tokens.access_token.clone(), expires_at, next: next.clone() });
        if let Some(next) = &next {
            cache.insert(next.clone(), Entry { access_token: tokens.access_token.clone(), expires_at, next: None });
        }
    }
    if let (Some(next), Some(rotate)) = (next, rotate) {
        rotate(next);
    }
    Ok(tokens.access_token)
}

struct Tokens {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: Duration,
    id_token: Option<String>,
    username: Option<String>,
}

fn form(pairs: &[(&str, &str)]) -> String {
    let encode = |s: &str| {
        s.bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
                b' ' => "+".to_string(),
                _ => format!("%{b:02X}"),
            })
            .collect::<String>()
    };
    pairs.iter().map(|(k, v)| format!("{}={}", encode(k), encode(v))).collect::<Vec<_>>().join("&")
}

/// POST to the provider's token endpoint (electron/mail/oauth/flow.js tokenRequest).
async fn token_request(provider: &Provider, params: &[(&str, &str)]) -> Result<Tokens> {
    let http = Http::new("oauth".into(), &json!({ "trustedCertificate": provider.trusted_certificate }), Arc::new(|_| {}))?;
    let mut pairs = vec![("client_id", provider.client_id.as_str())];
    if let Some(secret) = &provider.client_secret {
        pairs.push(("client_secret", secret));
    }
    pairs.extend_from_slice(params);
    let reply = http
        .request(
            &json!({
                "method": "POST",
                "url": provider.token_url,
                "headers": { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" },
                "body": form(&pairs),
            })
            .to_string(),
        )
        .await?;
    http.close().await;
    let status = reply["status"].as_u64().unwrap_or(0);
    let body = crate::config::bytes_from(&reply["body"]).unwrap_or_default();
    let data: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let text = |key: &str| data.get(key).and_then(Value::as_str).map(str::to_string);
    if (200..300).contains(&status) {
        if let Some(access_token) = text("access_token") {
            let seconds = data.get("expires_in").and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok())).unwrap_or(3600);
            return Ok(Tokens {
                access_token,
                refresh_token: text("refresh_token"),
                expires_in: Duration::from_secs(seconds.max(60)),
                id_token: text("id_token"),
                username: text("username"),
            });
        }
    }
    let error = text("error");
    let description = text("error_description");
    // invalid_grant: revoked, expired, or the password changed.
    if error.as_deref() == Some("invalid_grant") {
        return Err(MailError::new(code::AUTH_EXPIRED, description.unwrap_or_else(|| "Sign-in has expired".into()))
            .with_details(json!({ "oauth": error })));
    }
    if status >= 500 {
        return Err(MailError::new(code::SERVER_ERROR, format!("Token endpoint error {status}")));
    }
    Err(MailError::new(
        code::AUTH_FAILED,
        description.or(error.clone()).unwrap_or_else(|| format!("Token request refused ({status})")),
    )
    .with_details(json!({ "oauth": error })))
}

/// The claims of an ID token, read without checking its signature: it came
/// straight from the token endpoint over TLS.
fn id_token_email(id_token: &str) -> Option<String> {
    let part = id_token.split('.').nth(1)?;
    let bytes = B64URL.decode(part.trim_end_matches('=')).or_else(|_| B64.decode(part)).ok()?;
    let claims: Value = serde_json::from_slice(&bytes).ok()?;
    claims.get("email").or_else(|| claims.get("preferred_username")).and_then(Value::as_str).map(str::to_lowercase)
}

/// The code from the browser → `{ refreshToken, email }`. The access token
/// is kept here for the account's first connection.
///
/// `{ provider, clientId, clientSecret?, tokenUrl?, trustedCertificate?, code, codeVerifier, redirectUri }`
pub async fn exchange(request_json: &str) -> Result<Value> {
    let request: Value = serde_json::from_str(request_json).map_err(|_| bad("not JSON"))?;
    let provider = Provider::from_json(&request)?;
    let text = |key: &str| request.get(key).and_then(Value::as_str).unwrap_or("");
    let (code, verifier, redirect) = (text("code"), text("codeVerifier"), text("redirectUri"));
    if !safe(code, 4096) {
        return Err(bad("code"));
    }
    // RFC 7636: 43 to 128 unreserved characters.
    if !(43..=128).contains(&verifier.len()) || !verifier.chars().all(|c| c.is_ascii_alphanumeric() || "-._~".contains(c)) {
        return Err(bad("code verifier"));
    }
    if !redirect.starts_with(&format!("{REDIRECT_SCHEME}:")) || !safe(redirect, 512) {
        return Err(bad("redirect"));
    }
    let tokens = token_request(
        &provider,
        &[("grant_type", "authorization_code"), ("code", code), ("redirect_uri", redirect), ("code_verifier", verifier)],
    )
    .await?;
    let refresh_token = tokens.refresh_token.clone().ok_or_else(|| MailError::new(code::AUTH_FAILED, "The provider gave no refresh token"))?;
    CACHE.lock().unwrap().insert(
        refresh_token.clone(),
        Entry { access_token: tokens.access_token.clone(), expires_at: Instant::now() + tokens.expires_in, next: None },
    );
    let email = tokens.id_token.as_deref().and_then(id_token_email).or(tokens.username.map(|u| u.to_lowercase()));
    Ok(json!({ "refreshToken": refresh_token, "email": email }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_endpoints_are_fixed_except_the_local_development_one() {
        let microsoft = Provider::new("microsoft", Some("abc"), None, Some("https://evil.example/token"), None).unwrap();
        assert_eq!(microsoft.token_url, "https://login.microsoftonline.com/common/oauth2/v2.0/token");
        assert!(Provider::new("stalwart", Some("abc"), None, Some("https://10.0.2.2:10443/auth/token"), None).is_ok());
        assert!(Provider::new("stalwart", Some("abc"), None, Some("https://evil.example/auth/token"), None).is_err());
        assert!(Provider::new("stalwart", Some("abc"), None, Some("http://127.0.0.1:10443/auth/token"), None).is_err());
        assert!(Provider::new("yahoo", Some("abc"), None, None, None).is_err());
        assert!(Provider::new("google", None, None, None, None).is_err());
        assert!(Provider::new("google", Some("a b"), None, None, None).is_err());
    }

    #[test]
    fn encodes_forms() {
        assert_eq!(form(&[("a", "b c"), ("redirect_uri", "mail.numori.app:/x?y=1&z")]), "a=b+c&redirect_uri=mail.numori.app%3A%2Fx%3Fy%3D1%26z");
    }

    #[test]
    fn reads_the_address_from_an_id_token() {
        let claims = B64URL.encode(br#"{"email":"Ana@Example.net"}"#);
        assert_eq!(id_token_email(&format!("x.{claims}.y")), Some("ana@example.net".into()));
        assert_eq!(id_token_email("not a token"), None);
    }

    #[test]
    fn follows_rotations() {
        CACHE.lock().unwrap().insert("r1".into(), Entry { access_token: "a".into(), expires_at: Instant::now(), next: Some("r2".into()) });
        CACHE.lock().unwrap().insert("r2".into(), Entry { access_token: "b".into(), expires_at: Instant::now() + Duration::from_secs(3600), next: None });
        assert_eq!(latest("r1"), "r2");
        assert_eq!(cached("r2"), Some("b".into()));
        invalidate("r1");
        assert_eq!(cached("r2"), None);
    }
}
