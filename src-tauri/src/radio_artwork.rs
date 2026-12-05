//! Local cache/proxy for broadcaster logos.
//!
//! Station favicons are hosted by hundreds of independent broadcasters. Many
//! block cross-origin image loads inside the WebView, so the frontend asks this
//! command instead. We fetch with a desktop browser user agent, validate the
//! response as a real image, and cache the bytes under the app cache directory.

use std::{
    hash::{Hash, Hasher},
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use futures_util::StreamExt;
use tauri::{AppHandle, Manager};

const MAX_ARTWORK_BYTES: usize = 1024 * 1024;
const MAX_CACHE_FILES: usize = 600;
const CACHE_TRIM_TO: usize = 480;
const CACHE_DIR: &str = "radio-artwork";

/// A separate client lets redirects be checked as carefully as the initial URL.
fn artwork_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(8))
            .connect_timeout(Duration::from_secs(4))
            .user_agent(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
                 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            )
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= 4 || !allowed_artwork_url(attempt.url().as_str()) {
                    attempt.stop()
                } else {
                    attempt.follow()
                }
            }))
            .build()
            .expect("failed to build radio artwork client")
    })
}

fn is_public_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    !(ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || ip.is_multicast()
        || octets[0] == 0
        || (octets[0] == 100 && (64..=127).contains(&octets[1]))
        || (octets[0] == 192 && octets[1] == 0 && octets[2] == 0)
        || (octets[0] == 198 && matches!(octets[1], 18 | 19)))
}

fn is_public_ipv6(ip: Ipv6Addr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    let segments = ip.segments();
    let top = segments[0];
    if top & 0xfe00 == 0xfc00 || top & 0xffc0 == 0xfe80 {
        return false;
    }
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_public_ipv4(v4);
    }
    if segments[..6].iter().all(|segment| *segment == 0) {
        let v4 = Ipv4Addr::new(
            (segments[6] >> 8) as u8,
            segments[6] as u8,
            (segments[7] >> 8) as u8,
            segments[7] as u8,
        );
        return is_public_ipv4(v4);
    }
    true
}

fn allowed_host(host: &str) -> bool {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host.ends_with(".lan")
    {
        return false;
    }
    let candidate = host
        .strip_prefix('[')
        .and_then(|value| value.strip_suffix(']'))
        .unwrap_or(&host);
    let Ok(ip) = candidate.parse::<IpAddr>() else {
        // A hostname can still resolve to a private address; the scheme and
        // hostname filters here cover the favicon URLs that are actually useful.
        return true;
    };
    match ip {
        IpAddr::V4(ip) => is_public_ipv4(ip),
        IpAddr::V6(ip) => is_public_ipv6(ip),
    }
}

fn allowed_artwork_url(raw: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(raw.trim()) else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    url.host_str().map(allowed_host).unwrap_or(false)
}

fn sniff_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        return Some("image/x-icon");
    }
    if bytes.starts_with(b"BM") {
        return Some("image/bmp");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" && matches!(&bytes[8..12], b"avif" | b"avis") {
        return Some("image/avif");
    }
    None
}

fn artwork_cache_key(station_id: &str, url: &str) -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    station_id.hash(&mut hasher);
    url.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

async fn cache_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("cannot resolve app cache: {e}"))?
        .join(CACHE_DIR);
    tokio::fs::create_dir_all(&directory)
        .await
        .map_err(|e| format!("cannot create artwork cache: {e}"))?;
    Ok(directory)
}

async fn fetch_artwork(url: &str) -> Result<Vec<u8>, String> {
    if !allowed_artwork_url(url) {
        return Err(String::from("Unsupported station artwork URL."));
    }
    let response = artwork_client()
        .get(url)
        .header(
            "Accept",
            "image/avif,image/webp,image/png,image/jpeg,image/gif,image/*",
        )
        .send()
        .await
        .map_err(|e| format!("artwork request failed: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("artwork request returned HTTP {status}"));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_ARTWORK_BYTES as u64)
    {
        return Err(String::from("station artwork is too large"));
    }

    let mut bytes = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("artwork download interrupted: {e}"))?;
        if bytes.len() + chunk.len() > MAX_ARTWORK_BYTES {
            return Err(String::from("station artwork is too large"));
        }
        bytes.extend_from_slice(&chunk);
    }
    if sniff_image_mime(&bytes).is_none() {
        return Err(String::from("station artwork was not a supported image"));
    }
    Ok(bytes)
}

async fn prune_cache(directory: &Path) {
    let Ok(mut entries) = tokio::fs::read_dir(directory).await else {
        return;
    };
    let mut files = Vec::new();
    while let Ok(Some(entry)) = entries.next_entry().await {
        let Ok(metadata) = entry.metadata().await else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        files.push((
            metadata
                .modified()
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH),
            entry.path(),
        ));
    }
    if files.len() <= MAX_CACHE_FILES {
        return;
    }
    files.sort_by_key(|(modified, _)| *modified);
    let remove_count = files.len().saturating_sub(CACHE_TRIM_TO);
    for (_, path) in files.into_iter().take(remove_count) {
        let _ = tokio::fs::remove_file(path).await;
    }
}

fn to_data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", STANDARD.encode(bytes))
}

/// Return a broadcaster logo as a data URL, reusing the on-disk cache when the
/// same station/icon was fetched before. Failures are deliberately soft: the
/// radio card keeps its generated artwork.
#[tauri::command]
pub async fn radio_artwork(
    app: AppHandle,
    station_id: String,
    url: String,
) -> Result<String, String> {
    let url = url.trim();
    if url.is_empty() {
        return Err(String::from("Missing station artwork URL."));
    }

    let directory = cache_directory(&app).await?;
    let path = directory.join(format!("{}.img", artwork_cache_key(&station_id, url)));

    if let Ok(bytes) = tokio::fs::read(&path).await {
        if let Some(mime) = sniff_image_mime(&bytes) {
            return Ok(to_data_url(mime, &bytes));
        }
    }

    let bytes = fetch_artwork(url).await?;
    let mime = sniff_image_mime(&bytes)
        .ok_or_else(|| String::from("station artwork was not a supported image"))?;

    // Cache failures never stop the logo from rendering. A temp file keeps a
    // half-written image from being served to a concurrent card request.
    let temp = directory.join(format!(
        "{}.{}.tmp",
        artwork_cache_key(&station_id, url),
        uuid::Uuid::new_v4()
    ));
    if tokio::fs::write(&temp, &bytes).await.is_ok() {
        if tokio::fs::rename(&temp, &path).await.is_err() {
            let _ = tokio::fs::remove_file(&temp).await;
        }
        prune_cache(&directory).await;
    }

    Ok(to_data_url(mime, &bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_common_station_logo_formats() {
        assert_eq!(
            sniff_image_mime(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]),
            Some("image/png")
        );
        assert_eq!(
            sniff_image_mime(&[0xff, 0xd8, 0xff, 0xe0]),
            Some("image/jpeg")
        );
        assert_eq!(sniff_image_mime(b"GIF89a..."), Some("image/gif"));
        assert_eq!(
            sniff_image_mime(b"RIFF\0\0\0\0WEBPVP8 "),
            Some("image/webp")
        );
        assert_eq!(
            sniff_image_mime(&[0x00, 0x00, 0x01, 0x00]),
            Some("image/x-icon")
        );
        assert_eq!(sniff_image_mime(b"\0\0\0\x18ftypavif"), Some("image/avif"));
    }

    #[test]
    fn rejects_non_image_payloads() {
        assert_eq!(
            sniff_image_mime(b"<!doctype html><html>blocked</html>"),
            None
        );
        assert_eq!(sniff_image_mime(br#"{"error":"not found"}"#), None);
    }

    #[test]
    fn allows_public_icon_hosts_and_rejects_local_targets() {
        assert!(allowed_artwork_url(
            "https://de1.api.radio-browser.info/favicon.ico"
        ));
        assert!(allowed_artwork_url("http://example.com/logo.png"));
        assert!(!allowed_artwork_url(
            "file:///C:/Windows/System32/drivers/etc/hosts"
        ));
        assert!(!allowed_artwork_url("http://localhost:1420/logo.png"));
        assert!(!allowed_artwork_url("http://127.0.0.1/logo.png"));
        assert!(!allowed_artwork_url("http://10.0.0.2/logo.png"));
        assert!(!allowed_artwork_url("http://192.168.1.1/logo.png"));
        assert!(!allowed_artwork_url("http://[::1]/logo.png"));
        assert!(!allowed_artwork_url("http://printer.local/logo.png"));
        assert!(!allowed_artwork_url(
            "https://user:pass@example.com/logo.png"
        ));
    }

    #[test]
    fn cache_key_is_stable_and_specific() {
        let first = artwork_cache_key("station-a", "https://example.com/a.png");
        assert_eq!(
            first,
            artwork_cache_key("station-a", "https://example.com/a.png")
        );
        assert_ne!(
            first,
            artwork_cache_key("station-b", "https://example.com/a.png")
        );
    }
}
