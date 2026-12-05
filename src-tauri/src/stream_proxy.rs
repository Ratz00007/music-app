//! Loopback HTTP bridge for YouTube audio.
//!
//! Googlevideo rejects a direct browser media request from the Tauri origin even
//! though the URL itself is valid. The native side can fetch it, so this exposes
//! a tokenised, loopback-only HTTP endpoint that forwards the browser's Range
//! requests to the signed googlevideo URL. Tokens map to a URL; callers cannot
//! request an arbitrary address.

use std::{
    collections::HashMap,
    net::{Ipv4Addr, TcpListener as StdTcpListener},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use futures_util::StreamExt;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

const TOKEN_TTL: Duration = Duration::from_secs(2 * 60 * 60);
const MAX_HEADER_BYTES: usize = 16 * 1024;
const PROXY_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ANDROID_STREAM_UA: &str =
    "com.google.android.youtube/20.10.38 (Linux; U; Android 14; en_US) gzip";
const IOS_STREAM_UA: &str =
    "com.google.ios.youtube/20.10.6 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)";
const STREAM_UAS: [&str; 3] = [PROXY_UA, ANDROID_STREAM_UA, IOS_STREAM_UA];

struct ProxyEntry {
    url: String,
    at: Instant,
}

struct ProxyState {
    entries: Mutex<HashMap<String, ProxyEntry>>,
}

static STATE: OnceLock<ProxyState> = OnceLock::new();
static PORT: OnceLock<u16> = OnceLock::new();

fn state() -> &'static ProxyState {
    STATE.get_or_init(|| ProxyState {
        entries: Mutex::new(HashMap::new()),
    })
}

fn proxy_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(600))
            .user_agent(PROXY_UA)
            .build()
            .expect("failed to build stream bridge client")
    })
}

/// Confirm a resolved URL is a reachable full audio stream before it is cached.
/// Tests that the stream serves open-ended ranges (`bytes=0-`), which catches
/// mobile preview-only or throttled URLs that return 403 on full-stream reads.
pub async fn is_stream_reachable(upstream: &str) -> bool {
    for agent in STREAM_UAS {
        let first = proxy_client()
            .get(upstream)
            .header(reqwest::header::USER_AGENT, agent)
            .header(reqwest::header::ACCEPT_ENCODING, "identity")
            .header(reqwest::header::RANGE, "bytes=0-")
            .timeout(Duration::from_secs(5))
            .send()
            .await;
        if let Ok(first) = first {
            if first.status().is_success() {
                return true;
            }
        }
    }
    false
}

/// Bind the bridge synchronously so it is ready before the first play command.
pub fn init() {
    if PORT.get().is_some() {
        return;
    }
    let listener = match StdTcpListener::bind((Ipv4Addr::LOCALHOST, 0)) {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("stream bridge could not bind: {error}");
            return;
        }
    };
    if let Err(error) = listener.set_nonblocking(true) {
        eprintln!("stream bridge could not configure socket: {error}");
        return;
    }
    let Ok(address) = listener.local_addr() else {
        return;
    };
    if PORT.set(address.port()).is_err() {
        return;
    }

    tauri::async_runtime::spawn(async move {
        let listener = match TcpListener::from_std(listener) {
            Ok(listener) => listener,
            Err(error) => {
                eprintln!("stream bridge could not start: {error}");
                return;
            }
        };
        loop {
            match listener.accept().await {
                Ok((socket, _)) => {
                    tokio::spawn(handle_connection(socket));
                }
                Err(error) => {
                    eprintln!("stream bridge accept failed: {error}");
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            }
        }
    });
}

/// Return a loopback URL for an upstream stream. Falls back to the original URL
/// only if the bridge could not bind at startup.
pub fn proxy_url(upstream: &str) -> String {
    let Some(port) = PORT.get().copied() else {
        return upstream.to_string();
    };
    let token = uuid::Uuid::new_v4().simple().to_string();
    {
        let mut entries = state().entries.lock().unwrap();
        entries.retain(|_, entry| entry.at.elapsed() < TOKEN_TTL);
        entries.insert(
            token.clone(),
            ProxyEntry {
                url: upstream.to_string(),
                at: Instant::now(),
            },
        );
    }
    format!("http://127.0.0.1:{port}/audio/{token}")
}

/// Accept only a live URL issued by this process's loopback audio bridge.
pub fn is_proxy_url(url: &reqwest::Url) -> bool {
    let Some(port) = PORT.get().copied() else {
        return false;
    };
    if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") || url.port() != Some(port) {
        return false;
    }
    let Some(token) = token_from_path(url.path()) else {
        return false;
    };
    state()
        .entries
        .lock()
        .ok()
        .and_then(|entries| {
            entries
                .get(token)
                .map(|entry| entry.at.elapsed() < TOKEN_TTL)
        })
        .unwrap_or(false)
}

fn token_from_path(path: &str) -> Option<&str> {
    let path = path.split('?').next()?;
    path.strip_prefix("/audio/")
        .filter(|token| !token.is_empty() && token.len() <= 64)
}

fn header_value<'a>(head: &'a str, wanted: &str) -> Option<&'a str> {
    head.split("\r\n").skip(1).find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case(wanted)
            .then(|| value.trim())
            .filter(|value| !value.is_empty())
    })
}

fn safe_range(value: Option<&str>) -> Option<&str> {
    value.filter(|range| {
        range.starts_with("bytes=")
            && range.len() < 100
            && !range.contains('\r')
            && !range.contains('\n')
    })
}

fn safe_header<'a>(response: &'a reqwest::Response, name: &str) -> Option<&'a str> {
    response
        .headers()
        .get(name)?
        .to_str()
        .ok()
        .filter(|value| !value.contains('\r') && !value.contains('\n') && !value.is_empty())
}

async fn read_head(socket: &mut TcpStream) -> Option<String> {
    let mut buffer = Vec::with_capacity(4096);
    let mut chunk = [0u8; 2048];
    loop {
        if buffer.windows(4).any(|window| window == b"\r\n\r\n") {
            break;
        }
        if buffer.len() >= MAX_HEADER_BYTES {
            return None;
        }
        let read = socket.read(&mut chunk).await.ok()?;
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
    }
    let end = buffer.windows(4).position(|window| window == b"\r\n\r\n")?;
    Some(String::from_utf8_lossy(&buffer[..end + 4]).into_owned())
}

async fn respond(socket: &mut TcpStream, status: u16, reason: &str, body: &str) {
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\n\
         Content-Type: text/plain; charset=utf-8\r\n\
         Content-Length: {}\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Cache-Control: no-store\r\n\
         Connection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = socket.write_all(head.as_bytes()).await;
    let _ = socket.shutdown().await;
}

async fn handle_connection(mut socket: TcpStream) {
    let _ = socket.set_nodelay(true);
    let Some(head) = read_head(&mut socket).await else {
        return;
    };
    let Some(request_line) = head.lines().next() else {
        return;
    };
    let mut parts = request_line.split_whitespace();
    let Some(method) = parts.next() else {
        return;
    };
    let Some(path) = parts.next() else {
        return;
    };

    if method.eq_ignore_ascii_case("OPTIONS") {
        let response = "HTTP/1.1 204 No Content\r\n\
                        Access-Control-Allow-Origin: *\r\n\
                        Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
                        Access-Control-Allow-Headers: Range, Content-Type, Accept-Encoding, User-Agent\r\n\
                        Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges, Content-Type, ETag, Last-Modified\r\n\
                        Access-Control-Max-Age: 86400\r\n\
                        Content-Length: 0\r\n\
                        Connection: close\r\n\r\n";
        let _ = socket.write_all(response.as_bytes()).await;
        let _ = socket.shutdown().await;
        return;
    }
    if !method.eq_ignore_ascii_case("GET") && !method.eq_ignore_ascii_case("HEAD") {
        respond(&mut socket, 405, "Method Not Allowed", "Method not allowed").await;
        return;
    }

    let Some(token) = token_from_path(path) else {
        respond(&mut socket, 404, "Not Found", "Unknown stream").await;
        return;
    };
    let upstream_url = {
        let entries = state().entries.lock().unwrap();
        entries
            .get(token)
            .filter(|entry| entry.at.elapsed() < TOKEN_TTL)
            .map(|entry| entry.url.clone())
    };
    let Some(upstream_url) = upstream_url else {
        respond(&mut socket, 404, "Not Found", "Stream expired").await;
        return;
    };

    let range = safe_range(header_value(&head, "range"));
    let mut upstream = None;
    for (index, agent) in STREAM_UAS.iter().enumerate() {
        let mut request = proxy_client()
            .get(&upstream_url)
            .header(reqwest::header::ACCEPT, "*/*")
            .header(reqwest::header::ACCEPT_ENCODING, "identity")
            .header(reqwest::header::USER_AGENT, *agent);
        if let Some(range) = range {
            request = request.header(reqwest::header::RANGE, range);
        }
        let Ok(response) = request.send().await else {
            continue;
        };
        // Fail over on any non-success response so the proxy agrees with
        // `is_stream_reachable`: a URL is reachable if some user-agent can
        // serve it. Keep the last response when every user-agent fails.
        if !response.status().is_success() && index + 1 < STREAM_UAS.len() {
            continue;
        }
        upstream = Some(response);
        break;
    }
    let Some(upstream) = upstream else {
        respond(&mut socket, 502, "Bad Gateway", "Audio source unavailable").await;
        return;
    };

    let status = upstream.status();
    let content_length = safe_header(&upstream, "content-length").map(str::to_string);
    let content_type = safe_header(&upstream, "content-type").unwrap_or("application/octet-stream");
    let content_range = safe_header(&upstream, "content-range");
    let accept_ranges = safe_header(&upstream, "accept-ranges").unwrap_or("bytes");
    let etag = safe_header(&upstream, "etag");
    let last_modified = safe_header(&upstream, "last-modified");
    let is_head = method.eq_ignore_ascii_case("HEAD");
    let chunked = !is_head && content_length.is_none() && !status.is_redirection();

    let mut response_head = format!(
        "HTTP/1.1 {} {}\r\n\
         Content-Type: {content_type}\r\n\
         Accept-Ranges: {accept_ranges}\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
         Access-Control-Allow-Headers: Range, Content-Type, Accept-Encoding, User-Agent\r\n\
         Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges, Content-Type, ETag, Last-Modified\r\n\
         Cross-Origin-Resource-Policy: cross-origin\r\n\
         Cache-Control: no-store\r\n\
         Connection: close\r\n",
        status.as_u16(),
        status.canonical_reason().unwrap_or(""),
    );
    if let Some(length) = &content_length {
        response_head.push_str(&format!("Content-Length: {length}\r\n"));
    }
    if let Some(range) = content_range {
        response_head.push_str(&format!("Content-Range: {range}\r\n"));
    }
    if let Some(etag) = etag {
        response_head.push_str(&format!("ETag: {etag}\r\n"));
    }
    if let Some(last_modified) = last_modified {
        response_head.push_str(&format!("Last-Modified: {last_modified}\r\n"));
    }
    if chunked {
        response_head.push_str("Transfer-Encoding: chunked\r\n");
    }
    response_head.push_str("\r\n");
    if socket.write_all(response_head.as_bytes()).await.is_err() {
        return;
    }
    if is_head || status.as_u16() == 204 || status.as_u16() == 304 {
        let _ = socket.shutdown().await;
        return;
    }

    let mut body = upstream.bytes_stream();
    while let Some(chunk) = body.next().await {
        let Ok(chunk) = chunk else {
            break;
        };
        if chunk.is_empty() {
            continue;
        }
        if chunked {
            let prefix = format!("{:X}\r\n", chunk.len());
            if socket.write_all(prefix.as_bytes()).await.is_err()
                || socket.write_all(&chunk).await.is_err()
                || socket.write_all(b"\r\n").await.is_err()
            {
                return;
            }
        } else if socket.write_all(&chunk).await.is_err() {
            return;
        }
    }
    if chunked {
        let _ = socket.write_all(b"0\r\n\r\n").await;
    }
    let _ = socket.shutdown().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_only_audio_tokens() {
        assert_eq!(token_from_path("/audio/abc123"), Some("abc123"),);
        assert_eq!(token_from_path("/audio/abc123?x=1"), Some("abc123"));
        assert_eq!(token_from_path("/other/abc123"), None);
        assert_eq!(token_from_path("/audio/"), None);
    }

    #[test]
    fn only_single_safe_byte_ranges_are_forwarded() {
        assert_eq!(safe_range(Some("bytes=0-")), Some("bytes=0-"));
        assert_eq!(safe_range(Some("items=0-")), None);
        assert_eq!(safe_range(Some("bytes=0-\r\nX-Injected: 1")), None);
    }
}
