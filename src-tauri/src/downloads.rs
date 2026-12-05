use std::{
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};

use futures_util::StreamExt;
use serde::Serialize;
use tauri::command;
use tokio::{fs::OpenOptions, io::AsyncWriteExt};

const MAX_DOWNLOAD_BYTES: u64 = 512 * 1024 * 1024;
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedTrack {
    pub path: String,
    pub title: String,
    pub artist: String,
    pub format: String,
    pub size_bytes: u64,
}

fn host_is(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

fn is_allowed_download_url(url: &reqwest::Url) -> bool {
    if !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
        return false;
    }

    // YouTube audio must use this process's live tokenized bridge, never a
    // caller-selected loopback port or another local service.
    if crate::stream_proxy::is_proxy_url(url) {
        return true;
    }

    if url.scheme() != "https" || url.port_or_known_default() != Some(443) {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    [
        "archive.org",
        "audius.co",
        "jamendo.com",
        "apple.com",
        "itunes.apple.com",
        "mzstatic.com",
        "deezer.com",
    ]
    .iter()
    .any(|domain| host_is(host, domain))
}

fn download_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(DOWNLOAD_TIMEOUT)
            .user_agent(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
                 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            )
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() < 5 && is_allowed_download_url(attempt.url()) {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .build()
            .expect("failed to build download client")
    })
}

fn extension_from_mime(mime: &str) -> Option<&'static str> {
    let mime = mime.split(';').next()?.trim().to_ascii_lowercase();
    match mime.as_str() {
        "audio/mpeg" | "audio/mp3" => Some("mp3"),
        "audio/mp4" | "audio/x-m4a" | "video/mp4" => Some("m4a"),
        "audio/webm" => Some("webm"),
        "audio/ogg" | "application/ogg" => Some("ogg"),
        "audio/wav" | "audio/x-wav" | "audio/wave" => Some("wav"),
        "audio/flac" | "audio/x-flac" => Some("flac"),
        "audio/aac" | "audio/aacp" => Some("aac"),
        _ => None,
    }
}

fn extension_from_signature(prefix: &[u8]) -> Option<&'static str> {
    if prefix.len() >= 2 && prefix[0] == 0xff && prefix[1] & 0xf6 == 0xf0 {
        return Some("aac");
    }
    if prefix.starts_with(b"ID3")
        || (prefix.len() >= 2 && prefix[0] == 0xff && prefix[1] & 0xe0 == 0xe0)
    {
        return Some("mp3");
    }
    if prefix.starts_with(b"OggS") {
        return Some("ogg");
    }
    if prefix.starts_with(b"fLaC") {
        return Some("flac");
    }
    if prefix.len() >= 12 && &prefix[..4] == b"RIFF" && &prefix[8..12] == b"WAVE" {
        return Some("wav");
    }
    if prefix.len() >= 8 && &prefix[4..8] == b"ftyp" {
        return Some("m4a");
    }
    if prefix.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        return Some("webm");
    }
    None
}

fn detect_extension(
    response_mime: &str,
    requested_mime: &str,
    prefix: &[u8],
) -> Option<&'static str> {
    extension_from_mime(response_mime)
        .or_else(|| extension_from_signature(prefix))
        .or_else(|| extension_from_mime(requested_mime))
}

async fn download_to_temp(
    url: &str,
    requested_mime: &str,
    temp_path: &Path,
    owns_temp_file: &mut bool,
) -> Result<(String, u64), String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| String::from("Invalid download URL"))?;
    if !is_allowed_download_url(&parsed) {
        return Err(String::from(
            "This audio source is not allowed for downloads.",
        ));
    }

    let response = download_client()
        .get(parsed)
        .send()
        .await
        .map_err(|error| format!("download failed: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("download failed: HTTP {}", response.status()));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_DOWNLOAD_BYTES)
    {
        return Err(String::from(
            "The audio file exceeds the 512 MB download limit.",
        ));
    }

    let response_mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_string();
    let response_mime_base = response_mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !response_mime_base.is_empty()
        && !response_mime_base.starts_with("audio/")
        && response_mime_base != "application/ogg"
        && response_mime_base != "application/octet-stream"
        && response_mime_base != "binary/octet-stream"
        && response_mime_base != "video/mp4"
    {
        return Err(String::from("The source did not return an audio stream."));
    }

    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(temp_path)
        .await
        .map_err(|error| format!("cannot create temporary download: {error}"))?;
    *owns_temp_file = true;
    let mut stream = response.bytes_stream();
    let mut size = 0u64;
    let mut prefix = Vec::with_capacity(16);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| format!("download interrupted: {error}"))?;
        size = size
            .checked_add(chunk.len() as u64)
            .ok_or_else(|| String::from("The download size overflowed."))?;
        if size > MAX_DOWNLOAD_BYTES {
            return Err(String::from(
                "The audio file exceeds the 512 MB download limit.",
            ));
        }
        if prefix.len() < 16 {
            prefix.extend_from_slice(&chunk[..chunk.len().min(16 - prefix.len())]);
        }
        output
            .write_all(&chunk)
            .await
            .map_err(|error| format!("write failed: {error}"))?;
    }
    output
        .flush()
        .await
        .map_err(|error| format!("flush failed: {error}"))?;
    drop(output);

    let extension = detect_extension(&response_mime, requested_mime, &prefix)
        .ok_or_else(|| String::from("Could not identify the audio format; nothing was saved."))?;
    Ok((extension.to_string(), size))
}

fn download_dir() -> PathBuf {
    dirs::download_dir()
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_default())
        .join("Dholak")
}

fn sanitize(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|character| {
            if character == '\0'
                || character == '\\'
                || matches!(character, '<' | '>' | ':' | '"' | '/' | '|' | '?' | '*')
                || character.is_control()
            {
                ' '
            } else {
                character
            }
        })
        .collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        String::from("track")
    } else {
        cleaned.chars().take(80).collect()
    }
}

#[command]
pub(super) async fn download_track(
    url: String,
    title: String,
    artist: String,
    mime_type: Option<String>,
) -> Result<DownloadedTrack, String> {
    let base = download_dir();
    tokio::fs::create_dir_all(&base)
        .await
        .map_err(|error| format!("cannot create downloads dir: {error}"))?;

    let id = uuid::Uuid::new_v4().simple().to_string();
    let temp_path = base.join(format!(".dholak-{id}.part"));
    let mut owns_temp_file = false;
    let result = download_to_temp(
        &url,
        mime_type.as_deref().unwrap_or_default(),
        &temp_path,
        &mut owns_temp_file,
    )
    .await;
    let (format, size_bytes) = match result {
        Ok(result) => result,
        Err(error) => {
            if owns_temp_file {
                let _ = tokio::fs::remove_file(&temp_path).await;
            }
            return Err(error);
        }
    };

    let file_name = format!(
        "{} - {} ({}).{}",
        sanitize(&artist),
        sanitize(&title),
        &id[..8],
        format
    );
    let path = base.join(file_name);
    if let Err(error) = tokio::fs::rename(&temp_path, &path).await {
        let _ = tokio::fs::remove_file(&temp_path).await;
        return Err(format!("cannot finalize download: {error}"));
    }

    Ok(DownloadedTrack {
        path: path.to_string_lossy().into_owned(),
        title,
        artist,
        format,
        size_bytes,
    })
}

#[command]
pub(super) async fn delete_download(path: String) -> Result<(), String> {
    let base = download_dir();
    let target = PathBuf::from(&path);
    let target_canon = target
        .canonicalize()
        .map_err(|error| format!("cannot resolve path: {error}"))?;
    let base_canon = base
        .canonicalize()
        .map_err(|error| format!("cannot resolve downloads dir: {error}"))?;
    if !target_canon.starts_with(&base_canon) {
        return Err(String::from(
            "Refusing to delete outside the downloads folder.",
        ));
    }
    tokio::fs::remove_file(&target_canon)
        .await
        .map_err(|error| format!("cannot delete file: {error}"))?;
    Ok(())
}
