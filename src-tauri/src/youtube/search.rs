use super::*;

fn collect_continuation_tokens(val: &serde_json::Value, out: &mut Vec<String>) {
    match val {
        serde_json::Value::Object(map) => {
            if let Some(tok) = map
                .get("continuationCommand")
                .and_then(|c| c.get("token"))
                .and_then(|t| t.as_str())
            {
                out.push(tok.to_string());
            }
            for key in ["nextContinuationData", "reloadContinuationData"] {
                if let Some(tok) = map
                    .get(key)
                    .and_then(|c| c.get("continuation"))
                    .and_then(|t| t.as_str())
                {
                    out.push(tok.to_string());
                }
            }
            for v in map.values() {
                collect_continuation_tokens(v, out);
            }
        }
        serde_json::Value::Array(arr) => {
            for v in arr {
                collect_continuation_tokens(v, out);
            }
        }
        _ => {}
    }
}

/// Remove bracketed chunks for a fallback query ("Song (feat. X) [Official]" -> "Song").
pub(super) fn strip_bracketed(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut depth = 0i32;
    for c in input.chars() {
        match c {
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => depth = (depth - 1).max(0),
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn query_variants(query: &str) -> Vec<String> {
    let mut out = Vec::new();
    if let Some((left, right)) = query.split_once(" - ") {
        let combined = format!("{} {}", left.trim(), right.trim());
        out.push(combined);
        out.push(left.trim().to_string());
    }
    let stripped = strip_bracketed(query);
    out.push(stripped);
    let words: Vec<&str> = query.split_whitespace().collect();
    if words.len() > 3 {
        out.push(words[..3].join(" "));
    }
    out.retain(|q| !q.is_empty() && !q.eq_ignore_ascii_case(query));
    out.dedup();
    out
}

// ---------------------------------------------------------------------------
// YouTube Music songs (WEB_REMIX)
// ---------------------------------------------------------------------------

/// YouTube Music "Songs" search — official art tracks (ATV) with clean metadata.
pub async fn search_songs(query: &str, region: &str, limit: usize) -> Result<Vec<Track>, String> {
    let body = serde_json::json!({
        "context": innertube_context("WEB_REMIX", WEB_REMIX_VERSION, region),
        "query": query,
        "params": SONGS_PARAMS
    });
    let mut tracks = Vec::new();
    let mut used_tokens: HashSet<String> = HashSet::new();
    let mut page = 0usize;
    let mut current = innertube("search", body).await?;
    loop {
        collect_music_items(&current, &mut tracks);
        if tracks.len() >= limit || page >= 4 {
            break;
        }
        let mut tokens = Vec::new();
        collect_continuation_tokens(&current, &mut tokens);
        let Some(token) = tokens.into_iter().find(|t| used_tokens.insert(t.clone())) else {
            break;
        };
        let cont_body = serde_json::json!({
            "context": innertube_context("WEB_REMIX", WEB_REMIX_VERSION, region),
            "continuation": token
        });
        current = match innertube("search", cont_body).await {
            Ok(next) => next,
            Err(_) => break,
        };
        page += 1;
    }
    let mut seen = HashSet::new();
    tracks.retain(|t| seen.insert(t.id.clone()));
    tracks.truncate(limit);
    Ok(tracks)
}

/// Unfiltered WEB_REMIX search. This is the "music" fallback when the Songs
/// filter returns nothing: it includes all music result renderers before the
/// chain attempts real videos and external catalogs.
pub async fn search_music_unfiltered(
    query: &str,
    region: &str,
    limit: usize,
) -> Result<Vec<Track>, String> {
    let body = serde_json::json!({
        "context": innertube_context("WEB_REMIX", WEB_REMIX_VERSION, region),
        "query": query
    });
    let root = innertube("search", body).await?;
    let mut tracks = Vec::new();
    collect_music_items(&root, &mut tracks);
    let mut seen = HashSet::new();
    tracks.retain(|t| seen.insert(t.id.clone()));
    tracks.truncate(limit);
    Ok(tracks)
}

fn collect_music_items(val: &serde_json::Value, out: &mut Vec<Track>) {
    match val {
        serde_json::Value::Object(map) => {
            if let Some(renderer) = map.get("musicResponsiveListItemRenderer") {
                if let Some(track) = parse_music_item(renderer) {
                    out.push(track);
                }
                return;
            }
            for v in map.values() {
                collect_music_items(v, out);
            }
        }
        serde_json::Value::Array(arr) => {
            for v in arr {
                collect_music_items(v, out);
            }
        }
        _ => {}
    }
}

// ---------------------------------------------------------------------------
// YouTube web videos
// ---------------------------------------------------------------------------

/// Real youtube.com video results (`videoRenderer`) with channel, duration and views.
pub async fn search_videos(query: &str, region: &str, limit: usize) -> Result<Vec<Track>, String> {
    let body = serde_json::json!({
        "context": innertube_context("WEB", WEB_VERSION, region),
        "query": query
    });
    let mut tracks = Vec::new();
    let mut used_tokens: HashSet<String> = HashSet::new();
    let mut page = 0usize;
    let mut current = innertube("search", body).await?;
    loop {
        collect_video_items(&current, &mut tracks);
        if tracks.len() >= limit || page >= 4 {
            break;
        }
        let mut tokens = Vec::new();
        collect_continuation_tokens(&current, &mut tokens);
        let Some(token) = tokens.into_iter().find(|t| used_tokens.insert(t.clone())) else {
            break;
        };
        let cont_body = serde_json::json!({
            "context": innertube_context("WEB", WEB_VERSION, region),
            "continuation": token
        });
        current = match innertube("search", cont_body).await {
            Ok(next) => next,
            Err(_) => break,
        };
        page += 1;
    }

    let q = query.to_ascii_lowercase();
    let wants_shorts = q.contains("short");
    let wants_long = [
        "mix", "album", "live", "concert", "full", "playlist", "podcast",
    ]
    .iter()
    .any(|w| q.contains(w));

    let mut seen = HashSet::new();
    tracks.retain(|t| {
        if t.duration_ms == 0 {
            return false;
        }
        if t.duration_ms < 45_000 && !wants_shorts {
            return false;
        }
        if t.duration_ms > 1_200_000 && !wants_long {
            return false;
        }
        if t.title.to_ascii_lowercase().contains("#shorts") {
            return false;
        }
        seen.insert(t.id.clone())
    });
    tracks.truncate(limit);
    Ok(tracks)
}

fn collect_video_items(val: &serde_json::Value, out: &mut Vec<Track>) {
    match val {
        serde_json::Value::Object(map) => {
            if let Some(renderer) = map.get("videoRenderer") {
                if let Some(track) = parse_video_item(renderer) {
                    out.push(track);
                }
                return;
            }
            for v in map.values() {
                collect_video_items(v, out);
            }
        }
        serde_json::Value::Array(arr) => {
            for v in arr {
                collect_video_items(v, out);
            }
        }
        _ => {}
    }
}

pub(super) fn parse_video_item(r: &serde_json::Value) -> Option<Track> {
    let video_id = r.get("videoId")?.as_str()?;
    if r.get("upcomingEventData").is_some() {
        return None;
    }
    let title = text_of(r.get("title")?)?;
    let channel = r
        .get("ownerText")
        .and_then(text_of)
        .or_else(|| r.get("longBylineText").and_then(text_of))
        .unwrap_or_else(|| String::from("YouTube"));
    let duration_ms = r
        .get("lengthText")
        .and_then(text_of)
        .and_then(|s| parse_mm_ss(&s))
        .unwrap_or(0);
    let views = r
        .get("viewCountText")
        .and_then(text_of)
        .and_then(|s| parse_count(&s));
    let cover_url = thumb_of(r);
    let verified = contains_key_value(r, "style", "BADGE_STYLE_TYPE_VERIFIED");
    let lower_title = title.to_ascii_lowercase();
    let lower_channel = channel.to_ascii_lowercase();
    let official = verified
        || lower_channel.ends_with(" - topic")
        || lower_channel.contains("vevo")
        || lower_title.contains("official audio")
        || lower_title.contains("official video")
        || lower_title.contains("official music video")
        || lower_title.contains("official lyric video");

    Some(Track {
        id: format!("youtube:{video_id}"),
        title,
        artist: channel,
        album: None,
        duration_ms,
        cover_url,
        stream_url: None,
        source: String::from("youtube"),
        video_id: Some(video_id.to_string()),
        official,
        kind: String::from("video"),
        views,
    })
}

// ---------------------------------------------------------------------------
// Search orchestration + fallbacks
// ---------------------------------------------------------------------------

/// The main YouTube search: official songs + real videos, native YouTube order.
/// Returns `(tracks, fallback_query)` where `fallback_query` is set when the
/// original query had to be relaxed.
pub async fn search_best(
    query: &str,
    custom_instance: Option<&str>,
    limit: usize,
    region: &str,
) -> Result<(Vec<Track>, Option<String>), String> {
    let songs_limit = limit.max(20);
    let videos_limit = limit.min(40).max(6);
    let (songs_res, videos_res) = tokio::join!(
        search_songs(query, region, songs_limit),
        search_videos(query, region, videos_limit)
    );

    let mut first_error: Option<String> = None;
    let mut tracks: Vec<Track> = Vec::new();
    match songs_res {
        Ok(mut songs) => tracks.append(&mut songs),
        Err(e) => first_error = Some(e),
    }
    match videos_res {
        Ok(mut videos) => tracks.append(&mut videos),
        Err(e) => {
            if first_error.is_none() {
                first_error = Some(e);
            }
        }
    }

    if !tracks.is_empty() {
        return Ok((tracks, None));
    }

    // Relax the query a few ways before giving up (YouTube itself does this).
    for variant in query_variants(query) {
        let (songs_res, videos_res) = tokio::join!(
            search_songs(&variant, region, songs_limit),
            search_videos(&variant, region, videos_limit)
        );
        let mut found = Vec::new();
        if let Ok(mut s) = songs_res {
            found.append(&mut s);
        }
        if let Ok(mut v) = videos_res {
            found.append(&mut v);
        }
        if !found.is_empty() {
            return Ok((found, Some(variant)));
        }
    }

    if let Ok(piped) = search_piped_fallback(query, custom_instance, limit).await {
        if !piped.is_empty() {
            return Ok((piped, None));
        }
    }

    if let Some(err) = first_error {
        return Err(err);
    }
    Ok((Vec::new(), None))
}

/// Keyless Piped fallback. Every host is queried in parallel with a tight
/// deadline so a dead instance can never stall search for 20s.
pub(crate) async fn search_piped_fallback(
    query: &str,
    custom_instance: Option<&str>,
    limit: usize,
) -> Result<Vec<Track>, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Item {
        url: String,
        title: String,
        #[serde(default)]
        uploader_name: Option<String>,
        #[serde(default)]
        thumbnail: Option<String>,
        #[serde(default)]
        duration: Option<i64>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Resp {
        #[serde(default)]
        items: Vec<Item>,
    }

    let mut hosts: Vec<String> = Vec::new();
    if let Some(inst) = custom_instance.filter(|s| !s.trim().is_empty()) {
        hosts.push(inst.trim().trim_end_matches('/').to_string());
    }
    hosts.extend(PIPED_INSTANCES.iter().map(|s| s.to_string()));

    let attempts = hosts.into_iter().map(|base| async move {
        let url = format!("{base}/search?q={}&filter=music_songs", urlencode(query));
        let resp = tokio::time::timeout(Duration::from_millis(2500), get_json::<Resp>(&url))
            .await
            .ok()
            .and_then(|r| r.ok());
        (base, resp)
    });
    let results = join_all(attempts).await;

    for (_, resp) in results {
        let Some(resp) = resp else { continue };
        let mut tracks = Vec::new();
        for item in resp.items {
            let Some(video_id) = item
                .url
                .split("v=")
                .nth(1)
                .and_then(|s| s.split('&').next())
            else {
                continue;
            };
            let (artist, title) = clean_youtube_metadata(
                item.uploader_name.as_deref().unwrap_or("YouTube"),
                &item.title,
            );
            let official = title.to_ascii_lowercase().contains("official")
                || artist.to_ascii_lowercase().ends_with(" - topic");
            tracks.push(Track {
                id: format!("youtube:{video_id}"),
                title,
                artist,
                album: None,
                duration_ms: (item.duration.unwrap_or(0).max(0) as u64 * 1000) as u32,
                cover_url: item.thumbnail.filter(|u| !u.is_empty()),
                stream_url: None,
                source: String::from("youtube"),
                video_id: Some(video_id.to_string()),
                official,
                kind: String::from("song"),
                views: None,
            });
        }
        if !tracks.is_empty() {
            tracks.truncate(limit);
            return Ok(tracks);
        }
    }
    Err(String::from("Piped fallback returned no results"))
}

/// Backwards-compatible wrapper used by discovery.
#[allow(dead_code)]
pub async fn search_innertube(query: &str) -> Result<Vec<Track>, String> {
    search_songs(query, "IE", 24).await
}

/// Trending music via YouTube Music songs.
pub async fn trending_piped() -> Result<Vec<Track>, String> {
    match search_best("Top Hits 2026", None, 24, "IE").await {
        Ok((tracks, _)) if !tracks.is_empty() => Ok(tracks),
        _ => search_piped_fallback("Top Hits 2026", None, 24).await,
    }
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

/// YouTube/Google typeahead suggestions. Non-critical: returns an empty list on failure.
pub async fn search_suggest(query: &str, region: &str) -> Vec<String> {
    let q = query.trim();
    if q.len() < 2 {
        return Vec::new();
    }
    let key = format!("{}|{}", region, q.to_ascii_lowercase());
    if let Some((items, at)) = {
        let m = suggest_cache().lock().unwrap();
        m.get(&key).cloned()
    } {
        if at.elapsed() < SUGGEST_TTL {
            return items;
        }
    }

    let url = format!(
        "https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=en&gl={}&q={}",
        urlencode(if region.trim().is_empty() {
            "IE"
        } else {
            region
        }),
        urlencode(q)
    );
    let value: serde_json::Value = match get_json(&url).await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let items: Vec<String> = value
        .get(1)
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .take(8)
                .collect()
        })
        .unwrap_or_default();
    if !items.is_empty() {
        suggest_cache()
            .lock()
            .unwrap()
            .insert(key, (items.clone(), Instant::now()));
    }
    items
}

// ---------------------------------------------------------------------------
// YouTube Music radio (RDAMVM)
// ---------------------------------------------------------------------------

/// Authentic YouTube Music radio for a seed video: `/next` with `RDAMVM{id}`.
pub async fn radio_for_video(
    video_id: &str,
    region: &str,
    limit: usize,
) -> Result<Vec<Track>, String> {
    let cache_key = format!("{}|{}", region, video_id);
    if let Some((tracks, at)) = {
        let m = radio_cache().lock().unwrap();
        m.get(&cache_key).cloned()
    } {
        if at.elapsed() < RADIO_TTL {
            return Ok(tracks);
        }
    }

    let body = serde_json::json!({
        "context": innertube_context("WEB_REMIX", WEB_REMIX_VERSION, region),
        "videoId": video_id,
        "playlistId": format!("RDAMVM{video_id}")
    });
    let root = innertube("next", body).await?;
    let mut tracks = Vec::new();
    collect_radio_items(&root, &mut tracks);

    let mut seen = HashSet::new();
    tracks.retain(|t| t.video_id.as_deref() != Some(video_id) && seen.insert(t.id.clone()));
    tracks.truncate(limit);
    if tracks.is_empty() {
        return Err(String::from("YouTube Music radio returned no tracks"));
    }
    radio_cache()
        .lock()
        .unwrap()
        .insert(cache_key, (tracks.clone(), Instant::now()));
    Ok(tracks)
}

fn collect_radio_items(val: &serde_json::Value, out: &mut Vec<Track>) {
    match val {
        serde_json::Value::Object(map) => {
            if let Some(renderer) = map.get("playlistPanelVideoRenderer") {
                if let Some(track) = parse_radio_item(renderer) {
                    out.push(track);
                }
                return;
            }
            for v in map.values() {
                collect_radio_items(v, out);
            }
        }
        serde_json::Value::Array(arr) => {
            for v in arr {
                collect_radio_items(v, out);
            }
        }
        _ => {}
    }
}

// ---------------------------------------------------------------------------
// Catalog -> YouTube matching
// ---------------------------------------------------------------------------

fn catalog_key(artist: &str, title: &str, duration_ms: u32) -> String {
    format!(
        "{}|{}|{}",
        artist.trim().to_ascii_lowercase(),
        title.trim().to_ascii_lowercase(),
        duration_ms / 1000
    )
}

/// Apple's RSS chart feed reports the 30-second preview as the track duration.
/// Treat durations at or below that preview length as unknown so matching can
/// still find the real, full-length song.
pub(crate) fn effective_target_duration(duration_ms: u32) -> u32 {
    if duration_ms <= 35_000 {
        0
    } else {
        duration_ms
    }
}

pub(super) fn candidate_score(
    candidate: &Track,
    artist: &str,
    title: &str,
    duration_ms: u32,
) -> Option<i32> {
    let nt = norm_key(title);
    let na = norm_key(artist);
    let ct = norm_key(&candidate.title);
    let ca = norm_key(&candidate.artist);
    if nt.is_empty() {
        return None;
    }
    // Require the title to actually correspond. A random artist result is worse
    // than falling back to a preview.
    if !(ct == nt || ct.contains(&nt) || nt.contains(&ct)) {
        return None;
    }

    // Require positive artist similarity:
    let prim_artist = norm_key(extract_primary_artist(artist));
    let prim_cand = norm_key(extract_primary_artist(&candidate.artist));

    let artist_matched = if na.is_empty() {
        true
    } else if ca == na || ca.contains(&na) || na.contains(&ca) {
        true
    } else if !prim_artist.is_empty()
        && (ca.contains(&prim_artist)
            || prim_cand == prim_artist
            || prim_cand.contains(&prim_artist))
    {
        true
    } else if !prim_artist.is_empty() && ct.contains(&prim_artist) {
        // Video titles often include artist name like "Queen - Bohemian Rhapsody"
        true
    } else {
        false
    };

    if !artist_matched {
        return None;
    }

    let mut score = 0i32;
    if ct == nt {
        score += 100;
    } else if ct.contains(&nt) {
        score += 60;
    } else {
        score += 25;
    }
    if ca == na {
        score += 80;
    } else if ca.contains(&na) || na.contains(&ca) {
        score += 40;
    } else if !prim_artist.is_empty() && (ca.contains(&prim_artist) || prim_cand == prim_artist) {
        score += 40;
    } else {
        score += 20;
    }
    if candidate.official {
        score += 50;
    }
    if duration_ms > 0 && candidate.duration_ms > 0 {
        let diff = (candidate.duration_ms as i64 - duration_ms as i64).abs();
        if diff > 15_000 {
            return None;
        }
        score += (15 - diff / 1000) as i32;
    }
    let lower = candidate.title.to_ascii_lowercase();
    let original_lower = title.to_ascii_lowercase();
    for noise in [
        "cover",
        "karaoke",
        "8d",
        "slowed",
        "nightcore",
        "reaction",
        "instrumental",
        "remix",
        "sped up",
    ] {
        if lower.contains(noise) && !original_lower.contains(noise) {
            score -= 250;
        }
    }
    Some(score)
}

pub(super) async fn match_candidates(
    artist: &str,
    title: &str,
    duration_ms: u32,
    region: &str,
) -> Vec<Track> {
    let duration_ms = effective_target_duration(duration_ms);
    let query = format!("{} {}", artist, title);
    // Songs have cleaner metadata, while the website search catches official
    // music videos that are not present in the YouTube Music songs index.
    let (songs, videos) = tokio::join!(
        search_songs(&query, region, 12),
        search_videos(&query, region, 10)
    );
    let mut candidates = Vec::new();
    if let Ok(mut found) = songs {
        candidates.append(&mut found);
    }
    if let Ok(mut found) = videos {
        candidates.append(&mut found);
    }

    let mut seen = HashSet::new();
    let mut scored: Vec<(i32, Track)> = candidates
        .into_iter()
        .filter(|candidate| {
            candidate
                .video_id
                .as_ref()
                .map(|id| seen.insert(id.clone()))
                .unwrap_or(false)
        })
        .filter_map(|c| candidate_score(&c, artist, title, duration_ms).map(|s| (s, c)))
        .filter(|(s, _)| *s >= 80)
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored.into_iter().map(|(_, t)| t).collect()
}

/// Find the best official YouTube Music match for a catalog track.
pub async fn best_match_video(
    artist: &str,
    title: &str,
    duration_ms: u32,
    region: &str,
) -> Option<Track> {
    let duration_ms = effective_target_duration(duration_ms);
    let key = catalog_key(artist, title, duration_ms);
    if let Some((video_id, at)) = {
        let m = match_cache().lock().unwrap();
        m.get(&key).cloned()
    } {
        if at.elapsed() < MATCH_TTL {
            return Some(Track {
                id: format!("youtube:{video_id}"),
                title: title.to_string(),
                artist: artist.to_string(),
                album: None,
                duration_ms,
                cover_url: None,
                stream_url: None,
                source: String::from("youtube"),
                video_id: Some(video_id),
                official: true,
                kind: String::from("song"),
                views: None,
            });
        }
    }

    // Phase 4: Search `search_songs` (SONGS_PARAMS) first with cleaned title + primary artist
    // so RDAMVM{video_id} seeds from YouTube Music's canonical ATV node.
    let clean_t = clean_catalog_title(title);
    let prim_a = extract_primary_artist(artist);
    let atv_query = format!("{} {}", prim_a, clean_t);
    if let Ok(songs) = search_songs(&atv_query, region, 10).await {
        let mut scored: Vec<(i32, Track)> = songs
            .into_iter()
            .filter_map(|c| candidate_score(&c, artist, title, duration_ms).map(|s| (s, c)))
            .filter(|(s, _)| *s >= 80)
            .collect();
        scored.sort_by(|a, b| b.0.cmp(&a.0));
        if let Some((_, best)) = scored.into_iter().next() {
            if let Some(vid) = best.video_id.clone() {
                match_cache()
                    .lock()
                    .unwrap()
                    .insert(key, (vid, Instant::now()));
            }
            return Some(best);
        }
    }

    let candidates = match_candidates(artist, title, duration_ms, region).await;
    let best = candidates.into_iter().next()?;
    if let Some(vid) = best.video_id.clone() {
        match_cache()
            .lock()
            .unwrap()
            .insert(key, (vid, Instant::now()));
    }
    Some(best)
}

// ---------------------------------------------------------------------------
// Stream resolution
// ---------------------------------------------------------------------------

/// Select the best direct audio format returned by the player endpoint.
/// Both WebM/Opus (160kbps itag=251) and MP4/AAC (128-256kbps itag=140/141) are first-class
/// compatible formats on WebView2/HTML5 Audio.
/// Candidates are ranked by bitrate tier (>= 120kbps first) and actual bitrate, avoiding
/// picking 48kbps AAC itag=139 over 160kbps Opus.
pub fn choose_direct_audio(
    root: &serde_json::Value,
    max_bitrate: Option<i64>,
) -> Option<(String, String, Option<i64>)> {
    let mut best: Option<(u8, u8, i64, String, String, Option<i64>)> = None;
    for key in ["adaptiveFormats", "formats"] {
        let Some(formats) = root
            .pointer(&format!("/streamingData/{key}"))
            .and_then(|v| v.as_array())
        else {
            continue;
        };
        for format in formats {
            let mime = format
                .get("mimeType")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            if !mime.to_ascii_lowercase().starts_with("audio/") {
                continue;
            }
            let Some(url) = format.get("url").and_then(|v| v.as_str()) else {
                continue;
            };
            if !url.starts_with("http") {
                continue;
            }
            let mime_lower = mime.to_ascii_lowercase();
            let is_opus_or_webm = mime_lower.contains("opus") || mime_lower.contains("webm");
            let is_mp4_or_aac = mime_lower.contains("mp4")
                || mime_lower.contains("m4a")
                || mime_lower.contains("aac");
            let compatible: u8 = if is_opus_or_webm || is_mp4_or_aac {
                2
            } else {
                1
            };

            let bitrate_opt = format.get("bitrate").and_then(|v| v.as_i64());
            let bitrate = bitrate_opt.unwrap_or(0);
            if let Some(cap) = max_bitrate {
                if bitrate > cap {
                    continue;
                }
            }

            // Bitrate tier: >= 120kbps (128kbps AAC / 160kbps Opus) first, then lower, then unknown
            let tier: u8 = if bitrate >= 120_000 {
                2
            } else if bitrate > 0 {
                1
            } else {
                0
            };

            let better = match &best {
                None => true,
                Some((b_comp, b_tier, b_br, _, _, _)) => {
                    if compatible != *b_comp {
                        compatible > *b_comp
                    } else if tier != *b_tier {
                        tier > *b_tier
                    } else {
                        bitrate > *b_br
                    }
                }
            };

            if better {
                best = Some((
                    compatible,
                    tier,
                    bitrate,
                    url.to_string(),
                    mime.to_string(),
                    bitrate_opt,
                ));
            }
        }
    }
    best.map(|(_, _, _, url, mime, bitrate)| (url, mime, bitrate))
}
