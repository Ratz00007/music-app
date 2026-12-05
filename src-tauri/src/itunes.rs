use serde::{Deserialize, Serialize};

use crate::{Track, client, urlencode};

/// Public DTOs for Artist and Album deep dives.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumDto {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub cover_url: Option<String>,
    pub release_year: Option<String>,
    pub track_count: Option<u32>,
    pub genre: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistDetailsDto {
    pub name: String,
    pub header_image: Option<String>,
    pub top_tracks: Vec<Track>,
    pub albums: Vec<AlbumDto>,
    pub related_artists: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumDetailsDto {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub cover_url: Option<String>,
    pub release_date: Option<String>,
    pub track_count: u32,
    pub genre: Option<String>,
    pub copyright: Option<String>,
    pub tracks: Vec<Track>,
}

/// Apple Music catalog search via the public iTunes Search API.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ItunesItem {
    track_id: Option<i64>,
    track_name: Option<String>,
    artist_name: Option<String>,
    collection_name: Option<String>,
    collection_id: Option<i64>,
    track_time_millis: Option<u64>,
    artwork_url100: Option<String>,
    preview_url: Option<String>,
    wrapper_type: Option<String>,
    primary_genre_name: Option<String>,
    release_date: Option<String>,
    track_count: Option<u32>,
    track_number: Option<u32>,
    copyright: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ItunesResponse {
    #[serde(default)]
    results: Vec<ItunesItem>,
}

fn to_track(item: ItunesItem) -> Track {
    let tid = item.track_id.unwrap_or(0);
    Track {
        id: format!("itunes:{}", tid),
        title: item.track_name.unwrap_or_default(),
        artist: item.artist_name.unwrap_or_default(),
        album: item.collection_name,
        duration_ms: item
            .track_time_millis
            .unwrap_or(0)
            .min(u32::MAX as u64) as u32,
        cover_url: item
            .artwork_url100
            .map(|url| url.replace("100x100bb", "600x600bb")),
        stream_url: item.preview_url,
        source: String::from("itunes"),
        video_id: None,
        official: true,
        kind: String::from("song"),
        views: None,
    }
}

/// Search the Apple Music catalog. Results keep Apple's relevance ordering.
pub(crate) async fn search_itunes(
    query: &str,
    region: &str,
    limit: usize,
) -> Result<Vec<Track>, String> {
    let url = format!(
        "https://itunes.apple.com/search?term={}&media=music&entity=song&limit={}&country={}",
        urlencode(query),
        limit,
        urlencode(region)
    );
    let resp = client()
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Apple Music request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Apple Music HTTP {}", resp.status()));
    }
    let payload: ItunesResponse = resp
        .json()
        .await
        .map_err(|e| format!("Apple Music invalid JSON: {e}"))?;
    Ok(payload
        .results
        .into_iter()
        .filter(|i| i.track_id.is_some() && i.track_name.is_some())
        .map(to_track)
        .collect())
}

/// Fetch complete artist profile: top songs, official discography albums, and related artists.
pub(crate) async fn fetch_artist_details(
    artist: &str,
    region: &str,
) -> Result<ArtistDetailsDto, String> {
    let clean_artist = artist.trim();
    if clean_artist.is_empty() {
        return Err("Artist name is required".to_string());
    }

    // 1. Search top songs
    let songs_url = format!(
        "https://itunes.apple.com/search?term={}&media=music&entity=song&limit=25&country={}",
        urlencode(clean_artist),
        urlencode(region)
    );

    // 2. Search albums
    let albums_url = format!(
        "https://itunes.apple.com/search?term={}&media=music&entity=album&limit=30&country={}",
        urlencode(clean_artist),
        urlencode(region)
    );

    let (songs_res, albums_res) = tokio::join!(
        async {
            client()
                .get(&songs_url)
                .send()
                .await
                .ok()?
                .json::<ItunesResponse>()
                .await
                .ok()
        },
        async {
            client()
                .get(&albums_url)
                .send()
                .await
                .ok()?
                .json::<ItunesResponse>()
                .await
                .ok()
        }
    );

    let mut top_tracks = Vec::new();
    let mut header_image = None;

    if let Some(res) = songs_res {
        for item in res.results {
            if item.track_id.is_some() && item.track_name.is_some() {
                if header_image.is_none() {
                    header_image = item
                        .artwork_url100
                        .as_ref()
                        .map(|u| u.replace("100x100bb", "600x600bb"));
                }
                top_tracks.push(to_track(item));
            }
        }
    }

    let mut albums = Vec::new();
    if let Some(res) = albums_res {
        for item in res.results {
            if let Some(cid) = item.collection_id {
                let title = item.collection_name.unwrap_or_default();
                if title.is_empty() {
                    continue;
                }
                let release_year = item
                    .release_date
                    .as_deref()
                    .and_then(|d| d.get(0..4))
                    .map(String::from);

                if header_image.is_none() {
                    header_image = item
                        .artwork_url100
                        .as_ref()
                        .map(|u| u.replace("100x100bb", "600x600bb"));
                }

                albums.push(AlbumDto {
                    id: cid.to_string(),
                    title,
                    artist: item.artist_name.unwrap_or_else(|| clean_artist.to_string()),
                    cover_url: item
                        .artwork_url100
                        .map(|u| u.replace("100x100bb", "600x600bb")),
                    release_year,
                    track_count: item.track_count,
                    genre: item.primary_genre_name,
                });
            }
        }
    }

    // Related artists (use Deezer artist graph or empty fallback)
    let related_artists = crate::search::fetch_related_artists_pub(clean_artist).await;

    Ok(ArtistDetailsDto {
        name: clean_artist.to_string(),
        header_image,
        top_tracks,
        albums,
        related_artists,
    })
}

/// Fetch complete album details with numbered tracklist.
pub(crate) async fn fetch_album_details(
    collection_id: Option<&str>,
    album_name: &str,
    artist: &str,
    region: &str,
) -> Result<AlbumDetailsDto, String> {
    let mut target_cid = collection_id
        .map(|s| s.trim().replace("itunes:", ""))
        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()));

    // If no collection ID, search by album name + artist to find it
    if target_cid.is_none() {
        let q = if artist.trim().is_empty() {
            album_name.to_string()
        } else {
            format!("{} {}", album_name.trim(), artist.trim())
        };
        let search_url = format!(
            "https://itunes.apple.com/search?term={}&media=music&entity=album&limit=5&country={}",
            urlencode(&q),
            urlencode(region)
        );
        if let Ok(resp) = client().get(&search_url).send().await {
            if let Ok(res) = resp.json::<ItunesResponse>().await {
                if let Some(first) = res.results.into_iter().find(|i| i.collection_id.is_some()) {
                    target_cid = first.collection_id.map(|id| id.to_string());
                }
            }
        }
    }

    let Some(cid) = target_cid else {
        return Err(format!("Could not find album '{album_name}'"));
    };

    let lookup_url = format!(
        "https://itunes.apple.com/lookup?id={}&entity=song&country={}",
        cid,
        urlencode(region)
    );
    let resp = client()
        .get(&lookup_url)
        .send()
        .await
        .map_err(|e| format!("Album lookup failed: {e}"))?;

    let payload: ItunesResponse = resp
        .json()
        .await
        .map_err(|e| format!("Album invalid JSON: {e}"))?;

    if payload.results.is_empty() {
        return Err("Album not found in catalog".to_string());
    }

    let mut album_meta: Option<ItunesItem> = None;
    let mut tracks = Vec::new();

    for item in payload.results {
        if item.wrapper_type.as_deref() == Some("collection") {
            album_meta = Some(item);
        } else if item.wrapper_type.as_deref() == Some("track")
            || (item.track_id.is_some() && item.track_name.is_some())
        {
            tracks.push(to_track(item));
        }
    }

    let meta = album_meta.unwrap_or_else(|| ItunesItem {
        track_id: None,
        track_name: None,
        artist_name: Some(artist.to_string()),
        collection_name: Some(album_name.to_string()),
        collection_id: cid.parse().ok(),
        track_time_millis: None,
        artwork_url100: None,
        preview_url: None,
        wrapper_type: None,
        primary_genre_name: None,
        release_date: None,
        track_count: Some(tracks.len() as u32),
        track_number: None,
        copyright: None,
    });

    let cover_url = meta
        .artwork_url100
        .or_else(|| tracks.first().and_then(|t| t.cover_url.clone()))
        .map(|u| u.replace("100x100bb", "600x600bb"));

    let track_count = meta.track_count.unwrap_or(tracks.len() as u32);

    Ok(AlbumDetailsDto {
        id: cid,
        title: meta.collection_name.unwrap_or_else(|| album_name.to_string()),
        artist: meta.artist_name.unwrap_or_else(|| artist.to_string()),
        cover_url,
        release_date: meta.release_date,
        track_count,
        genre: meta.primary_genre_name,
        copyright: meta.copyright,
        tracks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_itunes_item_id_and_cover() {
        let payload: ItunesResponse = serde_json::from_str(
            r#"{"results": [{
                "trackId": 1503261290,
                "trackName": "Kesariya",
                "artistName": "Arijit Singh",
                "collectionName": "Brahmastra",
                "trackTimeMillis": 268000,
                "artworkUrl100": "https://cdn.example.com/Artwork100x100bb.jpg",
                "previewUrl": "https://audio.example.com/preview.m4a"
            }]}"#,
        )
        .expect("minimal payload should parse");
        let track = to_track(payload.results.into_iter().next().expect("one result"));
        assert_eq!(track.id, "itunes:1503261290");
        assert_eq!(
            track.cover_url.as_deref(),
            Some("https://cdn.example.com/Artwork600x600bb.jpg")
        );
        assert_eq!(track.title, "Kesariya");
        assert_eq!(track.artist, "Arijit Singh");
        assert_eq!(track.duration_ms, 268000);
        assert_eq!(track.source, "itunes");
        assert!(track.official);
        assert_eq!(track.kind, "song");
    }

    #[test]
    fn missing_results_defaults_to_empty() {
        let payload: ItunesResponse =
            serde_json::from_str(r#"{"resultCount": 0}"#).expect("empty payload should parse");
        assert!(payload.results.is_empty());
    }
}
