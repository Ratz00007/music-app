use std::collections::HashMap;

use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------
// Shared model (mirrored in src/lib/api.ts)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artist: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    pub duration_ms: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream_url: Option<String>,
    pub source: String,
    /// The YouTube video id when this track is (or can be matched to) YouTube.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_id: Option<String>,
    /// True for official releases (art tracks, Topic/VEVO channels, catalog rows).
    #[serde(default)]
    pub official: bool,
    /// "song" for audio tracks, "video" for real youtube.com video results.
    #[serde(default = "default_kind")]
    pub kind: String,
    /// View count for YouTube video results.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub views: Option<u64>,
}

fn default_kind() -> String {
    String::from("song")
}

// ---------------------------------------------------------------------------
// Metadata normalization
// ---------------------------------------------------------------------------

/// Decode the HTML entities YouTube returns inside JSON strings.
pub(crate) fn decode_entities(s: &str) -> String {
    let mut out = s.to_string();
    // Two passes so nested entities such as `&amp;#39;` resolve too.
    for _ in 0..2 {
        out = out
            .replace("&#39;", "'")
            .replace("&#x27;", "'")
            .replace("&apos;", "'")
            .replace("&quot;", "\"")
            .replace("&#x2F;", "/")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&nbsp;", " ")
            .replace("&amp;", "&");
    }
    out
}

pub(crate) fn strip_noise_suffixes(s: &str) -> String {
    let noise = [
        "(official music video)",
        "[official music video]",
        "(official video)",
        "[official video]",
        "(official audio)",
        "[official audio]",
        "(official lyric video)",
        "[official lyric video]",
        "(lyric video)",
        "[lyric video]",
        "(lyrics)",
        "[lyrics]",
        "(visualizer)",
        "[visualizer]",
        "(official visualizer)",
        "[official visualizer]",
        "(hd)",
        "[hd]",
        "(4k)",
        "[4k]",
        "(hq)",
        "[hq]",
        "(explicit)",
        "[explicit]",
    ];
    let mut out = decode_entities(s).trim().to_string();
    let mut lower = out.to_ascii_lowercase();
    for tag in noise {
        if let Some(idx) = lower.find(tag) {
            out.replace_range(idx..idx + tag.len(), "");
            lower = out.to_ascii_lowercase();
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Clean catalog title by stripping `(feat. ...)`, `[From ...]`, `- Single`, etc.
pub(crate) fn clean_catalog_title(s: &str) -> String {
    let out = decode_entities(s).trim().to_string();

    let bracket_prefixes = [
        "feat.", "feat ", "ft.", "ft ", "with ", "from ", "remastered", "remaster", "deluxe", "live", "bonus track"
    ];

    let mut cleaned = String::new();
    let mut in_paren: Option<char> = None;
    let mut current_block = String::new();

    for ch in out.chars() {
        match ch {
            '(' => {
                in_paren = Some(')');
                current_block.clear();
            }
            '[' => {
                in_paren = Some(']');
                current_block.clear();
            }
            ')' if in_paren == Some(')') => {
                let block_lower = current_block.trim().to_ascii_lowercase();
                let is_noise = bracket_prefixes.iter().any(|p| block_lower.starts_with(p));
                if !is_noise {
                    cleaned.push('(');
                    cleaned.push_str(&current_block);
                    cleaned.push(')');
                }
                in_paren = None;
                current_block.clear();
            }
            ']' if in_paren == Some(']') => {
                let block_lower = current_block.trim().to_ascii_lowercase();
                let is_noise = bracket_prefixes.iter().any(|p| block_lower.starts_with(p));
                if !is_noise {
                    cleaned.push('[');
                    cleaned.push_str(&current_block);
                    cleaned.push(']');
                }
                in_paren = None;
                current_block.clear();
            }
            _ => {
                if in_paren.is_some() {
                    current_block.push(ch);
                } else {
                    cleaned.push(ch);
                }
            }
        }
    }
    if let Some(open) = in_paren {
        cleaned.push(if open == ')' { '(' } else { '[' });
        cleaned.push_str(&current_block);
    }

    let mut out = cleaned;

    let hyphen_suffixes = [
        "- single",
        "- ep",
        "- remastered",
        "- remaster",
        "- from ",
        "– single",
        "– ep",
        "– remastered",
        "– remaster",
        "– from ",
    ];
    let lower = out.to_ascii_lowercase();
    for suffix in hyphen_suffixes {
        if let Some(idx) = lower.find(suffix) {
            out.truncate(idx);
            break;
        }
    }

    out.split_whitespace().collect::<Vec<_>>().join(" ").trim_end_matches('-').trim().to_string()
}

/// Extract the primary artist name from a multi-artist string.
pub(crate) fn extract_primary_artist(artist: &str) -> &str {
    let lower = artist.to_ascii_lowercase();
    let split_tokens = [
        ",", " & ", " and ", " feat.", " feat ", " ft.", " ft ", " with ", " vs. ", " vs ", " x ", " / ", ";"
    ];
    let mut end = artist.len();
    for token in split_tokens {
        if let Some(pos) = lower.find(token) {
            if pos < end {
                end = pos;
            }
        }
    }
    let prim = artist[..end].trim();
    if prim.is_empty() {
        artist.trim()
    } else {
        prim
    }
}

/// Split a raw YouTube `Channel — Title` into artist/title, but only when the
/// channel (or query context) actually supports the split. Structured YouTube
/// Music rows never go through this function.
pub(crate) fn clean_youtube_metadata(channel: &str, raw_title: &str) -> (String, String) {
    let channel = decode_entities(channel);
    let channel = channel.trim();
    let mut artist = channel
        .trim_end_matches(" - Topic")
        .trim_end_matches("VEVO")
        .trim()
        .to_string();
    let cleaned_title = strip_noise_suffixes(raw_title);
    let generic = artist.is_empty()
        || artist.eq_ignore_ascii_case("youtube")
        || artist.eq_ignore_ascii_case("youtube music")
        || artist.eq_ignore_ascii_case("topic");

    if let Some((lhs, rhs)) = cleaned_title.split_once(" - ") {
        let l = lhs.trim();
        let r = rhs.trim();
        if !l.is_empty() && !r.is_empty() && (generic || norm_key(l) == norm_key(&artist)) {
            if generic {
                artist = l.to_string();
            }
            return (artist, r.to_string());
        }
    }
    if artist.is_empty() {
        artist = String::from("YouTube Music");
    }
    (artist, cleaned_title)
}

pub(crate) fn norm_key(s: &str) -> String {
    let cleaned = strip_noise_suffixes(s);
    cleaned
        .chars()
        .filter(|c| c.is_alphanumeric() || c.is_whitespace())
        .flat_map(|c| c.to_lowercase())
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

// ---------------------------------------------------------------------------
// Deduplication and ranking
// ---------------------------------------------------------------------------

/// Identity key: kind + canonical artist/title. Duration is compared with a
/// ±4s tolerance rather than a fixed bucket, because a boundary would otherwise
/// split two copies of the same recording that are only 3 seconds apart.
fn identity_key(t: &Track) -> String {
    let kind = if t.kind == "video" { "video" } else { "song" };
    format!("{kind}|{}|{}", norm_key(&t.artist), norm_key(&t.title))
}

fn durations_match(a: &Track, b: &Track) -> bool {
    a.duration_ms == 0 || b.duration_ms == 0 || a.duration_ms.abs_diff(b.duration_ms) <= 4_000
}

/// Fill missing metadata from a duplicate row without changing its position.
fn merge_meta(into: &mut Track, from: Track) {
    if into.album.is_none() {
        into.album = from.album;
    }
    if into.cover_url.is_none() {
        into.cover_url = from.cover_url;
    }
    if into.duration_ms == 0 {
        into.duration_ms = from.duration_ms;
    }
    if into.video_id.is_none() {
        into.video_id = from.video_id;
    }
    if into.views.is_none() {
        into.views = from.views;
    }
    into.official = into.official || from.official;
}

/// Merge per-source groups in order, preserving YouTube's native ranking.
pub(crate) fn merge_groups(groups: Vec<(String, Vec<Track>)>) -> Vec<Track> {
    let mut index: HashMap<String, Vec<usize>> = HashMap::new();
    let mut out: Vec<Track> = Vec::new();
    for (_, group) in groups {
        for track in group {
            let key = identity_key(&track);
            let existing = index.get(&key).and_then(|slots| {
                slots
                    .iter()
                    .copied()
                    .find(|&i| durations_match(&out[i], &track))
            });
            if let Some(i) = existing {
                merge_meta(&mut out[i], track);
            } else {
                index.entry(key).or_default().push(out.len());
                out.push(track);
            }
        }
    }
    out
}

/// Preserve input order (chart order, YouTube order) and remove duplicates.
pub(crate) fn rank_and_dedupe_tracks(tracks: Vec<Track>, _query: &str) -> Vec<Track> {
    let mut out: Vec<Track> = Vec::new();
    for t in tracks {
        let existing = out
            .iter()
            .position(|x| identity_key(x) == identity_key(&t) && durations_match(x, &t));
        if let Some(i) = existing {
            merge_meta(&mut out[i], t);
        } else {
            out.push(t);
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Pure YouTube response helpers
// ---------------------------------------------------------------------------

/// Parse a `text` object (`simpleText` or `runs[]`).
pub(crate) fn text_of(val: &serde_json::Value) -> Option<String> {
    if let Some(s) = val.as_str() {
        let s = s.trim();
        if !s.is_empty() {
            return Some(decode_entities(s));
        }
    }
    if let Some(s) = val.get("simpleText").and_then(|v| v.as_str()) {
        let s = s.trim();
        if !s.is_empty() {
            return Some(decode_entities(s));
        }
    }
    if let Some(runs) = val.get("runs").and_then(|v| v.as_array()) {
        let mut out = String::new();
        for run in runs {
            if let Some(t) = run.get("text").and_then(|v| v.as_str()) {
                out.push_str(t);
            }
        }
        let out = out.trim();
        if !out.is_empty() {
            return Some(decode_entities(out));
        }
    }
    None
}

pub(crate) fn thumb_of(val: &serde_json::Value) -> Option<String> {
    val.get("thumbnail")
        .and_then(|t| t.get("thumbnails"))
        .and_then(|t| t.as_array())
        .and_then(|arr| arr.last())
        .and_then(|img| img.get("url"))
        .and_then(|u| u.as_str())
        .filter(|u| !u.is_empty())
        .map(|u| {
            u.replace("=w120-h120", "=w544-h544")
                .replace("=w60-h60", "=w544-h544")
        })
}

pub(crate) fn contains_key_value(val: &serde_json::Value, key: &str, needle: &str) -> bool {
    match val {
        serde_json::Value::Object(map) => {
            if let Some(v) = map.get(key).and_then(|v| v.as_str()) {
                if v.eq_ignore_ascii_case(needle) {
                    return true;
                }
            }
            map.values().any(|v| contains_key_value(v, key, needle))
        }
        serde_json::Value::Array(arr) => arr.iter().any(|v| contains_key_value(v, key, needle)),
        _ => false,
    }
}

pub(crate) fn parse_mm_ss(s: &str) -> Option<u32> {
    let parts: Vec<&str> = s.trim().split(':').collect();
    match parts.as_slice() {
        [m, sec] => {
            let mins: u32 = m.parse().ok()?;
            let secs: u32 = sec.parse().ok()?;
            Some((mins * 60 + secs) * 1000)
        }
        [h, m, sec] => {
            let hrs: u32 = h.parse().ok()?;
            let mins: u32 = m.parse().ok()?;
            let secs: u32 = sec.parse().ok()?;
            Some((hrs * 3600 + mins * 60 + secs) * 1000)
        }
        _ => None,
    }
}

pub(crate) fn parse_radio_item(r: &serde_json::Value) -> Option<Track> {
    let video_id = r.get("videoId")?.as_str()?;
    let title = text_of(r.get("title")?)?;
    let lower_title = title.to_ascii_lowercase();

    // Reject titles containing junk / unwanted variations
    let junk_keywords = [
        "slowed",
        "reverb",
        "nightcore",
        "8d",
        "karaoke",
        "instrumental",
        "full album",
        "playlist",
        "mix",
    ];
    for kw in junk_keywords {
        if lower_title.contains(kw) {
            return None;
        }
    }

    let duration_ms = r
        .get("lengthText")
        .and_then(text_of)
        .and_then(|s| parse_mm_ss(&s))
        .unwrap_or(0);

    // Reject < 60s or > 570s tracks
    if duration_ms > 0 && (duration_ms < 60_000 || duration_ms > 570_000) {
        return None;
    }

    // Inspect musicVideoType (MUSIC_VIDEO_TYPE_ATV / OMV) and reject UGC/unverified videos
    let mvt = music_video_type(r);
    if let Some(ref mvt_str) = mvt {
        if mvt_str.contains("UGC") {
            return None;
        }
    }

    let artist = r
        .get("shortBylineText")
        .and_then(text_of)
        .or_else(|| r.get("longBylineText").and_then(text_of))
        .unwrap_or_else(|| String::from("YouTube Music"));
    let artist = artist
        .trim_end_matches(" - Topic")
        .trim_end_matches("VEVO")
        .trim()
        .to_string();

    let cover_url = thumb_of(r);

    let is_atv_or_omv = mvt.as_deref() == Some("MUSIC_VIDEO_TYPE_ATV")
        || mvt.as_deref() == Some("MUSIC_VIDEO_TYPE_OMV")
        || mvt.as_deref() == Some("MUSIC_VIDEO_TYPE_OFFICIAL_SOURCE_MUSIC_VIDEO");

    let official = is_atv_or_omv
        || artist.to_ascii_lowercase().ends_with("vevo")
        || lower_title.contains("official")
        || contains_key_value(r, "style", "BADGE_STYLE_TYPE_VERIFIED")
        || r.get("badges").is_some();

    Some(Track {
        id: format!("youtube:{video_id}"),
        title,
        artist,
        album: None,
        duration_ms,
        cover_url,
        stream_url: None,
        source: String::from("youtube"),
        video_id: Some(video_id.to_string()),
        official,
        kind: String::from("song"),
        views: None,
    })
}

fn music_video_type(val: &serde_json::Value) -> Option<String> {
    match val {
        serde_json::Value::Object(map) => {
            if let Some(v) = map.get("musicVideoType").and_then(|v| v.as_str()) {
                return Some(v.to_string());
            }
            map.values().find_map(music_video_type)
        }
        serde_json::Value::Array(arr) => arr.iter().find_map(music_video_type),
        _ => None,
    }
}

pub(crate) fn parse_count(raw: &str) -> Option<u64> {
    let cleaned = raw.replace(',', "").replace('\u{202f}', " ");
    let token = cleaned.split_whitespace().next()?;
    if token.is_empty() {
        return None;
    }
    let (number, mult) =
        if let Some(n) = token.strip_suffix('K').or_else(|| token.strip_suffix('k')) {
            (n, 1_000f64)
        } else if let Some(n) = token.strip_suffix('M').or_else(|| token.strip_suffix('m')) {
            (n, 1_000_000f64)
        } else if let Some(n) = token.strip_suffix('B').or_else(|| token.strip_suffix('b')) {
            (n, 1_000_000_000f64)
        } else {
            (token, 1f64)
        };
    number
        .parse::<f64>()
        .ok()
        .map(|n| (n * mult).round() as u64)
}

/// Parse a structured YouTube Music `musicResponsiveListItemRenderer`.
/// Structured rows already carry artist/title fields, so they are deliberately
/// never passed through `clean_youtube_metadata`.
pub(crate) fn parse_music_item(r: &serde_json::Value) -> Option<Track> {
    let video_id = r
        .get("playlistItemData")
        .and_then(|p| p.get("videoId"))
        .and_then(|v| v.as_str())
        .or_else(|| {
            r.get("overlay")
                .and_then(|o| o.get("musicItemThumbnailOverlayRenderer"))
                .and_then(|m| m.get("content"))
                .and_then(|c| c.get("musicPlayButtonRenderer"))
                .and_then(|p| p.get("playNavigationEndpoint"))
                .and_then(|n| n.get("watchEndpoint"))
                .and_then(|w| w.get("videoId"))
                .and_then(|v| v.as_str())
        })?;

    let cols = r.get("flexColumns")?.as_array()?;
    let title = cols
        .first()?
        .get("musicResponsiveListItemFlexColumnRenderer")?
        .get("text")
        .and_then(text_of)?;
    if title.is_empty() {
        return None;
    }

    let mut parts: Vec<String> = Vec::new();
    if let Some(runs) = cols
        .get(1)
        .and_then(|c| c.get("musicResponsiveListItemFlexColumnRenderer"))
        .and_then(|f| f.get("text"))
        .and_then(|t| t.get("runs"))
        .and_then(|runs| runs.as_array())
    {
        let mut current = String::new();
        for run in runs {
            let txt = run.get("text").and_then(|t| t.as_str()).unwrap_or("");
            if txt.contains('•') || txt.trim() == "·" {
                let trimmed = current.trim().to_string();
                if !trimmed.is_empty() {
                    parts.push(trimmed);
                }
                current.clear();
            } else {
                current.push_str(txt);
            }
        }
        let trimmed = current.trim().to_string();
        if !trimmed.is_empty() {
            parts.push(trimmed);
        }
    }

    let mut duration_ms = 0u32;
    if let Some(last) = parts.last() {
        if let Some(ms) = parse_mm_ss(last) {
            duration_ms = ms;
            parts.pop();
        }
    }
    if parts
        .first()
        .map(|p| p.eq_ignore_ascii_case("song") || p.eq_ignore_ascii_case("video"))
        .unwrap_or(false)
    {
        parts.remove(0);
    }

    let artist = parts
        .first()
        .cloned()
        .unwrap_or_else(|| String::from("YouTube Music"));
    let album = parts.get(1).cloned();

    let views = cols
        .get(2)
        .and_then(|c| c.get("musicResponsiveListItemFlexColumnRenderer"))
        .and_then(|f| f.get("text"))
        .and_then(text_of)
        .and_then(|s| parse_count(&s));

    let video_type = music_video_type(r);
    // The Songs filter returns ATV (art tracks) and occasionally OMV. Both are
    // official; UGC should never be treated as an official release.
    let official = !matches!(
        video_type.as_deref(),
        Some("MUSIC_VIDEO_TYPE_UGC") | Some("MUSIC_VIDEO_TYPE_PRIVATELY_OWNED_TRACK")
    );
    let kind = if video_type.as_deref() == Some("MUSIC_VIDEO_TYPE_OMV") {
        "video"
    } else {
        "song"
    };

    let cover_url = r
        .get("thumbnail")
        .and_then(|t| t.get("musicThumbnailRenderer"))
        .and_then(thumb_of);

    Some(Track {
        id: format!("youtube:{video_id}"),
        title,
        artist,
        album,
        duration_ms,
        cover_url,
        stream_url: None,
        source: String::from("youtube"),
        video_id: Some(video_id.to_string()),
        official,
        kind: String::from(kind),
        views,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(title: &str, artist: &str, source: &str, kind: &str, duration_ms: u32) -> Track {
        Track {
            id: format!("{}:{}", source, title),
            title: title.to_string(),
            artist: artist.to_string(),
            album: None,
            duration_ms,
            cover_url: None,
            stream_url: None,
            source: source.to_string(),
            video_id: None,
            official: source == "youtube",
            kind: kind.to_string(),
            views: None,
        }
    }

    #[test]
    fn hyphenated_title_is_not_swapped() {
        let (artist, title) =
            clean_youtube_metadata("Daft Punk", "Daft Punk - One More Time (Official Video)");
        assert_eq!(artist, "Daft Punk");
        assert_eq!(title, "One More Time");
    }

    #[test]
    fn jay_z_hyphenated_title_is_split_using_the_topic_channel() {
        let (artist, title) = clean_youtube_metadata("Jay-Z - Topic", "Jay-Z - 99 Problems");
        assert_eq!(artist, "Jay-Z");
        assert_eq!(title, "99 Problems");
    }

    #[test]
    fn simon_and_garfunkel_hyphenated_title_is_split() {
        let (artist, title) =
            clean_youtube_metadata("Simon & Garfunkel - Topic", "Simon & Garfunkel - The Boxer");
        assert_eq!(artist, "Simon & Garfunkel");
        assert_eq!(title, "The Boxer");
    }

    #[test]
    fn raw_video_title_is_split_only_when_channel_supports_it() {
        let (artist, title) = clean_youtube_metadata("YouTube", "Jay-Z - 99 Problems");
        assert_eq!(artist, "Jay-Z");
        assert_eq!(title, "99 Problems");

        let (artist, title) = clean_youtube_metadata("Some Channel", "Jay-Z - 99 Problems");
        assert_eq!(artist, "Some Channel");
        assert_eq!(title, "Jay-Z - 99 Problems");
    }

    #[test]
    fn live_remaster_and_feat_are_preserved() {
        assert_eq!(
            clean_youtube_metadata("Daft Punk", "One More Time - Live").1,
            "One More Time - Live"
        );
        assert_eq!(
            strip_noise_suffixes("Starboy (Remastered 2016)"),
            "Starboy (Remastered 2016)"
        );
        assert_eq!(
            clean_youtube_metadata("The Weeknd", "Starboy (feat. Daft Punk)").1,
            "Starboy (feat. Daft Punk)"
        );
    }

    #[test]
    fn raw_video_title_decodes_entities_without_splitting() {
        let (artist, title) = clean_youtube_metadata("Some Channel", "Rock &amp; Roll - Live");
        assert_eq!(artist, "Some Channel");
        assert_eq!(title, "Rock & Roll - Live");
    }

    #[test]
    fn channel_that_is_not_the_prefix_keeps_the_title_intact() {
        let (artist, title) = clean_youtube_metadata("Daft Punk", "One More Time - Live");
        assert_eq!(artist, "Daft Punk");
        assert_eq!(title, "One More Time - Live");
    }

    #[test]
    fn topic_channel_strips_suffix() {
        let (artist, title) = clean_youtube_metadata("The Weeknd - Topic", "Starboy");
        assert_eq!(artist, "The Weeknd");
        assert_eq!(title, "Starboy");
    }

    #[test]
    fn decodes_html_entities() {
        assert_eq!(
            decode_entities("Rock &amp; Roll &#39;90s"),
            "Rock & Roll '90s"
        );
    }

    #[test]
    fn dedupe_preserves_first_seen_order() {
        let a = track("Starboy", "The Weeknd", "youtube", "song", 230_000);
        let b = track("starboy", "The Weeknd", "deezer", "song", 231_000);
        let c = track("One More Time", "Daft Punk", "youtube", "song", 320_000);
        let out = rank_and_dedupe_tracks(vec![a, b, c], "");
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].title, "Starboy");
        assert_eq!(out[0].source, "youtube");
        assert_eq!(out[1].title, "One More Time");
    }

    #[test]
    fn dedupe_uses_the_four_second_duration_tolerance() {
        let a = track("Starboy", "The Weeknd", "youtube", "song", 230_000);
        let b = track("Starboy", "The Weeknd", "deezer", "song", 233_000);
        let c = track("Starboy", "The Weeknd", "deezer", "song", 240_000);
        let out = rank_and_dedupe_tracks(vec![a, b, c], "");
        assert_eq!(
            out.len(),
            2,
            "±4s should merge; a 10s difference should not"
        );

        let exact = track("Starboy", "The Weeknd", "deezer", "song", 234_000);
        let just_outside = track("Starboy", "The Weeknd", "deezer", "song", 234_001);
        let out = rank_and_dedupe_tracks(
            vec![
                track("Starboy", "The Weeknd", "youtube", "song", 230_000),
                exact,
                just_outside,
            ],
            "",
        );
        assert_eq!(out.len(), 2, "exactly 4s merges; 4.001s must stay distinct");
    }

    #[test]
    fn dedupe_requires_same_canonical_artist_and_base_title() {
        let a = track("Starboy", "The Weeknd", "youtube", "song", 230_000);
        let same_title_other_artist = track("Starboy", "Daft Punk", "deezer", "song", 230_000);
        let same_artist_other_title =
            track("Blinding Lights", "The Weeknd", "deezer", "song", 200_000);
        let out = rank_and_dedupe_tracks(
            vec![a, same_title_other_artist, same_artist_other_title],
            "",
        );
        assert_eq!(out.len(), 3);
        assert_eq!(out[0].artist, "The Weeknd");
        assert_eq!(out[1].artist, "Daft Punk");
        assert_eq!(out[2].title, "Blinding Lights");
    }

    #[test]
    fn parses_abbreviated_counts() {
        assert_eq!(parse_count("4.1B plays"), Some(4_100_000_000));
        assert_eq!(parse_count("623,157,280 views"), Some(623_157_280));
        assert_eq!(parse_count("1.2M views"), Some(1_200_000));
        assert_eq!(parse_count("No views"), None);
    }

    #[test]
    fn parses_an_art_track() {
        let value = serde_json::json!({
            "playlistItemData": { "videoId": "xyz" },
            "flexColumns": [
                { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Starboy" }] } } },
                { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [
                    { "text": "The Weeknd" },
                    { "text": " • " },
                    { "text": "Starboy" },
                    { "text": " • " },
                    { "text": "3:51" }
                ] } } },
                { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "4.1B plays" }] } } }
            ],
            "musicVideoType": "MUSIC_VIDEO_TYPE_ATV",
            "thumbnail": { "musicThumbnailRenderer": { "thumbnail": { "thumbnails": [
                { "url": "https://example.com/cover=w120-h120" }
            ] } } }
        });
        let track = parse_music_item(&value).expect("song parse");
        assert_eq!(track.artist, "The Weeknd");
        assert_eq!(track.album.as_deref(), Some("Starboy"));
        assert_eq!(track.duration_ms, 231_000);
        assert_eq!(track.views, Some(4_100_000_000));
        assert!(track.official);
        assert_eq!(track.kind, "song");
        assert_eq!(
            track.cover_url.as_deref(),
            Some("https://example.com/cover=w544-h544")
        );
    }

    #[test]
    fn structured_youtube_music_row_does_not_split_the_title() {
        let value = serde_json::json!({
            "playlistItemData": { "videoId": "live1" },
            "flexColumns": [
                { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "One More Time - Live" }] } } },
                { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [
                    { "text": "Daft Punk" },
                    { "text": " • " },
                    { "text": "Discovery" },
                    { "text": " • " },
                    { "text": "5:20" }
                ] } } },
                { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "1.2B plays" }] } } }
            ],
            "musicVideoType": "MUSIC_VIDEO_TYPE_ATV"
        });
        let track = parse_music_item(&value).expect("structured song parse");
        assert_eq!(track.artist, "Daft Punk");
        assert_eq!(track.title, "One More Time - Live");
        assert_eq!(track.album.as_deref(), Some("Discovery"));
    }

    #[test]
    fn audio_and_video_are_not_collapsed() {
        let song = track("Starboy", "The Weeknd", "youtube", "song", 230_000);
        let video = track("Starboy", "The Weeknd", "youtube", "video", 230_000);
        let out = rank_and_dedupe_tracks(vec![song, video], "");
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].kind, "song");
        assert_eq!(out[1].kind, "video");
    }

    #[test]
    fn merge_fills_metadata_without_reordering() {
        let mut yt = track("Starboy", "The Weeknd", "youtube", "song", 230_000);
        yt.cover_url = None;
        let mut dz = track("Starboy", "The Weeknd", "deezer", "song", 231_000);
        dz.cover_url = Some(String::from("https://example.com/cover.jpg"));
        let out = merge_groups(vec![
            (String::from("youtube"), vec![yt]),
            (String::from("deezer"), vec![dz]),
        ]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].source, "youtube");
        assert_eq!(
            out[0].cover_url.as_deref(),
            Some("https://example.com/cover.jpg")
        );
    }

    #[test]
    fn preserves_youtube_order_with_official_rows_first() {
        let mut official_song = track("One More Time", "Daft Punk", "youtube", "song", 320_000);
        official_song.official = true;
        let mut official_video = track("One More Time", "Daft Punk", "youtube", "video", 321_000);
        official_video.official = true;
        let mut non_official_video = track(
            "One More Time (Cover)",
            "A Fan",
            "youtube",
            "video",
            322_000,
        );
        non_official_video.official = false;
        let catalog_duplicate = track("One More Time", "Daft Punk", "deezer", "song", 320_000);
        let catalog_extra = track("Homework", "Daft Punk", "deezer", "song", 320_000);

        let out = merge_groups(vec![
            (String::from("youtube_songs"), vec![official_song]),
            (
                String::from("youtube_videos"),
                vec![official_video, non_official_video],
            ),
            (
                String::from("deezer"),
                vec![catalog_duplicate, catalog_extra],
            ),
        ]);

        assert_eq!(out.len(), 4);
        assert_eq!(out[0].artist, "Daft Punk");
        assert_eq!(out[0].title, "One More Time");
        assert_eq!(out[0].kind, "song");
        assert!(out[0].official);
        assert_eq!(out[1].kind, "video");
        assert!(out[1].official);
        assert_eq!(out[2].kind, "video");
        assert!(!out[2].official);
        assert_eq!(out[3].source, "deezer");
        assert_eq!(out[3].title, "Homework");
    }

    #[test]
    fn parses_a_radio_result() {
        let value = serde_json::json!({
            "videoId": "radio1",
            "title": { "simpleText": "Blinding Lights" },
            "shortBylineText": { "runs": [{ "text": "The Weeknd - Topic" }] },
            "lengthText": { "simpleText": "3:20" },
            "thumbnail": { "thumbnails": [{ "url": "https://example.com/r.jpg" }] },
            "badges": [{ "musicInlineBadgeRenderer": {} }]
        });
        let track = parse_radio_item(&value).expect("radio parse");
        assert_eq!(track.artist, "The Weeknd");
        assert_eq!(track.duration_ms, 200_000);
        assert_eq!(track.video_id.as_deref(), Some("radio1"));
        assert!(track.official);
    }

    #[test]
    fn rejects_junk_and_duration_in_radio_item() {
        // Slowed & reverb rejected
        let val_slowed = serde_json::json!({
            "videoId": "v1",
            "title": { "simpleText": "Blinding Lights (Slowed + Reverb)" },
            "lengthText": { "simpleText": "3:20" }
        });
        assert!(parse_radio_item(&val_slowed).is_none());

        // Nightcore rejected
        let val_nc = serde_json::json!({
            "videoId": "v2",
            "title": { "simpleText": "Blinding Lights (Nightcore)" },
            "lengthText": { "simpleText": "3:00" }
        });
        assert!(parse_radio_item(&val_nc).is_none());

        // 8D audio rejected
        let val_8d = serde_json::json!({
            "videoId": "v3",
            "title": { "simpleText": "Blinding Lights 8D" },
            "lengthText": { "simpleText": "3:20" }
        });
        assert!(parse_radio_item(&val_8d).is_none());

        // Karaoke rejected
        let val_karaoke = serde_json::json!({
            "videoId": "v4",
            "title": { "simpleText": "Blinding Lights (Karaoke Instrumental)" },
            "lengthText": { "simpleText": "3:20" }
        });
        assert!(parse_radio_item(&val_karaoke).is_none());

        // Too short (< 60s) rejected
        let val_short = serde_json::json!({
            "videoId": "v5",
            "title": { "simpleText": "Blinding Lights" },
            "lengthText": { "simpleText": "0:45" }
        });
        assert!(parse_radio_item(&val_short).is_none());

        // Too long (> 570s) rejected
        let val_long = serde_json::json!({
            "videoId": "v6",
            "title": { "simpleText": "Blinding Lights" },
            "lengthText": { "simpleText": "10:15" }
        });
        assert!(parse_radio_item(&val_long).is_none());

        // UGC rejected
        let val_ugc = serde_json::json!({
            "videoId": "v7",
            "title": { "simpleText": "Blinding Lights" },
            "lengthText": { "simpleText": "3:20" },
            "musicVideoType": "MUSIC_VIDEO_TYPE_UGC"
        });
        assert!(parse_radio_item(&val_ugc).is_none());
    }

    #[test]
    fn cleans_catalog_titles_and_primary_artists() {
        assert_eq!(
            clean_catalog_title("One Dance (feat. Wizkid & Kyla) - Single"),
            "One Dance"
        );
        assert_eq!(
            clean_catalog_title("What Was I Made For? [From The Motion Picture \"Barbie\"]"),
            "What Was I Made For?"
        );
        assert_eq!(
            clean_catalog_title("In the End - Remastered 2020"),
            "In the End"
        );
        assert_eq!(extract_primary_artist("Drake feat. Wizkid"), "Drake");
        assert_eq!(extract_primary_artist("The Weeknd & Daft Punk"), "The Weeknd");
        assert_eq!(extract_primary_artist("Calvin Harris, Dua Lipa"), "Calvin Harris");
    }
}
