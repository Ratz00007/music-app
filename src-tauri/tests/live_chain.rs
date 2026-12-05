use std::time::Duration;

use music_app_lib::live_chain_probe;

#[tokio::test]
async fn live_empty_songs_chain_hits_all_real_fallback_steps() {
    let deadline = Duration::from_secs(4);
    let report = live_chain_probe("\u{200b}", None, 30, "IE", deadline).await;
    let statuses: Vec<String> = report
        .statuses
        .iter()
        .map(|s| format!("{}={}/{}/{}ms", s.step, s.status, s.count, s.elapsed_ms))
        .collect();
    println!(
        "LIVE_CHAIN_SUMMARY tracks={} partial={} elapsed={}ms statuses=[{}]",
        report.tracks.len(),
        report.partial,
        report.elapsed_ms,
        statuses.join(", ")
    );
    println!(
        "LIVE_CHAIN_SAMPLE {}",
        serde_json::to_string_pretty(
            &report.tracks.iter().take(2).collect::<Vec<_>>()
        )
        .expect("serialize live sample")
    );

    assert!(!report.tracks.is_empty(), "fallback must not dead-end");
    assert!(report.partial, "a later step supplied the fallback results");
    assert_eq!(
        report.statuses.len(),
        5,
        "songs, music, videos, Piped and Deezer must all be reported"
    );
    let attempted: Vec<(&str, &str)> = report
        .statuses
        .iter()
        .map(|s| (s.step.as_str(), s.status.as_str()))
        .collect();
    assert_eq!(
        attempted,
        vec![
            ("youtube_songs", "empty"),
            ("youtube_music", "empty"),
            ("youtube_videos", "empty"),
            ("piped", "error"),
            ("deezer", "ok"),
        ]
    );
    assert_eq!(report.statuses[4].count, report.tracks.len());
    assert!(report
        .statuses
        .iter()
        .all(|s| s.elapsed_ms <= deadline.as_millis() as u64));
    assert!(
        report.elapsed_ms <= 5 * deadline.as_millis() as u64,
        "chain total must stay within its per-step deadlines"
    );
}
