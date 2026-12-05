use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};

use crate::{Track, client, get_json, norm_key, urlencode};

const CHART_CACHE_TTL: Duration = Duration::from_secs(900); // 15 min

static PLAYLIST_CACHE: OnceLock<Mutex<HashMap<String, (Vec<Track>, Instant)>>> = OnceLock::new();

fn playlist_cache() -> &'static Mutex<HashMap<String, (Vec<Track>, Instant)>> {
    PLAYLIST_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CityChartDto {
    pub id: String,
    pub name: String,
    pub city: String,
    pub country: String,
    pub playlist_id: String,
    pub gradient: String,
}

/// Curated real-time Apple Music City Charts (Dublin & Ireland first, followed by global hubs).
pub fn curated_city_charts() -> Vec<CityChartDto> {
    vec![
        CityChartDto {
            id: String::from("dublin"),
            name: String::from("Top 25: Dublin"),
            city: String::from("Dublin"),
            country: String::from("Ireland"),
            playlist_id: String::from("pl.e2591c23323141f58e673da15145b2b7"),
            gradient: String::from("from-emerald-500/35 via-teal-600/20 to-ink-900"),
        },
        CityChartDto {
            id: String::from("new-york"),
            name: String::from("Top 25: New York City"),
            city: String::from("New York City"),
            country: String::from("United States"),
            playlist_id: String::from("pl.a88b5c26caea48a59484370b6f79c9df"),
            gradient: String::from("from-indigo-500/35 via-purple-600/20 to-ink-900"),
        },
        CityChartDto {
            id: String::from("london"),
            name: String::from("Top 25: London"),
            city: String::from("London"),
            country: String::from("United Kingdom"),
            playlist_id: String::from("pl.d50f89dc1bbe47eba03caec1fe6280db"),
            gradient: String::from("from-rose-500/35 via-red-600/20 to-ink-900"),
        },
        CityChartDto {
            id: String::from("los-angeles"),
            name: String::from("Top 25: Los Angeles"),
            city: String::from("Los Angeles"),
            country: String::from("United States"),
            playlist_id: String::from("pl.a42d6fd3917f4445b18468109d27f201"),
            gradient: String::from("from-amber-500/35 via-orange-600/20 to-ink-900"),
        },
        CityChartDto {
            id: String::from("manchester"),
            name: String::from("Top 25: Manchester"),
            city: String::from("Manchester"),
            country: String::from("United Kingdom"),
            playlist_id: String::from("pl.673eda3261c74d4dbaa61689203b0a2f"),
            gradient: String::from("from-sky-500/35 via-blue-600/20 to-ink-900"),
        },
        CityChartDto {
            id: String::from("glasgow"),
            name: String::from("Top 25: Glasgow"),
            city: String::from("Glasgow"),
            country: String::from("United Kingdom"),
            playlist_id: String::from("pl.c03b2a96081545ec91c96afcc65ea947"),
            gradient: String::from("from-cyan-500/35 via-blue-700/20 to-ink-900"),
        },
        CityChartDto {
            id: String::from("berlin"),
            name: String::from("Top 25: Berlin"),
            city: String::from("Berlin"),
            country: String::from("Germany"),
            playlist_id: String::from("pl.184d7987ce334147bfd1511c050c1a23"),
            gradient: String::from("from-fuchsia-500/35 via-pink-600/20 to-ink-900"),
        },
        CityChartDto {
            id: String::from("toronto"),
            name: String::from("Top 25: Toronto"),
            city: String::from("Toronto"),
            country: String::from("Canada"),
            playlist_id: String::from("pl.14144d2c98604927ac05f222f8bafeb1"),
            gradient: String::from("from-red-500/35 via-rose-700/20 to-ink-900"),
        },
        CityChartDto {
            id: String::from("sydney"),
            name: String::from("Top 25: Sydney"),
            city: String::from("Sydney"),
            country: String::from("Australia"),
            playlist_id: String::from("pl.3a862f5540f44d6baa96db6b2888c751"),
            gradient: String::from("from-teal-500/35 via-emerald-700/20 to-ink-900"),
        },
        CityChartDto {
            id: String::from("lagos"),
            name: String::from("Top 25: Lagos"),
            city: String::from("Lagos"),
            country: String::from("Nigeria"),
            playlist_id: String::from("pl.cc32def4ec1349e8ba011c9c357d40ed"),
            gradient: String::from("from-lime-500/35 via-green-700/20 to-ink-900"),
        },
        CityChartDto {
            id: String::from("delhi"),
            name: String::from("Top 25: Delhi"),
            city: String::from("Delhi"),
            country: String::from("India"),
            playlist_id: String::from("pl.8f35027eb4f5434691799f18390d885f"),
            gradient: String::from("from-orange-500/35 via-amber-700/20 to-ink-900"),
        },
        CityChartDto {
            id: String::from("dubai"),
            name: String::from("Top 25: Dubai"),
            city: String::from("Dubai"),
            country: String::from("UAE"),
            playlist_id: String::from("pl.279924c10b4d47a9babe425ee0aa01ca"),
            gradient: String::from("from-violet-500/35 via-indigo-700/20 to-ink-900"),
        },
    ]
}

/// Official Apple Music Daily Top 100 playlist ID for a country code ("" = Global).
pub fn country_top100_playlist_id(country: &str) -> Option<&'static str> {
    match country.trim().to_ascii_uppercase().as_str() {
        "" | "GLOBAL" => Some("pl.d25f5d1181894928af76c85c967f8f31"),
        "IE" => Some("pl.3b47111ed6b7461eae67fadf895d56db"),
        "US" => Some("pl.606afcbb70264d2eb2b51d8dbcfa6a12"),
        "GB" | "UK" => Some("pl.c2273b7e89b44121b3093f67228918e7"),
        "IN" => Some("pl.c0e98d2423e54c39b3df955c24df3cc5"),
        "DE" => Some("pl.c10a2c113db14685a0b09fa5834d8e8b"),
        "FR" => Some("pl.6e8cfd81d51042648fa36c9df5236b8d"),
        "JP" => Some("pl.043a2c9876114d95a4659988497567be"),
        "BR" => Some("pl.11ac7cc7d09741c5822e8c66e5c7edbb"),
        "MX" => Some("pl.df3f10ca27b1479087de2cd3f9f6716b"),
        "KR" => Some("pl.d3d10c32fbc540b38e266367dc8cb00c"),
        "AU" => Some("pl.18be1cf04dfd4ffb9b6b0453e8fae8f1"),
        "CA" => Some("pl.79bac9045a2540e0b195e983df8ba569"),
        "NG" => Some("pl.2fc68f6d68004ae993fb7994e6f8c279"),
        "ID" => Some("pl.2b7e089dc9ef4dd7a18429df9c6e26a3"),
        _ => None,
    }
}

/// Curated Apple Music / Spotify-style Genre & Mood Category model.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CuratedCategory {
    pub id: u32,
    pub name: String,
    pub playlist_id: String,
    pub itunes_genre_id: Option<u32>,
    pub yt_query: String,
    pub cover_url: Option<String>,
    pub deezer_genre_id: Option<u32>,
}

/// The 18 Curated Apple Music / Spotify-style Genre & Mood Categories.
pub fn curated_categories() -> Vec<CuratedCategory> {
    vec![
        CuratedCategory {
            id: 1,
            name: String::from("Pop"),
            playlist_id: String::from("pl.f4d106fed2bd41149aaacabb233eb5eb"), // Today's Hits
            itunes_genre_id: Some(14),
            yt_query: String::from("Top Pop hits songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1514525253161-7a46d19cd819?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: Some(132),
        },
        CuratedCategory {
            id: 2,
            name: String::from("Hip-Hop & Rap"),
            playlist_id: String::from("pl.87c7af5767764860a0e3368d0bef9a6f"), // Hip-Hop Hits
            itunes_genre_id: Some(18),
            yt_query: String::from("Top Hip-Hop Rap hits songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1509198397868-475647b2a1e5?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: Some(116),
        },
        CuratedCategory {
            id: 3,
            name: String::from("Dance & Electronic"),
            playlist_id: String::from("pl.6bf4415b83ce4f3789614ac4c3675740"), // danceXL
            itunes_genre_id: Some(17),
            yt_query: String::from("Top Dance Electronic EDM songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1516450360452-9312f5e86fc7?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: Some(113),
        },
        CuratedCategory {
            id: 4,
            name: String::from("R&B & Soul"),
            playlist_id: String::from("pl.b7ae3e0a28e84c5c96c4284b6a6c70af"), // R&B Now
            itunes_genre_id: Some(15),
            yt_query: String::from("Top R&B Soul hits songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: Some(165),
        },
        CuratedCategory {
            id: 5,
            name: String::from("Rock & Alternative"),
            playlist_id: String::from("pl.28926c578a80475c904026ea97646ad5"), // The New Rock
            itunes_genre_id: Some(21),
            yt_query: String::from("Top Rock Alternative songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1498038432885-c6f3f1b912ee?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: Some(152),
        },
        CuratedCategory {
            id: 6,
            name: String::from("Indie"),
            playlist_id: String::from("pl.f33b77ef120e4cfdac94327b7a8dbec1"), // Indie Anthems
            itunes_genre_id: Some(20),
            yt_query: String::from("Top Indie Alternative songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1459749411175-04bf5292ceea?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: Some(85),
        },
        CuratedCategory {
            id: 7,
            name: String::from("Afrobeats"),
            playlist_id: String::from("pl.a0794db8bc6f45888834fa708a674987"), // Africa Now
            itunes_genre_id: None,
            yt_query: String::from("Top Afrobeats hits songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1524368535928-5b5e00ddc76b?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: None,
        },
        CuratedCategory {
            id: 8,
            name: String::from("Reggaeton & Latin"),
            playlist_id: String::from("pl.4b364b8b182f4115acbf6deb83bd5222"), // Dale Play
            itunes_genre_id: Some(12),
            yt_query: String::from("Top Reggaeton Latin hits songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1508700115892-45ecd05ae2ad?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: Some(197),
        },
        CuratedCategory {
            id: 9,
            name: String::from("Country"),
            playlist_id: String::from("pl.87bb5b36a9bd49db8c975607452bfa2b"), // Today's Country
            itunes_genre_id: Some(6),
            yt_query: String::from("Top Country hits songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1510915361894-db8b60106cb1?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: Some(84),
        },
        CuratedCategory {
            id: 10,
            name: String::from("K-Pop"),
            playlist_id: String::from("pl.48229b41bbfc47d7af39dae8e8b5276e"), // KPOPWRLD
            itunes_genre_id: Some(51),
            yt_query: String::from("Top K-Pop hits songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1526478806334-5fd488fcaabc?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: None,
        },
        CuratedCategory {
            id: 11,
            name: String::from("Chill & Lofi"),
            playlist_id: String::from("pl.082e7836ea7a4244bf3f9c319560718f"), // Bedtime Beats
            itunes_genre_id: None,
            yt_query: String::from("Chill Lofi beats songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1518495973542-4542c06a5843?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: None,
        },
        CuratedCategory {
            id: 12,
            name: String::from("Workout & Gym"),
            playlist_id: String::from("pl.ad0ee1557e3e4feba314fd70f7982766"), // Pure Workout
            itunes_genre_id: None,
            yt_query: String::from("Workout Gym motivation songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1534438327276-14e5300c3a48?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: None,
        },
        CuratedCategory {
            id: 13,
            name: String::from("Party & Club"),
            playlist_id: String::from("pl.88bc653184544ac5a3c88b4e92f8199d"), // Pure Party
            itunes_genre_id: Some(17),
            yt_query: String::from("Party Club dance hits songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1492684223066-81342ee5ff30?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: Some(113),
        },
        CuratedCategory {
            id: 14,
            name: String::from("Focus & Study"),
            playlist_id: String::from("pl.dbd712beded846dca273d5d3259d28aa"), // Pure Focus
            itunes_genre_id: None,
            yt_query: String::from("Focus Study ambient instrumental"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1456513080510-7bf3a84b82f8?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: None,
        },
        CuratedCategory {
            id: 15,
            name: String::from("Throwbacks (90s & 2000s)"),
            playlist_id: String::from("pl.0d70b7c9be8e4e0b95ebbf5578aaf7a2"), // '90s Hits Essentials
            itunes_genre_id: None,
            yt_query: String::from("90s 2000s throwback hits songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1445985543469-433ec4587ffa?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: None,
        },
        CuratedCategory {
            id: 16,
            name: String::from("Acoustic & Unplugged"),
            playlist_id: String::from("pl.522581bf8c264bafa742e75df9772078"), // Acoustic Hits
            itunes_genre_id: None,
            yt_query: String::from("Acoustic Unplugged pop covers songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1510915361894-db8b60106cb1?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: None,
        },
        CuratedCategory {
            id: 17,
            name: String::from("Jazz & Classical"),
            playlist_id: String::from("pl.07405f59596b402385451fa14695eec4"), // Jazz Currents
            itunes_genre_id: Some(11),
            yt_query: String::from("Best of Jazz Classical songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1511192336575-5a79af67a629?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: Some(129),
        },
        CuratedCategory {
            id: 18,
            name: String::from("Bollywood & Desi"),
            playlist_id: String::from("pl.d60caf02fcce4d7e9788fe01243b7c2c"), // Bollywood Hits
            itunes_genre_id: None,
            yt_query: String::from("Top Bollywood Desi Hindi songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1533174072545-7a4b6ad7a6c3?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: None,
        },
        CuratedCategory {
            id: 19,
            name: String::from("Brazilian & Funk"),
            playlist_id: String::from("pl.11ac7cc7d09741c5822e8c66e5c7edbb"), // Top 100: Brazil
            itunes_genre_id: None,
            yt_query: String::from("Top Brazilian Funk hits songs"),
            cover_url: Some(String::from("https://images.unsplash.com/photo-1518609878373-06d740f60d8b?auto=format&fit=crop&w=600&q=80")),
            deezer_genre_id: None,
        },
    ]
}

/// Find a curated category by id or by approximate name match.
pub fn curated_category_by_id_or_name(id: u32, name: &str) -> Option<CuratedCategory> {
    let cats = curated_categories();
    if id > 0 {
        if let Some(c) = cats.iter().find(|c| c.id == id) {
            return Some(c.clone());
        }
    }
    let target = norm_key(name);
    if target.is_empty() {
        return None;
    }
    cats.into_iter().find(|c| {
        let n = norm_key(&c.name);
        n == target || n.contains(&target) || target.contains(&n)
    })
}

/// Fetch and parse an official Apple Music playlist page (`pl.xxx`) via its
/// embedded `serialized-server-data` JSON payload.
pub async fn fetch_apple_playlist(playlist_id: &str) -> Result<Vec<Track>, String> {
    if let Some((tracks, at)) = {
        let m = playlist_cache().lock().unwrap();
        m.get(playlist_id).cloned()
    } {
        if at.elapsed() < CHART_CACHE_TTL {
            return Ok(tracks);
        }
    }

    let url = format!("https://music.apple.com/playlist/{playlist_id}");
    let mut resp = client()
        .get(&url)
        .timeout(Duration::from_secs(12))
        .header(
            "Accept",
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        )
        .header("Accept-Language", "en-IE,en-US;q=0.9,en;q=0.8")
        .send()
        .await
        .map_err(|e| format!("Apple Music request failed: {e}"))?;

    // If universal playlist url fails, retry via Ireland chart route
    if !resp.status().is_success() {
        let fallback_url = format!("https://music.apple.com/ie/playlist/chart/{playlist_id}");
        if let Ok(r) = client()
            .get(&fallback_url)
            .timeout(Duration::from_secs(10))
            .header(
                "Accept",
                "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            )
            .header("Accept-Language", "en-IE,en-US;q=0.9,en;q=0.8")
            .send()
            .await
        {
            if r.status().is_success() {
                resp = r;
            }
        }
    }

    if !resp.status().is_success() {
        return Err(format!("Apple Music HTTP {}", resp.status()));
    }

    let html = resp
        .text()
        .await
        .map_err(|e| format!("Apple Music read failed: {e}"))?;

    let marker = "id=\"serialized-server-data\"";
    let idx = html
        .find(marker)
        .ok_or_else(|| String::from("Apple Music page missing serialized-server-data"))?;
    let start = html[idx..]
        .find('>')
        .map(|i| idx + i + 1)
        .ok_or_else(|| String::from("Malformed script tag"))?;
    let end = html[start..]
        .find("</script>")
        .map(|i| start + i)
        .ok_or_else(|| String::from("Missing closing script tag"))?;

    let raw_json = &html[start..end];
    let root: serde_json::Value =
        serde_json::from_str(raw_json).map_err(|e| format!("Invalid Apple Music JSON: {e}"))?;

    let mut tracks = Vec::new();
    extract_apple_track_lockups(&root, &mut tracks);

    if tracks.is_empty() {
        return Err(String::from("No tracks found in Apple Music playlist"));
    }

    playlist_cache()
        .lock()
        .unwrap()
        .insert(playlist_id.to_string(), (tracks.clone(), Instant::now()));

    Ok(tracks)
}

fn extract_apple_track_lockups(val: &serde_json::Value, out: &mut Vec<Track>) {
    match val {
        serde_json::Value::Object(map) => {
            if map.get("itemKind").and_then(|v| v.as_str()) == Some("trackLockup") {
                if let Some(items) = map.get("items").and_then(|v| v.as_array()) {
                    for item in items {
                        if let Some(track) = parse_apple_lockup(item) {
                            out.push(track);
                        }
                    }
                    return;
                }
            }
            for v in map.values() {
                extract_apple_track_lockups(v, out);
            }
        }
        serde_json::Value::Array(arr) => {
            for v in arr {
                extract_apple_track_lockups(v, out);
            }
        }
        _ => {}
    }
}

fn parse_apple_lockup(item: &serde_json::Value) -> Option<Track> {
    let title = item.get("title")?.as_str()?.trim().to_string();
    if title.is_empty() {
        return None;
    }

    let artist = item
        .get("artistName")
        .and_then(|v| v.as_str())
        .or_else(|| {
            item.get("subtitleLinks")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
                .and_then(|first| first.get("title"))
                .and_then(|t| t.as_str())
        })
        .unwrap_or("Unknown Artist")
        .trim()
        .to_string();

    let album = item
        .get("tertiaryLinks")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
        .and_then(|first| first.get("title"))
        .and_then(|t| t.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let duration_ms = item.get("duration").and_then(|v| v.as_u64()).unwrap_or(0) as u32;

    let adam_id = item
        .get("contentDescriptor")
        .and_then(|cd| cd.get("identifiers"))
        .and_then(|ids| ids.get("storeAdamID"))
        .and_then(|id| id.as_str())
        .map(String::from)
        .unwrap_or_else(|| format!("{}:{}", artist.to_lowercase(), title.to_lowercase()));

    let cover_url = item
        .get("artwork")
        .and_then(|a| a.get("dictionary"))
        .and_then(|d| d.get("url"))
        .and_then(|u| u.as_str())
        .map(|u| {
            u.replace("{w}x{h}bb.{f}", "600x600bb.jpg")
                .replace("{w}x{h}", "600x600")
                .replace("{f}", "jpg")
        })
        .filter(|u| !u.is_empty());

    Some(Track {
        id: format!("apple:{adam_id}"),
        title,
        artist,
        album,
        duration_ms,
        cover_url,
        stream_url: None,
        source: String::from("apple"),
        video_id: None,
        official: true,
        kind: String::from("song"),
        views: None,
    })
}

/// Real-time iTunes / Apple RSS Top Songs feed (`limit=50`).
/// Supports any ISO country code (`ie`, `us`, `gb`, `in`, etc.) and optional `genre_id`.
/// Bonus: every entry includes a direct AAC/M4A preview URL and high-res cover!
pub async fn fetch_itunes_rss(
    country: &str,
    genre_id: Option<u32>,
    limit: usize,
) -> Result<Vec<Track>, String> {
    let cc = if country.trim().is_empty() {
        "ie"
    } else {
        country.trim()
    }
    .to_ascii_lowercase();

    let cache_key = format!("itunes:{}:{}:{}", cc, genre_id.unwrap_or(0), limit);
    if let Some((tracks, at)) = {
        let m = playlist_cache().lock().unwrap();
        m.get(&cache_key).cloned()
    } {
        if at.elapsed() < CHART_CACHE_TTL {
            return Ok(tracks);
        }
    }

    let url = match genre_id {
        Some(gid) if gid > 0 => format!(
            "https://itunes.apple.com/{cc}/rss/topsongs/limit={}/genre={gid}/json",
            limit.min(100)
        ),
        _ => format!(
            "https://itunes.apple.com/{cc}/rss/topsongs/limit={}/json",
            limit.min(100)
        ),
    };

    let val: serde_json::Value = get_json(&url).await?;
    let entries = val
        .get("feed")
        .and_then(|f| f.get("entry"))
        .and_then(|e| e.as_array())
        .ok_or_else(|| String::from("No entries in iTunes RSS feed"))?;

    let mut tracks = Vec::new();
    let mut apple_ids: Vec<String> = Vec::new();
    for entry in entries {
        let Some(title) = entry
            .get("im:name")
            .and_then(|n| n.get("label"))
            .and_then(|l| l.as_str())
        else {
            continue;
        };
        let artist = entry
            .get("im:artist")
            .and_then(|n| n.get("label"))
            .and_then(|l| l.as_str())
            .unwrap_or("Unknown Artist");
        let album = entry
            .get("im:collection")
            .and_then(|c| c.get("im:name"))
            .and_then(|n| n.get("label"))
            .and_then(|l| l.as_str())
            .map(String::from);
        let track_id = entry
            .get("id")
            .and_then(|i| i.get("attributes"))
            .and_then(|a| a.get("im:id"))
            .and_then(|id| id.as_str())
            .unwrap_or(title);
        if !track_id.is_empty() && track_id.chars().all(|c| c.is_ascii_digit()) {
            apple_ids.push(track_id.to_string());
        }

        let cover_url = entry
            .get("im:image")
            .and_then(|imgs| imgs.as_array())
            .and_then(|arr| arr.last())
            .and_then(|img| img.get("label"))
            .and_then(|l| l.as_str())
            .map(|u| u.replace("170x170bb", "600x600bb"));

        // Extract preview audio link & duration from `link` array
        let mut preview_url: Option<String> = None;
        let mut duration_ms: u32 = 0;
        if let Some(links) = entry.get("link").and_then(|l| l.as_array()) {
            for lnk in links {
                if let Some(attrs) = lnk.get("attributes") {
                    let rel = attrs.get("rel").and_then(|r| r.as_str()).unwrap_or("");
                    let kind = attrs.get("type").and_then(|t| t.as_str()).unwrap_or("");
                    if rel == "enclosure" || kind.starts_with("audio/") {
                        preview_url = attrs.get("href").and_then(|h| h.as_str()).map(String::from);
                    }
                }
                if let Some(dur) = lnk
                    .get("im:duration")
                    .and_then(|d| d.get("label"))
                    .and_then(|l| l.as_str())
                    .and_then(|s| s.parse::<u32>().ok())
                {
                    duration_ms = dur;
                }
            }
        }

        tracks.push(Track {
            id: format!("apple:{track_id}"),
            title: title.to_string(),
            artist: artist.to_string(),
            album,
            duration_ms,
            cover_url,
            // Leave `stream_url` as `None` on the Track so the player resolves
            // the FULL-LENGTH track via YouTube/Audius first (with preview fallback!).
            stream_url: preview_url,
            source: String::from("apple"),
            video_id: None,
            official: true,
            kind: String::from("song"),
            views: None,
        });
    }

    // The RSS feed only carries the 30-second preview duration, while the
    // `lookup` endpoint carries the real track length. Resolve the real length
    // in one batch so full-track matching doesn't reject every candidate for
    // being longer than the preview. A failed lookup is treated as unknown
    // duration (0), never as a 30-second song.
    if !apple_ids.is_empty() {
        let metadata = fetch_itunes_track_metadata(&apple_ids).await;
        for track in &mut tracks {
            let Some(apple_id) = track.id.strip_prefix("apple:") else {
                continue;
            };
            if let Some((duration_ms, preview_url)) = metadata.get(apple_id) {
                if let Some(duration_ms) = duration_ms.filter(|ms| *ms > 0) {
                    track.duration_ms = duration_ms;
                }
                if let Some(preview_url) = preview_url.as_ref().filter(|url| !url.trim().is_empty())
                {
                    track.stream_url = Some(preview_url.clone());
                }
            }
            if track.duration_ms <= 35_000 {
                track.duration_ms = 0;
            }
        }
    }

    if !tracks.is_empty() {
        playlist_cache()
            .lock()
            .unwrap()
            .insert(cache_key, (tracks.clone(), Instant::now()));
    }

    Ok(tracks)
}

/// Batch-resolve real track lengths and preview fallbacks for iTunes RSS IDs.
async fn fetch_itunes_track_metadata(
    apple_ids: &[String],
) -> HashMap<String, (Option<u32>, Option<String>)> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct LookupItem {
        #[serde(default)]
        track_id: Option<u64>,
        #[serde(default)]
        track_time_millis: Option<u64>,
        #[serde(default)]
        preview_url: Option<String>,
    }
    #[derive(Deserialize)]
    struct LookupResp {
        #[serde(default)]
        results: Vec<LookupItem>,
    }

    let ids: Vec<&str> = apple_ids
        .iter()
        .map(String::as_str)
        .filter(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()))
        .take(200)
        .collect();
    if ids.is_empty() {
        return HashMap::new();
    }

    let url = format!(
        "https://itunes.apple.com/lookup?id={}&entity=song&limit=200",
        ids.join(",")
    );
    let Ok(resp) = get_json::<LookupResp>(&url).await else {
        return HashMap::new();
    };

    let mut out = HashMap::new();
    for item in resp.results {
        let Some(track_id) = item.track_id else {
            continue;
        };
        out.insert(
            track_id.to_string(),
            (
                item.track_time_millis
                    .map(|ms| ms.min(u32::MAX as u64) as u32),
                item.preview_url,
            ),
        );
    }
    out
}

/// Map a category/genre name (e.g. from Deezer's genre list) to an official
/// Apple/iTunes Genre ID so we can pull the live Top 50 for that genre.
#[allow(dead_code)]
pub fn map_genre_to_itunes_id(name: &str) -> Option<u32> {
    let lower = name.to_ascii_lowercase();
    if lower.contains("pop") && !lower.contains("k-pop") {
        Some(14)
    } else if lower.contains("k-pop") || lower.contains("kpop") {
        Some(51)
    } else if lower.contains("hip") || lower.contains("rap") {
        Some(18)
    } else if lower.contains("dance") {
        Some(17)
    } else if lower.contains("electro") || lower.contains("house") || lower.contains("techno") {
        Some(7)
    } else if lower.contains("r&b") || lower.contains("soul") || lower.contains("funk") {
        Some(15)
    } else if lower.contains("alt") || lower.contains("indie") {
        Some(20)
    } else if lower.contains("metal") {
        Some(1153)
    } else if lower.contains("rock") {
        Some(21)
    } else if lower.contains("country") || lower.contains("folk") {
        Some(6)
    } else if lower.contains("latin") || lower.contains("reggaeton") {
        Some(12)
    } else if lower.contains("jazz") {
        Some(11)
    } else if lower.contains("classic") {
        Some(5)
    } else if lower.contains("reggae") {
        Some(24)
    } else if lower.contains("blues") {
        Some(2)
    } else if lower.contains("soundtrack") || lower.contains("film") {
        Some(16)
    } else {
        None
    }
}

/// Home chart country for regional genres with no Apple genre ID.
/// "Indian" has no iTunes genre, so its page reads India's overall Top 50
/// instead of an empty list.
#[allow(dead_code)]
pub fn genre_home_country(name: &str) -> Option<&str> {
    let lower = name.to_ascii_lowercase();
    if lower.contains("indian") || lower.contains("desi") || lower.contains("bollywood") {
        Some("in")
    } else {
        None
    }
}

/// Look up an instant 30s AAC preview URL from iTunes Search API as a guaranteed
/// last-resort fallback if full-length resolution fails.
pub async fn lookup_itunes_preview(title: &str, artist: &str) -> Option<String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Item {
        preview_url: Option<String>,
    }
    #[derive(Deserialize)]
    struct Resp {
        #[serde(default)]
        results: Vec<Item>,
    }

    let q = format!("{artist} {title}");
    let url = format!(
        "https://itunes.apple.com/search?term={}&entity=song&limit=1",
        urlencode(&q)
    );
    let resp: Resp = get_json(&url).await.ok()?;
    resp.results
        .into_iter()
        .next()
        .and_then(|i| i.preview_url)
        .filter(|u| !u.is_empty())
}
