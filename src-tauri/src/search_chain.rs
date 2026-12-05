use std::time::{Duration, Instant};

use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};

use crate::logic::Track;

/// One attempted step in the never-empty search chain.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchStepStatus {
    pub step: String,
    /// "ok", "empty", "error", or "timeout".
    pub status: String,
    pub count: usize,
    pub elapsed_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// The result of the real fallback orchestration. `partial` is true when an
/// earlier stage was empty/failed and a later stage supplied the results.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchChainReport {
    pub tracks: Vec<Track>,
    pub partial: bool,
    pub statuses: Vec<SearchStepStatus>,
    pub elapsed_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_query: Option<String>,
}

/// Steps are injected so the chain can be exercised deterministically without
/// changing production network behavior.
pub trait SearchChainProvider {
    fn songs<'a>(&'a self, query: &'a str) -> BoxFuture<'a, Result<Vec<Track>, String>>;
    fn unfiltered_music<'a>(&'a self, query: &'a str) -> BoxFuture<'a, Result<Vec<Track>, String>>;
    fn videos<'a>(&'a self, query: &'a str) -> BoxFuture<'a, Result<Vec<Track>, String>>;
    fn piped<'a>(&'a self, query: &'a str) -> BoxFuture<'a, Result<Vec<Track>, String>>;
    fn deezer<'a>(&'a self, query: &'a str) -> BoxFuture<'a, Result<Vec<Track>, String>>;
}

struct StepOutcome {
    status: SearchStepStatus,
    tracks: Vec<Track>,
}

async fn run_step(
    step: &str,
    future: BoxFuture<'_, Result<Vec<Track>, String>>,
    deadline: Duration,
) -> StepOutcome {
    let started = Instant::now();
    let result = tokio::time::timeout(deadline, future).await;
    let elapsed_ms = started.elapsed().as_millis() as u64;
    match result {
        Ok(Ok(tracks)) => {
            let count = tracks.len();
            let status = if count == 0 { "empty" } else { "ok" };
            StepOutcome {
                status: SearchStepStatus {
                    step: step.to_string(),
                    status: status.to_string(),
                    count,
                    elapsed_ms,
                    error: None,
                },
                tracks,
            }
        }
        Ok(Err(error)) => StepOutcome {
            status: SearchStepStatus {
                step: step.to_string(),
                status: "error".to_string(),
                count: 0,
                elapsed_ms,
                error: Some(error),
            },
            tracks: Vec::new(),
        },
        Err(_) => StepOutcome {
            status: SearchStepStatus {
                step: step.to_string(),
                status: "timeout".to_string(),
                count: 0,
                elapsed_ms,
                error: Some(format!("step timed out after {}ms", deadline.as_millis())),
            },
            tracks: Vec::new(),
        },
    }
}

/// Run songs -> unfiltered music -> videos -> health-checked Piped -> Deezer.
/// Every step is independently bounded, so a dead or hanging source becomes a
/// timed-out status instead of blocking the response. The chain stops at the
/// first non-empty result and returns all attempted statuses with `partial`.
pub async fn run<P: SearchChainProvider>(
    provider: &P,
    query: &str,
    step_deadline: Duration,
) -> SearchChainReport {
    let started = Instant::now();
    let mut statuses = Vec::new();

    let mut steps: Vec<(&str, BoxFuture<'_, Result<Vec<Track>, String>>)> = vec![
        ("youtube_songs", provider.songs(query)),
        ("youtube_music", provider.unfiltered_music(query)),
        ("youtube_videos", provider.videos(query)),
        ("piped", provider.piped(query)),
        ("deezer", provider.deezer(query)),
    ];

    let mut tracks = Vec::new();
    for (name, future) in steps.drain(..) {
        let outcome = run_step(name, future, step_deadline).await;
        statuses.push(outcome.status);
        if !outcome.tracks.is_empty() {
            tracks = outcome.tracks;
            break;
        }
    }

    let partial = !tracks.is_empty()
        && statuses
            .iter()
            .take(statuses.len().saturating_sub(1))
            .any(|status| status.status != "ok");

    SearchChainReport {
        tracks,
        partial,
        statuses,
        elapsed_ms: started.elapsed().as_millis() as u64,
        fallback_query: None,
    }
}
