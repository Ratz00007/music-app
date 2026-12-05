use std::{
    collections::{HashMap, HashSet},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use super::search_chain::SearchChainProvider;
use super::*;
use futures_util::future::{BoxFuture, join_all};
use serde::{Deserialize, Serialize};

const MAX_TRACKS_PER_SOURCE: usize = 24;
const MAX_ARCHIVE_METADATA: usize = 8;
const SEARCH_CACHE_TTL: Duration = Duration::from_secs(600);

/// A single source's search result plus the relaxed query, when YouTube had to
/// fall back to one (drives the "Showing results for…" message).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSourceResult {
    pub tracks: Vec<Track>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_query: Option<String>,
    /// The chain steps that were actually attempted for this source.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub statuses: Vec<SearchStepStatus>,
    /// True when earlier chain steps were empty/failed and a later step supplied results.
    #[serde(default)]
    pub partial: bool,
}

#[derive(Clone)]
struct SearchCacheEntry {
    tracks: Vec<Track>,
    fallback_query: Option<String>,
    statuses: Vec<SearchStepStatus>,
    partial: bool,
    at: Instant,
}

static SEARCH_CACHE: OnceLock<Mutex<HashMap<String, SearchCacheEntry>>> = OnceLock::new();

fn search_cache() -> &'static Mutex<HashMap<String, SearchCacheEntry>> {
    SEARCH_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Drop entries older than `SEARCH_CACHE_TTL` so the cache cannot grow for the
/// whole process lifetime. Called on read and before every insert.
fn prune_search_cache(cache: &mut HashMap<String, SearchCacheEntry>) {
    cache.retain(|_, entry| entry.at.elapsed() < SEARCH_CACHE_TTL);
}

/// Cache key: source/query/limit/region plus a short fingerprint of the API key
/// material that affects results, so rotating a key or switching a Piped
/// instance invalidates cached entries instead of serving stale ones.
fn search_cache_key(
    source: &str,
    query: &str,
    limit: usize,
    region: &str,
    keys: &ApiKeys,
) -> String {
    let fingerprint = {
        let mut material = String::new();
        if let Some(value) = keys
            .piped_instance
            .as_deref()
            .filter(|v| !v.trim().is_empty())
        {
            material.push_str("piped=");
            material.push_str(value.trim());
        }
        if let Some(value) = keys
            .jamendo_client_id
            .as_deref()
            .filter(|v| !v.trim().is_empty())
        {
            material.push_str("|jamendo=");
            material.push_str(value.trim());
        }
        if let Some(value) = keys
            .youtube_api_key
            .as_deref()
            .filter(|v| !v.trim().is_empty())
        {
            material.push_str("|youtube=");
            material.push_str(value.trim());
        }
        // FNV-1a 64-bit: short, stable, and dependency-free.
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for byte in material.bytes() {
            hash ^= byte as u64;
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        format!("{hash:016x}")
    };
    format!(
        "{}|{}|{}|{}|{}",
        source,
        query.trim().to_ascii_lowercase(),
        limit,
        region.trim().to_ascii_uppercase(),
        fingerprint
    )
}

fn json_first_string(v: &serde_json::Value) -> Option<String> {
    match v {
        serde_json::Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
        serde_json::Value::Array(items) => items.iter().find_map(json_first_string),
        _ => None,
    }
}

fn parse_archive_duration_ms(raw: Option<&str>) -> u32 {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return 0;
    };
    if let Ok(secs) = s.parse::<f64>() {
        return (secs.max(0.0) * 1000.0) as u32;
    }
    let parts: Vec<&str> = s.split(':').collect();
    match parts.as_slice() {
        [m, sec] => {
            let mins = m.parse::<u32>().unwrap_or(0);
            let secs = sec.parse::<f64>().unwrap_or(0.0);
            mins * 60_000 + (secs * 1000.0) as u32
        }
        [h, m, sec] => {
            let hrs = h.parse::<u32>().unwrap_or(0);
            let mins = m.parse::<u32>().unwrap_or(0);
            let secs = sec.parse::<f64>().unwrap_or(0.0);
            (hrs * 3600 + mins * 60) * 1000 + (secs * 1000.0) as u32
        }
        _ => 0,
    }
}

/// Internet Archive — fully open, no key required.
/// Extracts MP3 stream URL, real track duration (`length`), and Archive thumbnail service URL.
async fn search_archive(query: &str) -> Result<Vec<Track>, String> {
    #[derive(Deserialize)]
    struct Doc {
        identifier: String,
        // Archive metadata is inconsistent: title/creator can be a string or an array.
        #[serde(default)]
        title: Option<serde_json::Value>,
        #[serde(default)]
        creator: Option<serde_json::Value>,
    }
    #[derive(Deserialize)]
    struct Resp {
        response: RespInner,
    }
    #[derive(Deserialize)]
    struct RespInner {
        #[serde(default)]
        docs: Vec<Doc>,
    }

    let encoded = urlencode(query);
    let search_url = format!(
        "https://archive.org/advancedsearch.php?q={encoded}%20AND%20mediatype:audio\
         &fl[]=identifier&fl[]=title&fl[]=creator&rows={MAX_TRACKS_PER_SOURCE}\
         &sort[]=downloads+desc&output=json"
    );
    let resp: Resp = get_json(&search_url).await?;
    let docs: Vec<Doc> = resp
        .response
        .docs
        .into_iter()
        .take(MAX_ARCHIVE_METADATA)
        .collect();

    let metadatas = join_all(docs.into_iter().map(|d| async move {
        let url = format!("https://archive.org/metadata/{}", urlencode(&d.identifier));
        (d, get_json::<serde_json::Value>(&url).await)
    }))
    .await;

    let mut tracks = Vec::new();
    for (doc, meta) in metadatas {
        let Ok(meta) = meta else { continue };
        let mut chosen: Option<(String, u32)> = None;
        if let Some(files) = meta.get("files").and_then(|f| f.as_array()) {
            let mut mp3s: Vec<&serde_json::Value> = files
                .iter()
                .filter(|f| {
                    f.get("name")
                        .and_then(|n| n.as_str())
                        .map(|n| n.to_ascii_lowercase().ends_with(".mp3"))
                        .unwrap_or(false)
                })
                .collect();
            mp3s.sort_by_key(|f| {
                if f.get("source").and_then(|s| s.as_str()) == Some("original") {
                    0
                } else {
                    1
                }
            });
            if let Some(first) = mp3s.into_iter().next() {
                if let Some(name) = first.get("name").and_then(|n| n.as_str()) {
                    let dur =
                        parse_archive_duration_ms(first.get("length").and_then(|l| l.as_str()));
                    chosen = Some((name.to_string(), dur));
                }
            }
        }
        let Some((name, duration_ms)) = chosen else {
            continue;
        };
        if duration_ms == 0 {
            continue;
        }
        let title = doc
            .title
            .as_ref()
            .and_then(json_first_string)
            .unwrap_or_else(|| doc.identifier.clone());
        let artist = doc
            .creator
            .as_ref()
            .and_then(json_first_string)
            .unwrap_or_else(|| String::from("Internet Archive"));
        tracks.push(Track {
            id: format!("archive:{}", doc.identifier),
            title,
            artist,
            album: Some(String::from("Internet Archive")),
            duration_ms,
            cover_url: Some(format!(
                "https://archive.org/services/img/{}",
                doc.identifier
            )),
            stream_url: Some(format!(
                "https://archive.org/download/{}/{}",
                doc.identifier, name
            )),
            source: String::from("archive"),
            video_id: None,
            official: false,
            kind: String::from("song"),
            views: None,
        });
    }
    Ok(tracks)
}

fn default_streamable() -> bool {
    true
}

/// Audius — fully open discovery API, no key required.
async fn search_audius(query: &str) -> Result<Vec<Track>, String> {
    const BASE: &str = "https://discoveryprovider.audius.co";
    #[derive(Deserialize)]
    struct User {
        name: String,
    }
    #[derive(Deserialize)]
    struct Artwork {
        #[serde(rename = "480x480")]
        medium: Option<String>,
        url: Option<String>,
    }
    #[derive(Deserialize)]
    struct Item {
        id: String,
        title: String,
        user: User,
        artwork: Option<Artwork>,
        duration: f64,
        #[serde(default = "default_streamable")]
        streamable: bool,
    }
    #[derive(Deserialize)]
    struct Resp {
        #[serde(default)]
        data: Vec<Item>,
    }

    let url = format!(
        "{BASE}/v1/tracks/search?query={}&limit={MAX_TRACKS_PER_SOURCE}",
        urlencode(query)
    );
    let resp: Resp = get_json(&url).await?;
    let mut tracks = Vec::new();
    for item in resp.data {
        if !item.streamable {
            continue;
        }
        let cover_url = item
            .artwork
            .and_then(|a| a.medium.or(a.url))
            .filter(|u| !u.is_empty());
        tracks.push(Track {
            id: format!("audius:{}", item.id),
            title: item.title,
            artist: item.user.name,
            album: None,
            duration_ms: (item.duration.max(0.0) * 1000.0) as u32,
            cover_url,
            stream_url: Some(format!(
                "{BASE}/v1/tracks/{}/stream?app_name=Dholak",
                item.id
            )),
            source: String::from("audius"),
            video_id: None,
            official: false,
            kind: String::from("song"),
            views: None,
        });
    }
    Ok(tracks)
}

/// Jamendo — requires a free client ID from dev.jamendo.com.
async fn search_jamendo(query: &str, keys: &ApiKeys) -> Result<Vec<Track>, String> {
    let Some(client_id) = keys.jamendo_client_id.as_deref().filter(|k| !k.is_empty()) else {
        return Err(String::from(
            "Jamendo needs a client ID — add it in Settings.",
        ));
    };
    #[derive(Deserialize)]
    struct Item {
        id: String,
        name: String,
        artist_name: String,
        album_name: String,
        duration: f64,
        audio: String,
        image: Option<String>,
    }
    #[derive(Deserialize)]
    struct Resp {
        #[serde(default)]
        results: Vec<Item>,
    }

    let url = format!(
        "https://api.jamendo.com/v3.0/tracks/?client_id={client_id}&format=json\
         &limit={MAX_TRACKS_PER_SOURCE}&search={}&include=musicinfo&imagesize=500",
        urlencode(query)
    );
    let resp: Resp = get_json(&url).await?;
    let mut tracks = Vec::new();
    for item in resp.results {
        tracks.push(Track {
            id: format!("jamendo:{}", item.id),
            title: item.name,
            artist: item.artist_name,
            album: Some(item.album_name),
            duration_ms: (item.duration.max(0.0) * 1000.0) as u32,
            cover_url: item.image.filter(|u| !u.is_empty()),
            stream_url: Some(item.audio),
            source: String::from("jamendo"),
            video_id: None,
            official: false,
            kind: String::from("song"),
            views: None,
        });
    }
    Ok(tracks)
}

/// Deezer search — keyless, fast, returns canonical metadata + preview fallback.
pub(crate) async fn search_deezer(query: &str, limit: usize) -> Result<Vec<Track>, String> {
    let url = format!(
        "https://api.deezer.com/search?q={}&limit={}",
        urlencode(query),
        limit.clamp(1, 60)
    );
    deezer_tracks(&url).await
}

// ---------------------------------------------------------------------------
// Discovery adapters (trending / new releases)
// ---------------------------------------------------------------------------

#[allow(dead_code)]
const DISCOVER_LIMIT: usize = 24;

/// Audius charts — `/v1/tracks/trending` or `/v1/tracks/new`.
#[allow(dead_code)]
async fn discover_audius(kind: &str) -> Result<Vec<Track>, String> {
    const BASE: &str = "https://discoveryprovider.audius.co";
    #[derive(Deserialize)]
    struct User {
        name: String,
    }
    #[derive(Deserialize)]
    struct Artwork {
        #[serde(rename = "480x480")]
        medium: Option<String>,
        url: Option<String>,
    }
    #[derive(Deserialize)]
    struct Item {
        id: String,
        title: String,
        user: User,
        artwork: Option<Artwork>,
        duration: f64,
        #[serde(default = "default_streamable")]
        streamable: bool,
    }
    #[derive(Deserialize)]
    struct Resp {
        #[serde(default)]
        data: Vec<Item>,
    }

    let endpoint = if kind == "new" { "new" } else { "trending" };
    let url = format!("{BASE}/v1/tracks/{endpoint}?app_name=Dholak&limit={DISCOVER_LIMIT}");
    let resp: Resp = get_json(&url).await?;
    let mut tracks = Vec::new();
    for item in resp.data {
        if !item.streamable {
            continue;
        }
        tracks.push(Track {
            id: format!("audius:{}", item.id),
            title: item.title,
            artist: item.user.name,
            album: None,
            duration_ms: (item.duration.max(0.0) * 1000.0) as u32,
            cover_url: item
                .artwork
                .and_then(|a| a.medium.or(a.url))
                .filter(|u| !u.is_empty()),
            stream_url: Some(format!(
                "{BASE}/v1/tracks/{}/stream?app_name=Dholak",
                item.id
            )),
            source: String::from("audius"),
            video_id: None,
            official: false,
            kind: String::from("song"),
            views: None,
        });
    }
    Ok(tracks)
}

/// Jamendo charts — popularity_week (trending) or firstadded (new). Needs key.
#[allow(dead_code)]
async fn discover_jamendo(order: &str, keys: &ApiKeys) -> Result<Vec<Track>, String> {
    let Some(client_id) = keys.jamendo_client_id.as_deref().filter(|k| !k.is_empty()) else {
        return Err(String::from(
            "Jamendo needs a client ID — add it in Settings.",
        ));
    };
    #[derive(Deserialize)]
    struct Item {
        id: String,
        name: String,
        artist_name: String,
        album_name: String,
        duration: f64,
        audio: String,
        image: Option<String>,
    }
    #[derive(Deserialize)]
    struct Resp {
        #[serde(default)]
        results: Vec<Item>,
    }

    let url = format!(
        "https://api.jamendo.com/v3.0/tracks/?client_id={client_id}&format=json\
         &limit={DISCOVER_LIMIT}&order={order}&imagesize=500"
    );
    let resp: Resp = get_json(&url).await?;
    let mut tracks = Vec::new();
    for item in resp.results {
        tracks.push(Track {
            id: format!("jamendo:{}", item.id),
            title: item.name,
            artist: item.artist_name,
            album: Some(item.album_name),
            duration_ms: (item.duration.max(0.0) * 1000.0) as u32,
            cover_url: item.image.filter(|u| !u.is_empty()),
            stream_url: Some(item.audio),
            source: String::from("jamendo"),
            video_id: None,
            official: false,
            kind: String::from("song"),
            views: None,
        });
    }
    Ok(tracks)
}

/// A browseable category (genre/mood) with cover art — from Deezer's public
/// genre index, enriched with real-time Apple/iTunes & Deezer genre charts.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub id: u32,
    pub name: String,
    pub cover_url: Option<String>,
}

/// Parse Deezer's `{"data": [...]}` track list into our Track shape.
/// Full-length audio is resolved on play via `resolve_catalog_stream`, with
/// `stream_url` holding the 30s preview as an instant fallback.
pub(crate) async fn deezer_tracks(url: &str) -> Result<Vec<Track>, String> {
    #[derive(Deserialize)]
    struct TrackItem {
        id: u64,
        title: String,
        duration: u32,
        #[serde(default)]
        preview: Option<String>,
        artist: Artist,
        album: Album,
    }
    #[derive(Deserialize)]
    struct Artist {
        name: String,
    }
    #[derive(Deserialize)]
    struct Album {
        #[serde(default)]
        title: Option<String>,
        #[serde(default)]
        cover_xl: Option<String>,
        #[serde(default)]
        cover_big: Option<String>,
        #[serde(default)]
        cover_medium: Option<String>,
    }
    #[derive(Deserialize)]
    struct Resp {
        #[serde(default)]
        data: Vec<TrackItem>,
    }

    let value: serde_json::Value = get_json(url).await?;
    if value.get("error").is_some() {
        return Err(String::from("Deezer returned an error"));
    }
    let data = value
        .get("tracks")
        .map(|t| t.clone())
        .unwrap_or_else(|| value.clone());
    let resp: Resp = serde_json::from_value(data).map_err(|e| e.to_string())?;

    let mut tracks = Vec::new();
    for item in resp.data {
        let preview = item.preview.filter(|p| !p.is_empty());
        let cover_url = item
            .album
            .cover_xl
            .or(item.album.cover_big)
            .or(item.album.cover_medium)
            .filter(|c| !c.is_empty());
        tracks.push(Track {
            id: format!("deezer:{}", item.id),
            title: item.title,
            artist: item.artist.name,
            album: item.album.title,
            duration_ms: item.duration.saturating_mul(1000),
            cover_url,
            stream_url: preview,
            source: String::from("deezer"),
            video_id: None,
            official: true,
            kind: String::from("song"),
            views: None,
        });
    }
    Ok(tracks)
}

/// Seed info for related recommendations (mirrors frontend Track shape).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackInput {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub source: String,
    #[serde(default)]
    pub duration_ms: Option<u32>,
}

pub(crate) async fn fetch_related_artists_pub(artist_name: &str) -> Vec<String> {
    fetch_related_artists(artist_name).await
}

/// Discover similar artists via Deezer's artist graph (`/artist/{id}/related`).
async fn fetch_related_artists(artist_name: &str) -> Vec<String> {
    #[derive(Deserialize)]
    struct ArtistItem {
        id: u64,
        name: String,
    }
    #[derive(Deserialize)]
    struct Resp {
        #[serde(default)]
        data: Vec<ArtistItem>,
    }

    let clean = artist_name
        .split(&[',', '&', '/'][..])
        .next()
        .unwrap_or(artist_name)
        .trim();
    if clean.is_empty()
        || clean.eq_ignore_ascii_case("YouTube")
        || clean.eq_ignore_ascii_case("Internet Archive")
        || clean.eq_ignore_ascii_case("Unknown Artist")
    {
        return Vec::new();
    }

    let search_url = format!(
        "https://api.deezer.com/search/artist?q={}&limit=1",
        urlencode(clean)
    );
    let Ok(found) = get_json::<Resp>(&search_url).await else {
        return Vec::new();
    };
    let Some(first) = found.data.into_iter().next() else {
        return Vec::new();
    };
    let rel_url = format!("https://api.deezer.com/artist/{}/related?limit=6", first.id);
    let Ok(rel) = get_json::<Resp>(&rel_url).await else {
        return Vec::new();
    };
    rel.data.into_iter().map(|a| a.name).take(5).collect()
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

fn source_deadline(source: &str) -> Duration {
    match source {
        "youtube" => Duration::from_millis(6500),
        "deezer" => Duration::from_millis(2500),
        "audius" => Duration::from_millis(3000),
        "jamendo" => Duration::from_millis(3500),
        "archive" => Duration::from_millis(3500),
        "itunes" => Duration::from_millis(3000),
        _ => Duration::from_millis(4000),
    }
}

async fn search_one(
    query: &str,
    source: &str,
    keys: &ApiKeys,
    limit: usize,
    region: &str,
) -> Result<(Vec<Track>, Option<String>), String> {
    let limit = limit.clamp(1, 60);
    match source {
        "youtube" => {
            youtube::search_best(query, keys.piped_instance.as_deref(), limit, region).await
        }
        "deezer" => Ok((search_deezer(query, limit).await?, None)),
        "audius" => Ok((search_audius(query).await?, None)),
        "jamendo" => Ok((search_jamendo(query, keys).await?, None)),
        "archive" => Ok((search_archive(query).await?, None)),
        "itunes" => Ok((itunes::search_itunes(query, region, limit).await?, None)),
        _ => Err(format!("Unknown source: {source}")),
    }
}

async fn search_with_deadline(
    query: &str,
    source: &str,
    keys: &ApiKeys,
    limit: usize,
    region: &str,
) -> Result<(Vec<Track>, Option<String>), String> {
    let deadline = source_deadline(source);
    tokio::time::timeout(deadline, search_one(query, source, keys, limit, region))
        .await
        .map_err(|_| format!("{source} timed out after {}ms", deadline.as_millis()))?
}

/// Live probe for the production fallback path. Only the songs provider is
/// stubbed empty; music, videos, Piped and Deezer are the same providers used
/// by `search_source`.
pub async fn live_chain_probe(
    query: &str,
    piped_instance: Option<&str>,
    limit: usize,
    region: &str,
    step_deadline: Duration,
) -> SearchChainReport {
    let provider = LiveYoutubeFallback {
        piped_instance,
        limit,
        region,
    };
    search_chain::run(&provider, query, step_deadline).await
}

/// Real providers for the fallback chain. `songs` is intentionally empty here:
/// the normal YouTube search already ran it before this fallback is invoked.
struct LiveYoutubeFallback<'a> {
    piped_instance: Option<&'a str>,
    limit: usize,
    region: &'a str,
}

impl SearchChainProvider for LiveYoutubeFallback<'_> {
    fn songs<'a>(&'a self, _query: &'a str) -> BoxFuture<'a, Result<Vec<Track>, String>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    fn unfiltered_music<'a>(&'a self, query: &'a str) -> BoxFuture<'a, Result<Vec<Track>, String>> {
        Box::pin(youtube::search_music_unfiltered(
            query,
            self.region,
            self.limit.max(10),
        ))
    }

    fn videos<'a>(&'a self, query: &'a str) -> BoxFuture<'a, Result<Vec<Track>, String>> {
        Box::pin(youtube::search_videos(
            query,
            self.region,
            self.limit.min(20).max(6),
        ))
    }

    fn piped<'a>(&'a self, query: &'a str) -> BoxFuture<'a, Result<Vec<Track>, String>> {
        Box::pin(youtube::search_piped_fallback(
            query,
            self.piped_instance,
            self.limit,
        ))
    }

    fn deezer<'a>(&'a self, query: &'a str) -> BoxFuture<'a, Result<Vec<Track>, String>> {
        Box::pin(search_deezer(query, self.limit))
    }
}

/// Search one source. This is the progressive-search primitive the UI calls
/// once per source so slow catalogs never block YouTube results. If YouTube's
/// normal songs+videos path is empty, the shared bounded never-empty chain runs
/// unfiltered music -> videos -> Piped -> Deezer and returns every attempted
/// step in `statuses`.
#[tauri::command]
pub(super) async fn search_source(
    query: String,
    source: String,
    keys: Option<ApiKeys>,
    limit: Option<u32>,
    region: Option<String>,
) -> Result<SearchSourceResult, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(SearchSourceResult {
            tracks: Vec::new(),
            fallback_query: None,
            statuses: Vec::new(),
            partial: false,
        });
    }
    let keys = keys.unwrap_or_default();
    let region = region
        .filter(|r| !r.trim().is_empty())
        .unwrap_or_else(|| String::from("IE"));
    let limit = limit.unwrap_or(30).clamp(1, 60) as usize;
    let cache_key = search_cache_key(&source, q, limit, &region, &keys);

    if let Some(entry) = {
        let mut cache = search_cache().lock().unwrap();
        prune_search_cache(&mut cache);
        cache.get(&cache_key).cloned()
    } {
        if entry.at.elapsed() < SEARCH_CACHE_TTL {
            return Ok(SearchSourceResult {
                tracks: entry.tracks,
                fallback_query: entry.fallback_query,
                statuses: entry.statuses,
                partial: entry.partial,
            });
        }
    }

    let started = Instant::now();
    let normal = search_with_deadline(q, &source, &keys, limit, &region).await;
    let mut normal_error: Option<String> = None;
    let mut tracks = Vec::new();
    let mut fallback_query = None;
    let mut statuses;
    match normal {
        Ok((found, fallback)) => {
            tracks = found;
            fallback_query = fallback;
            let count = tracks.len();
            statuses = vec![SearchStepStatus {
                step: source.clone(),
                status: if count == 0 { "empty" } else { "ok" }.to_string(),
                count,
                elapsed_ms: started.elapsed().as_millis() as u64,
                error: None,
            }];
        }
        Err(error) => {
            if source != "youtube" {
                return Err(error);
            }
            normal_error = Some(error.clone());
            statuses = vec![SearchStepStatus {
                step: source.clone(),
                status: "error".to_string(),
                count: 0,
                elapsed_ms: started.elapsed().as_millis() as u64,
                error: Some(error),
            }];
        }
    }
    let mut partial = false;

    // YouTube's normal path (songs + videos) was empty. Run the shared,
    // independently bounded fallback chain rather than returning a dead end.
    if source == "youtube" && tracks.is_empty() {
        let provider = LiveYoutubeFallback {
            piped_instance: keys.piped_instance.as_deref(),
            limit,
            region: &region,
        };
        let report = search_chain::run(&provider, q, Duration::from_millis(1200)).await;
        statuses = report.statuses;
        if !report.tracks.is_empty() {
            tracks = report.tracks;
            fallback_query = report.fallback_query;
            partial = report.partial;
        } else if let Some(error) = normal_error.take() {
            return Err(error);
        }
    }

    if !tracks.is_empty() {
        let mut cache = search_cache().lock().unwrap();
        prune_search_cache(&mut cache);
        if cache.len() >= 200 {
            cache.clear();
        }
        cache.insert(
            cache_key,
            SearchCacheEntry {
                tracks: tracks.clone(),
                fallback_query: fallback_query.clone(),
                statuses: statuses.clone(),
                partial,
                at: Instant::now(),
            },
        );
    }
    Ok(SearchSourceResult {
        tracks,
        fallback_query,
        statuses,
        partial,
    })
}

/// Compatibility wrapper: search all sources, YouTube first, preserving order.
#[tauri::command]
pub(super) async fn search_music(
    query: String,
    sources: Vec<String>,
    keys: Option<ApiKeys>,
) -> Result<Vec<Track>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let keys = keys.unwrap_or_default();
    let mut ordered: Vec<String> = Vec::new();
    for source in sources {
        if !ordered.contains(&source) {
            ordered.push(source);
        }
    }
    if ordered.iter().any(|s| s == "youtube") {
        ordered.retain(|s| s != "youtube");
        ordered.insert(0, String::from("youtube"));
    }
    if ordered.is_empty() {
        return Err(String::from("No sources selected."));
    }
    let total = ordered.len();
    let results = join_all(ordered.iter().map(|source| {
        let source = source.clone();
        let keys = keys.clone();
        let q = q.to_string();
        async move {
            let result =
                search_with_deadline(&q, &source, &keys, MAX_TRACKS_PER_SOURCE, "IE").await;
            (source, result)
        }
    }))
    .await;

    let mut groups = Vec::new();
    let mut failures = 0usize;
    let mut last_error = String::new();
    for (source, result) in results {
        match result {
            Ok((tracks, _)) => groups.push((source, tracks)),
            Err(e) => {
                failures += 1;
                last_error = e;
            }
        }
    }
    if failures == total {
        return Err(if last_error.is_empty() {
            String::from("All sources failed — check your network.")
        } else {
            last_error
        });
    }
    Ok(merge_groups(groups))
}

/// Keyless YouTube typeahead suggestions.
#[tauri::command]
pub(super) async fn youtube_suggest(
    query: String,
    region: Option<String>,
) -> Result<Vec<String>, String> {
    let region = region
        .filter(|r| !r.trim().is_empty())
        .unwrap_or_else(|| String::from("IE"));
    Ok(youtube::search_suggest(&query, &region).await)
}

/// Authentic YouTube Music radio for a seed video.
#[tauri::command]
pub(super) async fn youtube_radio(
    video_id: String,
    region: Option<String>,
) -> Result<Vec<Track>, String> {
    let region = region
        .filter(|r| !r.trim().is_empty())
        .unwrap_or_else(|| String::from("IE"));
    youtube::radio_for_video(&video_id, &region, 50).await
}

/// Fetch curated discovery rows — "trending" or "new" — pulling live Apple Music
/// editorial playlists, Top 100 charts, and iTunes releases.
#[tauri::command]
pub(super) async fn discover_music(
    sources: Vec<String>,
    _keys: Option<ApiKeys>,
    kind: String,
) -> Result<Vec<Track>, String> {
    let mut tasks: Vec<
        std::pin::Pin<Box<dyn std::future::Future<Output = Result<Vec<Track>, String>> + Send>>,
    > = Vec::new();

    if kind == "trending" {
        // Today's Hits (global flagship) + Ireland Top 100 + Global Top 100
        tasks.push(Box::pin(charts::fetch_apple_playlist(
            "pl.f4d106fed2bd41149aaacabb233eb5eb",
        )));
        tasks.push(Box::pin(charts::fetch_apple_playlist(
            "pl.3b47111ed6b7461eae67fadf895d56db",
        )));
        tasks.push(Box::pin(charts::fetch_apple_playlist(
            "pl.d25f5d1181894928af76c85c967f8f31",
        )));
    } else {
        // Apple Music's live New Music Daily
        tasks.push(Box::pin(charts::fetch_apple_playlist(
            "pl.2b0e6e332fdf4b7a91164da3162127b5",
        )));
    }

    let results = join_all(tasks).await;
    let mut tracks = Vec::new();
    for r in results {
        if let Ok(mut t) = r {
            tracks.append(&mut t);
        }
    }

    // Only fall back to Deezer/YouTube/iTunes if Apple Music playlists failed.
    if tracks.is_empty() {
        let mut fallback_tasks: Vec<
            std::pin::Pin<Box<dyn std::future::Future<Output = Result<Vec<Track>, String>> + Send>>,
        > = Vec::new();
        if kind != "trending" {
            fallback_tasks.push(Box::pin(charts::fetch_itunes_rss("ie", None, 50)));
        }
        for src in sources {
            match (src.as_str(), kind.as_str()) {
                ("youtube", "trending") => fallback_tasks.push(Box::pin(youtube::trending_piped())),
                ("deezer", "trending") => fallback_tasks.push(Box::pin(deezer_tracks(
                    "https://api.deezer.com/chart/0/tracks?limit=25",
                ))),
                _ => {}
            }
        }
        if !fallback_tasks.is_empty() {
            for r in join_all(fallback_tasks).await {
                if let Ok(mut t) = r {
                    tracks.append(&mut t);
                }
            }
        }
    }

    if tracks.is_empty() {
        return Err(String::from("Discovery failed — check your network."));
    }
    Ok(rank_and_dedupe_tracks(tracks, ""))
}

/// Autoplay / radio engine:
/// 1. Prefer YouTube Music's own `RDAMVM` radio for the seed video (50 tracks).
/// 2. If the seed is a catalog row, match it to an official YouTube song first.
/// 3. Fall back to the Deezer artist graph + YouTube Music artist searches.
#[tauri::command]
pub(super) async fn related_music(
    track: TrackInput,
    _sources: Vec<String>,
    keys: Option<ApiKeys>,
    region: Option<String>,
) -> Result<Vec<Track>, String> {
    let _keys = keys.unwrap_or_default();
    let region = region
        .filter(|r| !r.trim().is_empty())
        .unwrap_or_else(|| String::from("IE"));

    let mut video_id = track.id.strip_prefix("youtube:").map(|s| s.to_string());
    if video_id.is_none() {
        if let Some(matched) = youtube::best_match_video(
            &track.artist,
            &track.title,
            track.duration_ms.unwrap_or(0),
            &region,
        )
        .await
        {
            video_id = matched.video_id;
        }
    }

    if let Some(vid) = video_id.as_deref() {
        if let Ok(radio) = youtube::radio_for_video(vid, &region, 50).await {
            let mut out: Vec<Track> = radio
                .into_iter()
                .filter(|t| {
                    t.id != track.id
                        && !(norm_key(&t.artist) == norm_key(&track.artist)
                            && norm_key(&t.title) == norm_key(&track.title))
                })
                .collect();
            if out.len() >= 5 {
                out.truncate(40);
                return Ok(out);
            }
        }
    }

    let seed_artist = track
        .artist
        .split(&[',', '&'][..])
        .next()
        .unwrap_or(&track.artist)
        .trim()
        .to_string();

    let related_artists = fetch_related_artists(&seed_artist).await;

    let mut queries = Vec::new();
    if !seed_artist.is_empty() && !seed_artist.eq_ignore_ascii_case("YouTube") {
        queries.push(seed_artist.clone());
    }
    for ra in related_artists.into_iter().take(4) {
        queries.push(ra);
    }
    if queries.is_empty() {
        let fallback_q = strip_noise_suffixes(&track.title);
        if !fallback_q.is_empty() {
            queries.push(fallback_q);
        }
    }

    let groups = join_all(queries.iter().map(|q| {
        let q = q.clone();
        let region = region.clone();
        async move {
            if let Ok(yt) = youtube::search_songs(&q, &region, 6).await {
                if !yt.is_empty() {
                    return yt.into_iter().take(6).collect::<Vec<_>>();
                }
            }
            search_deezer(&q, 5)
                .await
                .unwrap_or_default()
                .into_iter()
                .take(5)
                .collect::<Vec<_>>()
        }
    }))
    .await;

    let seed_norm = format!("{}::{}", norm_key(&track.artist), norm_key(&track.title));
    let mut seen_ids = HashSet::new();
    seen_ids.insert(track.id.clone());
    let mut seen_keys = HashSet::new();
    seen_keys.insert(seed_norm);

    // Interleave across artist groups so the station doesn't clump by a single artist
    let mut out = Vec::new();
    let max_len = groups.iter().map(|g| g.len()).max().unwrap_or(0);
    for idx in 0..max_len {
        for g in &groups {
            if let Some(t) = g.get(idx) {
                let key = format!("{}::{}", norm_key(&t.artist), norm_key(&t.title));
                if seen_ids.insert(t.id.clone()) && seen_keys.insert(key) {
                    out.push(t.clone());
                    if out.len() >= 20 {
                        return Ok(out);
                    }
                }
            }
        }
    }

    Ok(out)
}
