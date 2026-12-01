//! Whether something answers on a port, for account discovery
//! (electron/mail/setup.js `reachable`): a TLS handshake, whatever the
//! certificate, for implicit TLS; a TCP connection otherwise. Nothing is
//! sent, and the connection is closed at once.

use crate::tls;
use std::time::Duration;

const PROBE_TIMEOUT: Duration = Duration::from_secs(4);

pub async fn reachable(host: &str, port: u16, implicit_tls: bool) -> bool {
    let attempt = async {
        let tcp = tls::tcp(host, port).await.ok()?;
        if implicit_tls {
            tls::upgrade(tcp, host, tls::inspect_config()).await.ok()?;
        }
        Some(())
    };
    matches!(tokio::time::timeout(PROBE_TIMEOUT, attempt).await, Ok(Some(())))
}
