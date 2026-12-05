use super::search::match_candidates;
use super::tools::yt_dlp_exe;
use super::*;

async fn innertube_player_once(
    video_id: &str,
    client_name: &str,
    client_version: &str,
    user_agent: &str,
    extra_context: serde_json::Value,
    max_bitrate: Option<i64>,
) -> Result<(String, String, Option<i64>), String> {
    let mut client_context = serde_json::Map::new();
    client_context.insert(
        String::from("clientName"),
        serde_json::Value::String(client_name.to_string()),
    );
    client_context.insert(
        String::from("clientVersion"),
        serde_json::Value::String(client_version.to_string()),
    );
    client_context.insert(
        String::from("hl"),
        serde_json::Value::String(String::from("en")),
    );
    client_context.insert(
        String::from("gl"),
        serde_json::Value::String(String::from("IE")),
    );
    if let Some(extra) = extra_context.as_object() {
        client_context.extend(extra.clone());
    }

    let body = serde_json::json!({
        "context": { "client": client_context },
        "videoId": video_id,
        "contentCheckOk": true,
        "racyCheckOk": true
    });
    let resp = client()
        .post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .header("User-Agent", user_agent)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("{client_name} player request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("{client_name} player HTTP {}", resp.status()));
    }
    let root = resp
        .json::<serde_json::Value>()
        .await
        .map_err(|e| format!("{client_name} player returned invalid JSON: {e}"))?;
    let playability = root
        .pointer("/playabilityStatus/status")
        .and_then(|v| v.as_str())
        .unwrap_or("UNKNOWN");
    if playability != "OK" {
        let reason = root
            .pointer("/playabilityStatus/reason")
            .and_then(|v| v.as_str())
            .unwrap_or("no audio formats");
        return Err(format!("{client_name}: {playability} — {reason}"));
    }
    choose_direct_audio(&root, max_bitrate)
        .ok_or_else(|| format!("{client_name}: player returned no direct audio stream"))
}

/// Resolve a direct audio URL from YouTube's own player API. Android and iOS
/// clients are tried because YouTube can challenge one client independently of
/// the other. No external process is involved on the normal path.
pub(super) async fn resolve_innertube_stream(
    video_id: &str,
    max_bitrate: Option<i64>,
) -> Result<ResolvedStream, String> {
    // Race the two player clients so a slow or challenged client does not add
    // latency to the other. Both requests run concurrently; the first client
    // whose stream passes the reachability probe wins.
    let (android_result, ios_result) = tokio::join!(
        innertube_player_once(
            video_id,
            "ANDROID",
            ANDROID_CLIENT_VERSION,
            ANDROID_USER_AGENT,
            serde_json::json!({
                "androidSdkVersion": 34,
                "osName": "Android",
                "osVersion": "14"
            }),
            max_bitrate,
        ),
        innertube_player_once(
            video_id,
            "IOS",
            IOS_CLIENT_VERSION,
            IOS_USER_AGENT,
            serde_json::json!({
                "deviceMake": "Apple",
                "deviceModel": "iPhone16,2",
                "osName": "iPhone",
                "osVersion": "18.3.2.22D82"
            }),
            max_bitrate,
        ),
    );

    let mut errors = Vec::new();
    // True when a client returned a direct audio URL that the probe rejected.
    // That is the only evidence we have of a genuinely preview-only response;
    // a single probe failure must not be treated as preview-only because the
    // probe can also fail transiently (network, googlevideo hiccup).
    let mut exposed_stream = false;
    for (name, result) in [("ANDROID", android_result), ("IOS", ios_result)] {
        match result {
            Ok((url, mime_type, bitrate)) => {
                exposed_stream = true;
                if stream_proxy::is_stream_reachable(&url).await {
                    return Ok(ResolvedStream {
                        url,
                        mime_type,
                        bitrate,
                        via: String::from("innertube"),
                    });
                }
                // Probe failed for this client. Try the remaining client before
                // concluding the response is preview-only.
                errors.push(format!(
                    "{name}: player stream failed the reachability probe"
                ));
            }
            Err(error) => errors.push(error),
        }
    }

    if exposed_stream {
        // Every client exposed a stream but none passed the probe: the player
        // response is genuinely preview-only, so let the caller apply the
        // short Innertube cooldown.
        return Err(String::from(
            "YouTube's player exposed only a preview stream",
        ));
    }
    Err(format!(
        "YouTube's player returned no direct audio ({})",
        errors.join("; ")
    ))
}

/// Try one Piped instance with a short timeout: pick the highest-bitrate audio stream.
async fn try_instance(
    base: &str,
    video_id: &str,
    max_bitrate: Option<i64>,
) -> Result<(String, String, Option<i64>), String> {
    let url = format!("{}/streams/{video_id}", base.trim_end_matches('/'));
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct AudioStream {
        url: String,
        #[serde(default)]
        mime_type: Option<String>,
        #[serde(default)]
        format: Option<String>,
        #[serde(default)]
        bitrate: Option<i64>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Resp {
        #[serde(default)]
        audio_streams: Vec<AudioStream>,
    }
    let resp = client()
        .get(&url)
        .timeout(Duration::from_secs(3))
        .send()
        .await
        .map_err(|e| format!("piped request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {} from {base}", resp.status()));
    }
    let parsed: Resp = resp
        .json()
        .await
        .map_err(|e| format!("bad piped JSON: {e}"))?;

    let mut best: Option<(i64, String, String, Option<i64>)> = None;
    for a in parsed.audio_streams {
        if a.url.trim().is_empty() {
            continue;
        }
        let mime = a.mime_type.unwrap_or_default();
        let fmt = a.format.unwrap_or_default().to_ascii_lowercase();
        let is_audio = mime.starts_with("audio/")
            || fmt.contains("m4a")
            || fmt.contains("opus")
            || fmt.contains("webm")
            || fmt.contains("mp3");
        if !is_audio {
            continue;
        }
        let bitrate = a.bitrate;
        let score = bitrate.unwrap_or(0);
        if let Some(cap) = max_bitrate {
            if score > cap {
                continue;
            }
        }
        let better = best.as_ref().map_or(true, |(b, _, _, _)| score > *b);
        if better {
            best = Some((score, a.url, mime, bitrate));
        }
    }
    best.map(|(_, url, mime, bitrate)| (url, mime, bitrate))
        .ok_or_else(|| format!("no audio stream on {base}"))
}

/// Query the public Piped instances in parallel and return the first reachable
/// audio stream. Each instance gets a 2.5s budget so a dead host cannot stall
/// the race against yt-dlp.
async fn resolve_public_piped(
    video_id: &str,
    max_bitrate: Option<i64>,
) -> Result<ResolvedStream, String> {
    let attempts = PIPED_INSTANCES.iter().map(|base| {
        let video_id = video_id.to_string();
        async move {
            tokio::time::timeout(
                Duration::from_millis(2500),
                try_instance(base, &video_id, max_bitrate),
            )
            .await
            .ok()
            .and_then(|r| r.ok())
        }
    });
    for found in join_all(attempts).await.into_iter().flatten() {
        let (url, mime, bitrate) = found;
        if !stream_proxy::is_stream_reachable(&url).await {
            continue;
        }
        return Ok(ResolvedStream {
            url,
            mime_type: mime,
            bitrate,
            via: String::from("piped"),
        });
    }
    Err(String::from("public Piped returned no reachable audio"))
}

/// Resolve a YouTube audio stream:
/// 1. Session cache (unless `force`)
/// 2. User custom Piped instance (if configured)
/// 3. Local yt-dlp raced against the public Piped instances (first success wins)
async fn resolve_youtube_stream_inner(
    app: AppHandle,
    video_id: String,
    instance: Option<String>,
    force: Option<bool>,
    max_bitrate: Option<i64>,
) -> Result<ResolvedStream, String> {
    // A capped (data-saver) request must not read the best-quality cache
    // entry, and must not overwrite it either.
    let use_cache = max_bitrate.is_none();
    if use_cache && !force.unwrap_or(false) {
        if let Some((url, bitrate, at)) = {
            let m = stream_cache().lock().unwrap();
            m.get(&video_id).cloned()
        } {
            if at.elapsed() < STREAM_TTL {
                return Ok(ResolvedStream {
                    url,
                    mime_type: String::new(),
                    bitrate,
                    via: String::from("cache"),
                });
            }
        }
    }

    // Normal path: the mobile player API usually answers in 150–450 ms. Once
    // it starts returning preview-only URLs, skip it for 30 minutes so the
    // full-stream fallback is not delayed by the same rejected probe per track.
    if !innertube_preview_active() {
        match resolve_innertube_stream(&video_id, max_bitrate).await {
            Ok(stream) => {
                if use_cache {
                    stream_cache().lock().unwrap().insert(
                        video_id.clone(),
                        (stream.url.clone(), stream.bitrate, Instant::now()),
                    );
                }
                return Ok(stream);
            }
            Err(error) if error.contains("preview stream") => mark_innertube_preview(),
            Err(_) => {}
        }
    }

    if let Some(custom) = instance.as_deref().filter(|s| !s.trim().is_empty()) {
        if let Ok((url, mime, bitrate)) = try_instance(custom.trim(), &video_id, max_bitrate).await
        {
            if stream_proxy::is_stream_reachable(&url).await {
                if use_cache {
                    stream_cache()
                        .lock()
                        .unwrap()
                        .insert(video_id.clone(), (url.clone(), bitrate, Instant::now()));
                }
                return Ok(ResolvedStream {
                    url,
                    mime_type: mime,
                    bitrate,
                    via: String::from("piped"),
                });
            }
        }
    }

    // Race yt-dlp against the public Piped instances. yt-dlp can take up to
    // 15s while Piped answers within ~2.5s, so running yt-dlp first would
    // needlessly delay a fast Piped response. Whichever succeeds first wins;
    // if the first to finish fails, the other still gets a chance.
    let permit = resolve_sem().acquire().await.map_err(|e| e.to_string())?;
    let yt_dlp_fut = resolve_yt_dlp_inner(&app, &video_id, max_bitrate);
    let piped_fut = resolve_public_piped(&video_id, max_bitrate);
    tokio::pin!(yt_dlp_fut);
    tokio::pin!(piped_fut);

    let mut yt_result: Option<Result<ResolvedStream, String>> = None;
    let mut piped_result: Option<Result<ResolvedStream, String>> = None;
    let resolved = loop {
        tokio::select! {
            result = &mut yt_dlp_fut, if yt_result.is_none() => {
                yt_result = Some(result);
            }
            result = &mut piped_fut, if piped_result.is_none() => {
                piped_result = Some(result);
            }
        }
        if let Some(Ok(stream)) = yt_result.as_ref() {
            break Ok(stream.clone());
        }
        if let Some(Ok(stream)) = piped_result.as_ref() {
            break Ok(stream.clone());
        }
        if yt_result.is_some() && piped_result.is_some() {
            break Err(());
        }
    };
    drop(permit);

    if let Ok(stream) = resolved {
        if use_cache {
            stream_cache().lock().unwrap().insert(
                video_id.clone(),
                (stream.url.clone(), stream.bitrate, Instant::now()),
            );
        }
        return Ok(stream);
    }

    Err(String::from(
        "yt-dlp could not resolve this video — install/update it in Settings or try another result.",
    ))
}

fn proxy_stream(mut stream: ResolvedStream) -> ResolvedStream {
    stream.url = stream_proxy::proxy_url(&stream.url);
    stream
}

#[tauri::command]
pub async fn resolve_youtube_stream(
    app: AppHandle,
    video_id: String,
    instance: Option<String>,
    force: Option<bool>,
    max_bitrate: Option<i64>,
) -> Result<ResolvedStream, String> {
    resolve_youtube_stream_inner(app, video_id, instance, force, max_bitrate)
        .await
        .map(proxy_stream)
}

/// Spawn yt-dlp once to get a direct audio stream URL (hidden console on Windows).
async fn resolve_yt_dlp_inner(
    app: &AppHandle,
    video_id: &str,
    max_bitrate: Option<i64>,
) -> Result<ResolvedStream, String> {
    let exe = yt_dlp_exe(app)?;
    if !exe.is_file() {
        return Err(String::from("yt-dlp not installed"));
    }
    let watch_url = format!("https://www.youtube.com/watch?v={video_id}");
    let format = match max_bitrate {
        Some(cap) => format!("bestaudio[abr<={}]/bestaudio", cap / 1000),
        None => String::from("bestaudio[abr>=128]/bestaudio/best"),
    };
    let mut cmd = tokio::process::Command::new(&exe);
    cmd.args([
        "--get-url",
        "--no-playlist",
        "--quiet",
        "--no-warnings",
        "--socket-timeout",
        "10",
        "--extractor-retries",
        "2",
        "--retries",
        "2",
        "--format",
        &format,
    ])
    .arg(&watch_url)
    .kill_on_drop(true);

    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
    }

    let out = tokio::time::timeout(Duration::from_secs(30), cmd.output())
        .await
        .map_err(|_| String::from("yt-dlp timed out"))?
        .map_err(|e| format!("yt-dlp failed to run: {e}"))?;
    if !out.status.success() {
        return Err(String::from(
            "yt-dlp could not resolve this video (may be region-locked)",
        ));
    }
    let url = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    if url.is_empty() {
        return Err(String::from("yt-dlp returned an empty stream URL"));
    }
    if !stream_proxy::is_stream_reachable(&url).await {
        return Err(String::from(
            "yt-dlp returned a stream URL that was rejected",
        ));
    }
    // yt-dlp --get-url does not report the stream bitrate; leave it unknown
    // rather than inventing a number the UI would present as fact.
    Ok(ResolvedStream {
        url,
        mime_type: String::from("audio/mp4"),
        bitrate: None,
        via: String::from("yt-dlp"),
    })
}

/// Resolve a full-length stream for an Apple/Deezer catalog track by matching
/// the best official YouTube Music song, then falling back to the preview only
/// when no full stream is available.
#[tauri::command]
pub async fn resolve_catalog_stream(
    app: AppHandle,
    title: String,
    artist: String,
    duration_ms: Option<u32>,
    fallback_url: Option<String>,
    instance: Option<String>,
    region: Option<String>,
    force: Option<bool>,
) -> Result<ResolvedStream, String> {
    let region = region.as_deref().unwrap_or("IE");
    let cache_key = format!(
        "catalog:{}:{}",
        artist.trim().to_ascii_lowercase(),
        title.trim().to_ascii_lowercase()
    );
    if !force.unwrap_or(false) {
        if let Some((url, bitrate, at)) = {
            let m = stream_cache().lock().unwrap();
            m.get(&cache_key).cloned()
        } {
            if at.elapsed() < STREAM_TTL {
                return Ok(ResolvedStream {
                    url,
                    mime_type: String::new(),
                    bitrate,
                    via: String::from("cache"),
                });
            }
        }
    }

    let target_dur = effective_target_duration(duration_ms.unwrap_or(0));
    let candidates = match_candidates(&artist, &title, target_dur, region).await;
    for chosen in candidates.into_iter().take(3) {
        let Some(vid) = chosen.video_id.clone() else {
            continue;
        };
        if let Ok(resolved) =
            resolve_youtube_stream(app.clone(), vid, instance.clone(), force, None).await
        {
            stream_cache().lock().unwrap().insert(
                cache_key.clone(),
                (resolved.url.clone(), resolved.bitrate, Instant::now()),
            );
            return Ok(resolved);
        }
    }

    // Clean-title retry: strip `(feat. ...)`, `(with ...)`, `- Remastered ...`, `- From ...`,
    // and split multi-artist strings to primary artist before ever falling back to a 30-second preview URL.
    let clean_t = clean_catalog_title(&title);
    let primary_a = extract_primary_artist(&artist);
    if clean_t != title || primary_a != artist {
        let retry_candidates = match_candidates(primary_a, &clean_t, target_dur, region).await;
        for chosen in retry_candidates.into_iter().take(3) {
            let Some(vid) = chosen.video_id.clone() else {
                continue;
            };
            if let Ok(resolved) =
                resolve_youtube_stream(app.clone(), vid, instance.clone(), force, None).await
            {
                stream_cache().lock().unwrap().insert(
                    cache_key.clone(),
                    (resolved.url.clone(), resolved.bitrate, Instant::now()),
                );
                return Ok(resolved);
            }
        }
    }

    if let Some(fb) = fallback_url.filter(|u| !u.trim().is_empty()) {
        return Ok(ResolvedStream {
            url: fb,
            mime_type: String::from("audio/mpeg"),
            bitrate: None,
            via: String::from("preview"),
        });
    }

    if let Some(preview) = charts::lookup_itunes_preview(&title, &artist).await {
        return Ok(ResolvedStream {
            url: preview,
            mime_type: String::from("audio/mp4"),
            bitrate: None,
            via: String::from("itunes-preview"),
        });
    }

    Err(String::from(
        "Could not resolve audio stream for this track",
    ))
}

/// Find a different playable copy of a song when its original video is
/// unavailable. Only direct player URLs are attempted so a failure here stays
/// fast; the queue can move on instead of waiting on repeated yt-dlp timeouts.
#[tauri::command]
pub async fn resolve_alternative_stream(
    title: String,
    artist: String,
    duration_ms: Option<u32>,
    exclude_video_id: Option<String>,
    region: Option<String>,
) -> Result<ResolvedStream, String> {
    let region = region.as_deref().unwrap_or("IE");
    let target_duration = effective_target_duration(duration_ms.unwrap_or(0));
    let candidates = match_candidates(&artist, &title, target_duration, region).await;
    let excluded = exclude_video_id.unwrap_or_default();
    let mut attempted = 0usize;

    for candidate in candidates {
        let Some(video_id) = candidate.video_id else {
            continue;
        };
        if video_id == excluded || attempted >= 4 {
            continue;
        }
        attempted += 1;
        if let Ok(mut resolved) = resolve_innertube_stream(&video_id, None).await {
            resolved.via = String::from("alternate");
            stream_cache().lock().unwrap().insert(
                video_id,
                (resolved.url.clone(), resolved.bitrate, Instant::now()),
            );
            return Ok(proxy_stream(resolved));
        }
    }

    Err(String::from(
        "No alternative playable copy was found for this track",
    ))
}

/// Find the best official YouTube video for the current catalog/preview track.
/// Used by the Audio/Video switch when a chart row does not already carry a
/// YouTube video id.
#[tauri::command]
pub async fn find_track_video(
    title: String,
    artist: String,
    duration_ms: Option<u32>,
    region: Option<String>,
) -> Option<Track> {
    let region = region.as_deref().unwrap_or("IE");
    best_match_video(
        &artist,
        &title,
        effective_target_duration(duration_ms.unwrap_or(0)),
        region,
    )
    .await
}

// ---------------------------------------------------------------------------
// yt-dlp installation / status
// ---------------------------------------------------------------------------
