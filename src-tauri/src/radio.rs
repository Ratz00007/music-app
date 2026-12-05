//! Worldwide live-radio directory backed by the community Radio Browser API.
//!
//! No key is needed. We ask for working, browser-playable streams (no HLS or
//! playlist wrappers), cache responses briefly, and fail over between public
//! API mirrors so one unhealthy host does not take the radio dial down.

use std::{
    collections::{HashMap, HashSet},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use futures_util::stream::{FuturesUnordered, StreamExt};
use serde::{Deserialize, Serialize};

use crate::{client, urlencode};

const MIRRORS: [&str; 3] = [
    "https://de1.api.radio-browser.info",
    "https://de2.api.radio-browser.info",
    "https://at1.api.radio-browser.info",
];
const STATION_TTL: Duration = Duration::from_secs(5 * 60);
const COUNTRY_TTL: Duration = Duration::from_secs(60 * 60);

static STATION_CACHE: OnceLock<Mutex<HashMap<String, (RadioPage, Instant)>>> = OnceLock::new();
static COUNTRY_CACHE: OnceLock<Mutex<Option<(Vec<RadioCountry>, Instant)>>> = OnceLock::new();

fn station_cache() -> &'static Mutex<HashMap<String, (RadioPage, Instant)>> {
    STATION_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn country_cache() -> &'static Mutex<Option<(Vec<RadioCountry>, Instant)>> {
    COUNTRY_CACHE.get_or_init(|| Mutex::new(None))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioStation {
    pub id: String,
    pub name: String,
    pub url: String,
    pub favicon: Option<String>,
    pub country: String,
    pub country_code: String,
    pub language: Option<String>,
    pub tags: Vec<String>,
    pub codec: String,
    pub bitrate: u32,
    pub hls: bool,
    pub clicks: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioPage {
    pub stations: Vec<RadioStation>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioCountry {
    pub name: String,
    pub code: String,
    pub station_count: u32,
}

#[derive(Debug, Default, Deserialize)]
struct ApiStation {
    #[serde(default)]
    stationuuid: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    url_resolved: String,
    #[serde(default)]
    favicon: String,
    #[serde(default)]
    country: String,
    #[serde(default)]
    countrycode: String,
    #[serde(default)]
    language: String,
    #[serde(default)]
    tags: String,
    #[serde(default)]
    codec: String,
    #[serde(default)]
    bitrate: u32,
    #[serde(default)]
    hls: u8,
    #[serde(default)]
    lastcheckok: u8,
    #[serde(default)]
    clickcount: u64,
}

#[derive(Debug, Default, Deserialize)]
struct ApiCountry {
    #[serde(default)]
    name: String,
    #[serde(default)]
    iso_3166_1: String,
    #[serde(default)]
    stationcount: u32,
}

/// Fetch one Radio Browser endpoint, querying every public mirror at once and
/// keeping the first response that arrives intact. Mirrors are independent, so
/// a slow host no longer adds its full timeout to the total wait. Each request
/// keeps its own per-request timeout from the shared client (no global budget).
async fn radio_json<T: serde::de::DeserializeOwned>(path: &str) -> Result<T, String> {
    let mut requests = MIRRORS
        .iter()
        .enumerate()
        .map(|(index, host)| {
            let url = format!("{host}{path}");
            async move {
                let outcome = match client()
                    .get(&url)
                    .header("Accept", "application/json")
                    .send()
                    .await
                {
                    Ok(resp) if resp.status().is_success() => match resp.json::<T>().await {
                        Ok(value) => Ok(value),
                        Err(err) => Err(format!("Radio Browser returned invalid data: {err}")),
                    },
                    Ok(resp) => Err(format!("Radio Browser HTTP {}", resp.status())),
                    Err(err) => Err(format!("Radio Browser request failed: {err}")),
                };
                (index, outcome)
            }
        })
        .collect::<FuturesUnordered<_>>();

    let mut errors: Vec<Option<String>> = vec![None; MIRRORS.len()];
    while let Some((index, outcome)) = requests.next().await {
        match outcome {
            Ok(value) => return Ok(value),
            Err(err) => errors[index] = Some(err),
        }
    }
    // Every mirror failed; report the last one's error, exactly as the old
    // sequential failover did.
    Err(errors
        .into_iter()
        .rev()
        .find_map(|err| err)
        .unwrap_or_else(|| String::from("Radio Browser did not respond")))
}

fn clean_text(value: &str) -> String {
    let decoded = value
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&");
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn clean_tags(raw: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    raw.split(',')
        .map(clean_text)
        .filter(|tag| !tag.is_empty() && tag.len() <= 32)
        .filter(|tag| seen.insert(tag.to_ascii_lowercase()))
        .take(4)
        .collect()
}

fn is_direct_playable(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return false;
    }
    // HLS manifests are supported by the player. Playlist wrappers still need
    // to be resolved to a stream before the audio deck can use them.
    ![".m3u", ".pls", ".xspf", ".asx"]
        .iter()
        .any(|ext| lower.split('?').next().unwrap_or("").ends_with(ext))
}

fn to_station(raw: ApiStation) -> Option<RadioStation> {
    let url = if raw.url_resolved.trim().is_empty() {
        raw.url.trim()
    } else {
        raw.url_resolved.trim()
    };
    if raw.lastcheckok == 0 || !is_direct_playable(url) {
        return None;
    }
    let name = clean_text(&raw.name);
    if name.is_empty() || raw.stationuuid.trim().is_empty() {
        return None;
    }
    let language = clean_text(&raw.language)
        .split(',')
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let country = clean_text(&raw.country);
    let country_code = raw.countrycode.trim().to_ascii_uppercase();
    Some(RadioStation {
        id: raw.stationuuid,
        name,
        url: url.to_string(),
        favicon: Some(raw.favicon.trim().to_string()).filter(|s| !s.is_empty()),
        country: if country.is_empty() {
            String::from("Worldwide")
        } else {
            country
        },
        country_code,
        language,
        tags: clean_tags(&raw.tags),
        codec: if raw.codec.trim().is_empty() {
            String::from("Audio")
        } else {
            clean_text(&raw.codec).to_ascii_uppercase()
        },
        bitrate: raw.bitrate,
        hls: raw.hls != 0,
        clicks: raw.clickcount,
    })
}

/// Top stations for a name/country/tag combination. An empty filter set
/// becomes the globally most-clicked stations, which is a useful world dial.
pub async fn stations(
    query: &str,
    country: &str,
    tag: &str,
    limit: u32,
    offset: u32,
) -> Result<RadioPage, String> {
    let query = query.trim();
    let mut country = country.trim().to_ascii_uppercase();
    if country.len() != 2 || !country.chars().all(|c| c.is_ascii_alphabetic()) {
        country.clear();
    }
    let tag = tag.trim().to_ascii_lowercase();
    let limit = limit.clamp(1, 120);
    let offset = offset.min(10_000);
    let cache_key = format!("{query}|{country}|{tag}|{limit}|{offset}");

    if let Some((cached_page, at)) = {
        let cache = station_cache().lock().unwrap();
        cache.get(&cache_key).cloned()
    } {
        if at.elapsed() < STATION_TTL {
            return Ok(cached_page);
        }
    }

    let mut path = format!(
        "/json/stations/search?hidebroken=true&order=clickcount&reverse=true&limit={limit}&offset={offset}"
    );
    if !query.is_empty() {
        path.push_str("&name=");
        path.push_str(&urlencode(query));
    }
    if !country.is_empty() {
        path.push_str("&countrycode=");
        path.push_str(&urlencode(&country));
    }
    if !tag.is_empty() {
        path.push_str("&tag=");
        path.push_str(&urlencode(&tag));
    }

    let raw: Vec<ApiStation> = radio_json(&path).await?;
    // The upstream page is the pagination unit. Filtering one station out must
    // not hide the rest of the directory behind a false end-of-results.
    let has_more = raw.len() >= limit as usize;
    let mut seen_ids = HashSet::new();
    let mut seen_urls = HashSet::new();
    let stations: Vec<RadioStation> = raw
        .into_iter()
        .filter_map(to_station)
        .filter(|s| seen_ids.insert(s.id.clone()))
        .filter(|s| seen_urls.insert(s.url.to_ascii_lowercase()))
        .take(limit as usize)
        .collect();

    let page = RadioPage { stations, has_more };
    let mut cache = station_cache().lock().unwrap();
    if cache.len() >= 160 {
        cache.clear();
    }
    cache.insert(cache_key, (page.clone(), Instant::now()));
    Ok(page)
}

/// Every country with at least one Radio Browser station, ordered by the size
/// of its live directory. This powers the complete country picker.
pub async fn countries() -> Result<Vec<RadioCountry>, String> {
    if let Some((countries, at)) = country_cache().lock().unwrap().clone() {
        if at.elapsed() < COUNTRY_TTL {
            return Ok(countries);
        }
    }

    let raw: Vec<ApiCountry> = radio_json("/json/countries").await?;
    let mut seen = HashSet::new();
    let mut countries: Vec<RadioCountry> = raw
        .into_iter()
        .filter_map(|item| {
            let code = item.iso_3166_1.trim().to_ascii_uppercase();
            let name = clean_text(&item.name);
            if code.len() != 2
                || !code.chars().all(|c| c.is_ascii_alphabetic())
                || name.is_empty()
                || item.stationcount == 0
                || !seen.insert(code.clone())
            {
                return None;
            }
            Some(RadioCountry {
                name,
                code,
                station_count: item.stationcount,
            })
        })
        .collect();
    countries.sort_by(|a, b| {
        b.station_count
            .cmp(&a.station_count)
            .then_with(|| a.name.cmp(&b.name))
    });

    *country_cache().lock().unwrap() = Some((countries.clone(), Instant::now()));
    Ok(countries)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw_station() -> ApiStation {
        ApiStation {
            stationuuid: String::from("station-1"),
            name: String::from("  Radio &amp; Mirchi  "),
            url_resolved: String::from("https://stream.example/live.mp3"),
            country: String::from("India"),
            countrycode: String::from("in"),
            language: String::from("Hindi, English"),
            tags: String::from("bollywood, hits, bollywood"),
            codec: String::from("mp3"),
            bitrate: 128,
            hls: 0,
            lastcheckok: 1,
            clickcount: 42,
            ..Default::default()
        }
    }

    #[test]
    fn converts_a_working_direct_station() {
        let station = to_station(raw_station()).expect("station should be accepted");
        assert_eq!(station.name, "Radio & Mirchi");
        assert_eq!(station.country_code, "IN");
        assert_eq!(station.language.as_deref(), Some("Hindi"));
        assert_eq!(station.codec, "MP3");
        assert_eq!(station.tags, vec!["bollywood", "hits"]);
    }

    #[test]
    fn filters_invalid_wrappers_and_broken_stations() {
        assert!(is_direct_playable("https://stream.example/live.m3u8"));
        assert!(!is_direct_playable("https://stream.example/live.pls"));
        assert!(is_direct_playable("https://stream.example/live.mp3"));

        let mut hls = raw_station();
        hls.hls = 1;
        assert_eq!(to_station(hls).expect("HLS station").hls, true);

        let mut broken = raw_station();
        broken.lastcheckok = 0;
        assert!(to_station(broken).is_none());
    }
}
