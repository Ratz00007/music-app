use std::{
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{
    Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, State, WebviewWindow,
    WindowEvent,
};
mod charts;
mod downloads;
mod itunes;
mod logic;
mod radio;
mod radio_artwork;
mod search;
mod search_chain;
mod stream_proxy;
mod youtube;

pub(crate) use search::deezer_tracks;
pub use search::{Category, SearchSourceResult, live_chain_probe};
pub use search_chain::{SearchChainReport, SearchStepStatus};

pub use logic::Track;
pub(crate) use logic::{merge_groups, norm_key, rank_and_dedupe_tracks, strip_noise_suffixes};

const HTTP_TIMEOUT: Duration = Duration::from_secs(6);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);

/// Shared HTTP client with a browser-compatible UA + timeout. Reused across adapters.
pub(crate) fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .connect_timeout(CONNECT_TIMEOUT)
            .user_agent(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
                 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            )
            .build()
            .expect("failed to build http client")
    })
}

// ---------------------------------------------------------------------------
// Shared models (the frontend mirrors these 1:1)
// ---------------------------------------------------------------------------

/// API keys and custom instance overrides are optional and per-source.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ApiKeys {
    pub jamendo_client_id: Option<String>,
    pub youtube_api_key: Option<String>,
    pub piped_instance: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsDto {
    pub synced_lyrics: Option<String>,
    pub plain_lyrics: Option<String>,
    pub instrumental: bool,
}

pub(crate) async fn get_json<T: serde::de::DeserializeOwned>(url: &str) -> Result<T, String> {
    let resp = client()
        .get(url)
        .send()
        .await
        .map_err(|e| format!("request failed: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("HTTP {status} for {url}"));
    }
    resp.json::<T>()
        .await
        .map_err(|e| format!("bad JSON response: {e}"))
}

// ---------------------------------------------------------------------------
// Adapters
// ---------------------------------------------------------------------------

/// Curated list of real-time Apple Music City Charts (Dublin, New York City, London, etc.).
#[tauri::command]
fn city_charts() -> Vec<charts::CityChartDto> {
    charts::curated_city_charts()
}

/// Live tracks for a specific Apple Music City Chart (`pl.xxx`).
#[tauri::command]
async fn city_chart_tracks(playlist_id: String) -> Result<Vec<Track>, String> {
    charts::fetch_apple_playlist(&playlist_id).await
}

/// Category index for "Browse" — 18 Curated Apple Music / Spotify-style Genre & Mood Categories.
#[tauri::command]
async fn browse_categories() -> Result<Vec<Category>, String> {
    Ok(charts::curated_categories()
        .into_iter()
        .map(|c| Category {
            id: c.id,
            name: c.name,
            cover_url: c.cover_url,
        })
        .collect())
}

/// Real-time tracks for a category/genre:
/// Backed by official Apple Music Editorial Playlists + YouTube Music Official Genre Songs (`search_songs`).
/// Never falls back to generic national Pop chart.
#[tauri::command]
async fn category_tracks(
    id: u32,
    name: String,
    country: Option<String>,
) -> Result<Vec<Track>, String> {
    let cc = country
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("IE");

    let cat_opt = charts::curated_category_by_id_or_name(id, &name);
    let deezer_genre_id = cat_opt.as_ref().and_then(|cat| cat.deezer_genre_id);
    let mut combined = Vec::new();

    if let Some(cat) = cat_opt {
        // Primary: Official Apple Music editorial playlist (pure, unpolluted order)
        if let Ok(apple_tracks) = charts::fetch_apple_playlist(&cat.playlist_id).await {
            if !apple_tracks.is_empty() {
                return Ok(apple_tracks);
            }
        }

        // Fallbacks only if Apple Music playlist fails
        if let Ok(mut yt) = youtube::search_songs(&cat.yt_query, cc, 25).await {
            combined.append(&mut yt);
        }
        if combined.is_empty() {
            if let Some(gid) = cat.itunes_genre_id {
                if let Ok(mut it) = charts::fetch_itunes_rss(cc, Some(gid), 50).await {
                    combined.append(&mut it);
                }
            }
        }
    } else {
        let yt_q = format!("Top {name} songs");
        if let Ok(mut yt) = youtube::search_songs(&yt_q, cc, 30).await {
            combined.append(&mut yt);
        }
    }

    if combined.is_empty() {
        let fallback_q = format!("Best of {name}");
        if let Ok((mut yt, _)) = youtube::search_best(&fallback_q, None, 25, cc).await {
            combined.append(&mut yt);
        }
    }

    // Genre pages used to silently render nothing when Apple/YouTube/iTunes all
    // failed. Fall back to the Deezer genre chart (keyless) before giving up.
    if combined.is_empty() {
        if let Some(genre_id) = deezer_genre_id {
            let url = format!("https://api.deezer.com/chart/{genre_id}/tracks?limit=25");
            if let Ok(mut dz) = deezer_tracks(&url).await {
                combined.append(&mut dz);
            }
        }
    }

    Ok(rank_and_dedupe_tracks(combined, ""))
}

/// Real-time Global or Country Top 100 / Top 50 chart:
/// 1. Uses Apple Music's official `Daily Top 100` playlist (`Top 100: Ireland`, `Top 100: Global`, `Top 100: USA`, `Top 100: UK`, etc.)
/// 2. Falls back to Apple/iTunes real-time country RSS (`itunes.apple.com/{cc}/rss/topsongs/limit=50/json`)
/// 3. Falls back to Deezer global chart
#[tauri::command]
async fn top_charts(country: Option<String>) -> Result<Vec<Track>, String> {
    let code = country.unwrap_or_default();
    if let Some(pl_id) = charts::country_top100_playlist_id(&code) {
        if let Ok(tracks) = charts::fetch_apple_playlist(pl_id).await {
            if !tracks.is_empty() {
                return Ok(tracks);
            }
        }
    }

    let cc = if code.trim().is_empty() {
        "ie"
    } else {
        code.trim()
    };
    if let Ok(tracks) = charts::fetch_itunes_rss(cc, None, 50).await {
        if !tracks.is_empty() {
            return Ok(tracks);
        }
    }

    deezer_tracks("https://api.deezer.com/chart/0/tracks?limit=50").await
}

/// A Deezer genre radio (curated station) — id + title + art.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioDto {
    pub id: u32,
    pub title: String,
    pub picture_url: Option<String>,
}

/// Radios inside a genre, so category pages have curated shows too.
#[tauri::command]
async fn category_radios(id: u32) -> Result<Vec<RadioDto>, String> {
    let deezer_id = match id {
        1 => Some(132),  // Pop
        2 => Some(116),  // Rap
        3 => Some(113),  // Dance
        4 => Some(165),  // R&B
        5 => Some(152),  // Rock
        6 => Some(85),   // Alternative
        7 => None,       // Afrobeats
        8 => Some(197),  // Latin
        9 => Some(84),   // Country
        10 => None,      // K-Pop
        11 => None,      // Chill
        12 => None,      // Workout
        13 => Some(113), // Party
        14 => None,      // Focus
        15 => None,      // Throwbacks
        16 => None,      // Acoustic
        17 => Some(129), // Jazz
        18 => None,      // Bollywood
        other => Some(other),
    };
    let Some(did) = deezer_id else {
        return Ok(Vec::new());
    };

    #[derive(Deserialize)]
    struct Radio {
        id: u32,
        title: String,
        #[serde(default)]
        picture_medium: Option<String>,
    }
    #[derive(Deserialize)]
    struct Resp {
        #[serde(default)]
        data: Vec<Radio>,
    }
    let url = format!("https://api.deezer.com/genre/{did}/radios");
    let resp: Result<Resp, String> = get_json(&url).await;
    match resp {
        Ok(r) => Ok(r
            .data
            .into_iter()
            .map(|radio| RadioDto {
                id: radio.id,
                title: radio.title,
                picture_url: radio.picture_medium.filter(|p| !p.is_empty()),
            })
            .collect()),
        Err(_) => Ok(Vec::new()),
    }
}

/// Tracks for a radio station.
#[tauri::command]
async fn radio_tracks(id: u32) -> Result<Vec<Track>, String> {
    let url = format!("https://api.deezer.com/radio/{id}/tracks?limit=35");
    deezer_tracks(&url).await
}

/// Live world-radio stations from the community Radio Browser directory.
/// Filters combine: station name, ISO country code, and genre tag.
#[tauri::command]
async fn radio_stations(
    query: Option<String>,
    country: Option<String>,
    tag: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<radio::RadioPage, String> {
    radio::stations(
        query.as_deref().unwrap_or(""),
        country.as_deref().unwrap_or(""),
        tag.as_deref().unwrap_or(""),
        limit.unwrap_or(80),
        offset.unwrap_or(0),
    )
    .await
}

/// Complete live-radio country index, ordered by station count.
#[tauri::command]
async fn radio_countries() -> Result<Vec<radio::RadioCountry>, String> {
    radio::countries().await
}

/// Artist deep-dive: top tracks, albums, related artists.
#[tauri::command]
async fn artist_details(
    artist: String,
    region: Option<String>,
) -> Result<itunes::ArtistDetailsDto, String> {
    let reg = region.as_deref().unwrap_or("US");
    itunes::fetch_artist_details(&artist, reg).await
}

/// Album deep-dive: complete tracklist, cover art, release info.
#[tauri::command]
async fn album_details(
    collection_id: Option<String>,
    album_name: String,
    artist_name: String,
    region: Option<String>,
) -> Result<itunes::AlbumDetailsDto, String> {
    let reg = region.as_deref().unwrap_or("US");
    itunes::fetch_album_details(collection_id.as_deref(), &album_name, &artist_name, reg).await
}

/// Fetch time-synced LRC lyrics and plain lyrics from LRCLIB (`lrclib.net`).
#[tauri::command]
async fn get_track_lyrics(
    title: String,
    artist: String,
    duration_ms: Option<u32>,
) -> Result<LyricsDto, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct LrcItem {
        synced_lyrics: Option<String>,
        plain_lyrics: Option<String>,
        #[serde(default)]
        instrumental: bool,
    }

    let clean_title = strip_noise_suffixes(&title);
    let clean_artist = artist
        .split(&[',', '&'][..])
        .next()
        .unwrap_or(&artist)
        .trim();

    let mut get_url = format!(
        "https://lrclib.net/api/get?track_name={}&artist_name={}",
        urlencode(&clean_title),
        urlencode(clean_artist)
    );
    if let Some(ms) = duration_ms.filter(|&d| d > 10_000) {
        get_url.push_str(&format!("&duration={}", ms / 1000));
    }

    if let Ok(item) = get_json::<LrcItem>(&get_url).await {
        if item.synced_lyrics.is_some() || item.plain_lyrics.is_some() || item.instrumental {
            return Ok(LyricsDto {
                synced_lyrics: item.synced_lyrics,
                plain_lyrics: item.plain_lyrics,
                instrumental: item.instrumental,
            });
        }
    }

    let search_url = format!(
        "https://lrclib.net/api/search?q={}",
        urlencode(&format!("{clean_artist} {clean_title}"))
    );
    let list: Vec<LrcItem> = get_json(&search_url).await?;
    if let Some(best) = list
        .into_iter()
        .find(|i| i.synced_lyrics.is_some() || i.plain_lyrics.is_some())
    {
        return Ok(LyricsDto {
            synced_lyrics: best.synced_lyrics,
            plain_lyrics: best.plain_lyrics,
            instrumental: best.instrumental,
        });
    }

    Err(String::from("No lyrics found for this track"))
}

#[tauri::command]
fn app_info() -> serde_json::Value {
    serde_json::json!({
        "name": "Dholak",
        "version": env!("CARGO_PKG_VERSION"),
    })
}

// ---------------------------------------------------------------------------
// Mini-player window mode
// ---------------------------------------------------------------------------

const MINI_WIDTH: f64 = 430.0;
const MINI_HEIGHT: f64 = 164.0;
const MINI_SEARCH_HEIGHT: f64 = 548.0;

#[derive(Default)]
struct MiniWindowState {
    active: AtomicBool,
    original: Mutex<Option<(PhysicalSize<u32>, PhysicalPosition<i32>)>>,
}

fn anchor_mini_bottom_right(window: &WebviewWindow, height: f64) -> Result<(), String> {
    window
        .set_size(LogicalSize::new(MINI_WIDTH, height))
        .map_err(|e| format!("cannot resize mini player: {e}"))?;
    if let Ok(Some(monitor)) = window.current_monitor() {
        let monitor_size = monitor.size();
        let monitor_pos = monitor.position();
        let mini_size = window
            .outer_size()
            .map_err(|e| format!("cannot read mini player size: {e}"))?;
        let x = monitor_pos.x + monitor_size.width as i32 - mini_size.width as i32 - 24;
        let y = monitor_pos.y + monitor_size.height as i32 - mini_size.height as i32 - 72;
        window
            .set_position(PhysicalPosition::new(
                x.max(monitor_pos.x),
                y.max(monitor_pos.y),
            ))
            .map_err(|e| format!("cannot position mini player: {e}"))?;
    }
    Ok(())
}

fn enter_mini_mode(window: &WebviewWindow, state: &MiniWindowState) -> Result<(), String> {
    if state.active.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let size = window
        .inner_size()
        .map_err(|e| format!("cannot read window size: {e}"))?;
    let position = window
        .outer_position()
        .map_err(|e| format!("cannot read window position: {e}"))?;
    *state
        .original
        .lock()
        .map_err(|_| String::from("mini player state is unavailable"))? = Some((size, position));

    window
        .set_decorations(false)
        .map_err(|e| format!("cannot hide window chrome: {e}"))?;
    window
        .set_always_on_top(true)
        .map_err(|e| format!("cannot keep mini player on top: {e}"))?;
    window
        .set_resizable(false)
        .map_err(|e| format!("cannot lock mini player size: {e}"))?;
    anchor_mini_bottom_right(window, MINI_HEIGHT)?;
    window.emit("mini-player-mode", true).ok();
    Ok(())
}

fn exit_mini_mode(window: &WebviewWindow, state: &MiniWindowState) -> Result<(), String> {
    if !state.active.swap(false, Ordering::SeqCst) {
        return Ok(());
    }
    window
        .set_resizable(true)
        .map_err(|e| format!("cannot restore window resizing: {e}"))?;
    window
        .set_decorations(true)
        .map_err(|e| format!("cannot restore window chrome: {e}"))?;
    window
        .set_always_on_top(false)
        .map_err(|e| format!("cannot restore window stacking: {e}"))?;

    let original = state
        .original
        .lock()
        .map_err(|_| String::from("mini player state is unavailable"))?
        .take();
    if let Some((size, position)) = original {
        window
            .set_size(size)
            .map_err(|e| format!("cannot restore window size: {e}"))?;
        window
            .set_position(position)
            .map_err(|e| format!("cannot restore window position: {e}"))?;
    }
    window.emit("mini-player-mode", false).ok();
    Ok(())
}

#[tauri::command]
fn set_mini_mode(
    window: WebviewWindow,
    state: State<'_, MiniWindowState>,
    mini: bool,
) -> Result<(), String> {
    if mini {
        enter_mini_mode(&window, state.inner())
    } else {
        exit_mini_mode(&window, state.inner())
    }
}

#[tauri::command]
fn set_mini_panel(
    window: WebviewWindow,
    state: State<'_, MiniWindowState>,
    expanded: bool,
) -> Result<(), String> {
    if !state.active.load(Ordering::SeqCst) {
        return Ok(());
    }
    anchor_mini_bottom_right(
        &window,
        if expanded {
            MINI_SEARCH_HEIGHT
        } else {
            MINI_HEIGHT
        },
    )
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

pub(crate) fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(MiniWindowState::default())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            stream_proxy::init();
            if let Some(window) = app.get_webview_window("main") {
                let window_for_events = window.clone();
                window.on_window_event(move |event| {
                    if matches!(event, WindowEvent::Resized(_))
                        && window_for_events.is_minimized().unwrap_or(false)
                    {
                        let state = window_for_events.state::<MiniWindowState>();
                        if window_for_events.unminimize().is_ok() {
                            let _ = enter_mini_mode(&window_for_events, state.inner());
                        }
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            set_mini_mode,
            set_mini_panel,
            search::search_music,
            search::search_source,
            search::discover_music,
            search::related_music,
            search::youtube_suggest,
            search::youtube_radio,
            city_charts,
            city_chart_tracks,
            browse_categories,
            category_tracks,
            top_charts,
            category_radios,
            radio_tracks,
            radio_stations,
            radio_countries,
            radio_artwork::radio_artwork,
            get_track_lyrics,
            artist_details,
            album_details,
            downloads::download_track,
            downloads::delete_download,
            youtube::streams::resolve_youtube_stream,
            youtube::streams::resolve_catalog_stream,
            youtube::streams::resolve_alternative_stream,
            youtube::streams::find_track_video,
            youtube::tools::install_yt_dlp,
            youtube::tools::yt_dlp_status
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
