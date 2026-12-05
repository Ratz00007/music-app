use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::logic::{
    clean_catalog_title, clean_youtube_metadata, contains_key_value, extract_primary_artist,
    parse_count, parse_mm_ss, parse_music_item, parse_radio_item, text_of, thumb_of,
};
use crate::{Track, charts, client, get_json, norm_key, stream_proxy, urlencode};

const PIPED_INSTANCES: [&str; 3] = [
    "https://pipedapi.kavin.rocks",
    "https://api.piped.private.coffee",
    "https://pipedapi.tokhmi.xyz",
];

const WEB_REMIX_VERSION: &str = "1.20240724.01.00";
const WEB_VERSION: &str = "2.20240726.00.00";
/// YouTube Music "Songs" filter chip.
const SONGS_PARAMS: &str = "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D";

/// Fast mobile player clients. These usually return a direct googlevideo URL in
/// well under a second, avoiding a yt-dlp process for every play.
const ANDROID_CLIENT_VERSION: &str = "20.10.38";
const ANDROID_USER_AGENT: &str =
    "com.google.android.youtube/20.10.38 (Linux; U; Android 14; en_US) gzip";
const IOS_CLIENT_VERSION: &str = "20.10.6";
const IOS_USER_AGENT: &str =
    "com.google.ios.youtube/20.10.6 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)";

const STREAM_TTL: Duration = Duration::from_secs(2700); // 45 min
const RADIO_TTL: Duration = Duration::from_secs(1800); // 30 min
const SUGGEST_TTL: Duration = Duration::from_secs(600); // 10 min
const MATCH_TTL: Duration = Duration::from_secs(86_400); // 24 h

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedStream {
    pub url: String,
    pub mime_type: String,
    /// Upstream audio bitrate in bits per second, when the resolver knows it.
    /// Surfaced to the UI so quality labels always describe reality.
    pub bitrate: Option<i64>,
    pub via: String,
}

static STREAM_CACHE: OnceLock<Mutex<HashMap<String, (String, Option<i64>, Instant)>>> =
    OnceLock::new();
static RADIO_CACHE: OnceLock<Mutex<HashMap<String, (Vec<Track>, Instant)>>> = OnceLock::new();
static SUGGEST_CACHE: OnceLock<Mutex<HashMap<String, (Vec<String>, Instant)>>> = OnceLock::new();
static MATCH_CACHE: OnceLock<Mutex<HashMap<String, (String, Instant)>>> = OnceLock::new();
static RESOLVE_SEM: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
static INNERTUBE_PREVIEW_UNTIL: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();

fn stream_cache() -> &'static Mutex<HashMap<String, (String, Option<i64>, Instant)>> {
    STREAM_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn radio_cache() -> &'static Mutex<HashMap<String, (Vec<Track>, Instant)>> {
    RADIO_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn suggest_cache() -> &'static Mutex<HashMap<String, (Vec<String>, Instant)>> {
    SUGGEST_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn match_cache() -> &'static Mutex<HashMap<String, (String, Instant)>> {
    MATCH_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn resolve_sem() -> &'static tokio::sync::Semaphore {
    RESOLVE_SEM.get_or_init(|| tokio::sync::Semaphore::new(2))
}

fn innertube_preview_until() -> &'static Mutex<Option<Instant>> {
    INNERTUBE_PREVIEW_UNTIL.get_or_init(|| Mutex::new(None))
}

fn innertube_preview_active() -> bool {
    innertube_preview_until()
        .lock()
        .unwrap()
        .is_some_and(|until| until > Instant::now())
}

fn mark_innertube_preview() {
    *innertube_preview_until().lock().unwrap() =
        Some(Instant::now() + Duration::from_secs(30 * 60));
}

// ---------------------------------------------------------------------------
// Innertube primitives
// ---------------------------------------------------------------------------

fn innertube_context(client_name: &str, client_version: &str, region: &str) -> serde_json::Value {
    serde_json::json!({
        "client": {
            "clientName": client_name,
            "clientVersion": client_version,
            "hl": "en",
            "gl": if region.trim().is_empty() { "IE" } else { region }
        }
    })
}

async fn innertube(endpoint: &str, body: serde_json::Value) -> Result<serde_json::Value, String> {
    let url = format!("https://www.youtube.com/youtubei/v1/{endpoint}?prettyPrint=false");
    let mut resp = client()
        .post(url.as_str())
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("YouTube request failed: {e}"))?;

    // 429 / 5xx are transient upstream failures: back off briefly and retry
    // once before surfacing the error. Other non-2xx statuses are final, as are
    // transport and JSON failures.
    let status = resp.status();
    if status.as_u16() == 429 || status.as_u16() >= 500 {
        tokio::time::sleep(transient_retry_delay()).await;
        resp = client()
            .post(url.as_str())
            .header("Content-Type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("YouTube request failed: {e}"))?;
    }

    if !resp.status().is_success() {
        return Err(format!("YouTube HTTP {}", resp.status()));
    }
    resp.json::<serde_json::Value>()
        .await
        .map_err(|e| format!("YouTube invalid JSON: {e}"))
}

/// Jittered 150–300 ms backoff for the single transient Innertube retry.
fn transient_retry_delay() -> Duration {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    Duration::from_millis(150 + (nanos % 151) as u64)
}

/// Recursively collect InnerTube continuation tokens from a response value.
/// Handles both the modern `continuationCommand.token` shape and the legacy
/// `nextContinuationData` / `reloadContinuationData` shapes.
mod search;
pub(super) mod streams;
pub(super) mod tools;

pub use search::{
    best_match_video, choose_direct_audio, radio_for_video, search_best, search_music_unfiltered,
    search_songs, search_suggest, search_videos, trending_piped,
};
pub(crate) use search::{effective_target_duration, search_piped_fallback};

#[cfg(test)]
use search::{candidate_score, parse_video_item, strip_bracketed};
#[cfg(test)]
use streams::resolve_innertube_stream;
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_durations() {
        assert_eq!(parse_mm_ss("3:51"), Some(231_000));
        assert_eq!(parse_mm_ss("1:02:03"), Some(3_723_000));
        assert_eq!(parse_mm_ss("LIVE"), None);
    }

    #[test]
    fn strips_bracketed_fallback_text() {
        assert_eq!(strip_bracketed("Song (feat. X) [Official]"), "Song");
    }

    #[test]
    fn picks_compatible_highest_quality_audio() {
        let root = serde_json::json!({
            "streamingData": {
                "adaptiveFormats": [
                    { "mimeType": "audio/webm; codecs=\"opus\"", "bitrate": 160000, "url": "https://example.com/opus" },
                    { "mimeType": "audio/mp4; codecs=\"mp4a.40.2\"", "bitrate": 129000, "url": "https://example.com/aac" },
                    { "mimeType": "audio/mp4; codecs=\"mp4a.40.2\"", "bitrate": 64000, "url": "https://example.com/aac-low" },
                    { "mimeType": "video/mp4", "bitrate": 900000, "url": "https://example.com/video" }
                ]
            }
        });
        assert_eq!(
            choose_direct_audio(&root, None),
            Some((
                String::from("https://example.com/opus"),
                String::from("audio/webm; codecs=\"opus\""),
                Some(160000)
            ))
        );
    }

    #[test]
    fn choose_direct_audio_selects_opus_over_low_bitrate_aac() {
        let root = serde_json::json!({
            "streamingData": {
                "adaptiveFormats": [
                    { "mimeType": "audio/mp4; codecs=\"mp4a.40.5\"", "bitrate": 48000, "url": "https://example.com/aac48" },
                    { "mimeType": "audio/webm; codecs=\"opus\"", "bitrate": 160000, "url": "https://example.com/opus160" }
                ]
            }
        });
        assert_eq!(
            choose_direct_audio(&root, None),
            Some((
                String::from("https://example.com/opus160"),
                String::from("audio/webm; codecs=\"opus\""),
                Some(160000)
            ))
        );
    }

    #[test]
    fn candidate_score_enforces_artist_similarity() {
        let matching = Track {
            id: String::from("youtube:1"),
            title: String::from("Blinding Lights"),
            artist: String::from("The Weeknd"),
            album: None,
            duration_ms: 200_000,
            cover_url: None,
            stream_url: None,
            source: String::from("youtube"),
            video_id: Some(String::from("1")),
            official: true,
            kind: String::from("song"),
            views: None,
        };
        let different_artist = Track {
            id: String::from("youtube:2"),
            title: String::from("Blinding Lights"),
            artist: String::from("Adele"),
            album: None,
            duration_ms: 200_000,
            cover_url: None,
            stream_url: None,
            source: String::from("youtube"),
            video_id: Some(String::from("2")),
            official: true,
            kind: String::from("song"),
            views: None,
        };
        let multi_artist = Track {
            id: String::from("youtube:3"),
            title: String::from("One Dance"),
            artist: String::from("Drake"),
            album: None,
            duration_ms: 180_000,
            cover_url: None,
            stream_url: None,
            source: String::from("youtube"),
            video_id: Some(String::from("3")),
            official: true,
            kind: String::from("song"),
            views: None,
        };

        // Same artist matches with positive high score >= 80
        let score_ok = candidate_score(&matching, "The Weeknd", "Blinding Lights", 200_000);
        assert!(score_ok.is_some());
        assert!(score_ok.unwrap() >= 80);

        // Different artist is strictly rejected (None)
        let score_diff =
            candidate_score(&different_artist, "The Weeknd", "Blinding Lights", 200_000);
        assert_eq!(score_diff, None);

        // Multi-artist matching primary artist
        let score_multi =
            candidate_score(&multi_artist, "Drake feat. Wizkid", "One Dance", 180_000);
        assert!(score_multi.is_some());
        assert!(score_multi.unwrap() >= 80);
    }

    #[test]
    fn parses_a_video_result() {
        let value = serde_json::json!({
            "videoId": "34Na4j8AVgA",
            "title": { "runs": [{ "text": "The Weeknd - Starboy (Official Video)" }] },
            "ownerText": { "runs": [{ "text": "The Weeknd" }] },
            "lengthText": { "simpleText": "3:51" },
            "viewCountText": { "simpleText": "2.1B views" },
            "thumbnail": { "thumbnails": [{ "url": "https://example.com/thumb.jpg" }] },
            "ownerBadges": [{ "metadataBadgeRenderer": { "style": "BADGE_STYLE_TYPE_VERIFIED" } }]
        });
        let track = parse_video_item(&value).expect("video parse");
        assert_eq!(track.video_id.as_deref(), Some("34Na4j8AVgA"));
        assert_eq!(track.kind, "video");
        assert_eq!(track.duration_ms, 231_000);
        assert_eq!(track.views, Some(2_100_000_000));
        assert!(track.official);
    }

    #[tokio::test]
    #[ignore = "live network smoke test"]
    async fn live_search_and_radio() {
        let queries = [
            "daft punk one more time",
            "the weeknd starboy",
            "jay-z 99 problems",
            "ac/dc thunderstruck",
            "taylor swift",
            "rosalia despecha",
            "taylor swfit",
            "the less i know the better tame impala",
            "chill mix",
            "zzzz qqqq no such song",
        ];
        for query in queries {
            let start = Instant::now();
            match search_best(query, None, 30, "IE").await {
                Ok((tracks, fallback)) => {
                    println!(
                        "\nQUERY {query:?} -> {} tracks ({} ms) fallback={fallback:?}",
                        tracks.len(),
                        start.elapsed().as_millis()
                    );
                    for t in tracks.iter().take(5) {
                        println!(
                            "  [{}] {} — {} (official={}, dur={})",
                            t.kind, t.artist, t.title, t.official, t.duration_ms
                        );
                    }
                }
                Err(e) => println!("\nQUERY {query:?} -> ERROR {e}"),
            }
        }

        let (tracks, _) = search_best("the weeknd starboy", None, 10, "IE")
            .await
            .expect("live search");
        if let Some(seed) = tracks
            .iter()
            .find(|t| t.kind == "song")
            .and_then(|t| t.video_id.clone())
        {
            println!("\nTESTING RESOLVE_INNERTUBE_STREAM FOR SEED {seed}:");
            let t_res = Instant::now();
            let res = resolve_innertube_stream(&seed, None).await;
            println!(
                "resolve_innertube_stream in {} ms: {:?}",
                t_res.elapsed().as_millis(),
                res
            );
            let radio = radio_for_video(&seed, "IE", 50).await.expect("live radio");
            println!(
                "\nRADIO {} tracks; first={:?}",
                radio.len(),
                radio.first().map(|t| (&t.artist, &t.title))
            );
            assert!(radio.len() >= 10, "radio should return a real queue");
        }

        let suggestions = search_suggest("daft", "IE").await;
        println!("SUGGESTIONS {suggestions:?}");
    }
}
