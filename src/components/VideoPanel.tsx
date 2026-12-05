import { useEffect, useRef, useState } from "react";
import { usePlayer, type Track } from "../stores/player";
import { findTrackVideo } from "../lib/api";
import { useSettings } from "../stores/settings";

/**
 * YouTube Music-style Audio/Video switch. The iframe is the video surface;
 * audio playback is paused while it is open and resumes when the user returns
 * to the audio stage.
 */
export function VideoPanel({ track }: { track: Track }) {
  const { videoMode, setVideoMode } = usePlayer();
  const region = useSettings((s) => s.region);
  const [videoId, setVideoId] = useState<string | null>(
    track.videoId ?? null,
  );
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "missing">(
    track.videoId ? "ready" : "idle",
  );
  const wasPlayingRef = useRef(false);
  const resumeTrackRef = useRef(track.id);
  // Capture the audio position when the stage opens so the embed starts where
  // the song left off instead of restarting at 0 and drifting out of sync.
  const [startSeconds] = useState(() =>
    Math.max(0, Math.floor(usePlayer.getState().progressMs / 1000)),
  );

  useEffect(() => {
    if (!videoMode) return;
    wasPlayingRef.current = usePlayer.getState().isPlaying;
    resumeTrackRef.current = track.id;
    if (wasPlayingRef.current) {
      usePlayer.setState({ isPlaying: false });
    }
    return () => {
      const shouldResume =
        wasPlayingRef.current &&
        usePlayer.getState().current?.id === resumeTrackRef.current &&
        !usePlayer.getState().videoMode;
      wasPlayingRef.current = false;
      if (shouldResume) {
        window.setTimeout(() => {
          const state = usePlayer.getState();
          if (
            state.current?.id === resumeTrackRef.current &&
            !state.videoMode &&
            !state.isPlaying
          ) {
            state.togglePlay();
          }
        }, 60);
      }
    };
  }, [videoMode, track.id]);

  useEffect(() => {
    setVideoId(track.videoId ?? null);
    if (track.source === "radio") {
      setStatus("missing");
      return;
    }
    if (track.videoId) {
      setStatus("ready");
      return;
    }
    let cancelled = false;
    setStatus("loading");
    findTrackVideo(track.title, track.artist, track.durationMs, region)
      .then((match) => {
        if (cancelled) return;
        if (match?.videoId) {
          setVideoId(match.videoId);
          setStatus("ready");
        } else {
          setStatus("missing");
        }
      })
      .catch(() => {
        if (!cancelled) setStatus("missing");
      });
    return () => {
      cancelled = true;
    };
  }, [track.id, track.videoId, track.title, track.artist, track.durationMs, region]);

  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-3xl border border-black/5 bg-white/60 p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="grid size-7 place-items-center rounded-full bg-[var(--accent)] text-white">
            <svg viewBox="0 0 24 24" className="size-3.5" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          </span>
          <div>
            <div className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--accent)]">
              Video Stage
            </div>
            <div className="text-[11.5px] font-medium text-surface-50">
              YouTube Music video
            </div>
          </div>
        </div>
        <button
          onClick={() => setVideoMode(false)}
          className="rounded-full border border-black/8 bg-white/80 px-3 py-1.5 text-[11.5px] font-semibold text-surface-70 transition-colors hover:bg-white hover:text-surface-90"
        >
          Audio only
        </button>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-2xl bg-black">
        {status === "ready" && videoId ? (
          <iframe
            key={videoId}
            src={`https://www.youtube.com/embed/${videoId}?autoplay=1&rel=0&modestbranding=1&playsinline=1${
              startSeconds > 0 ? `&start=${startSeconds}` : ""
            }`}
            title={`${track.title} — ${track.artist}`}
            className="aspect-video h-full max-h-full w-full"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        ) : status === "loading" ? (
          <div className="flex items-center gap-2 text-[12.5px] font-medium text-white/80">
            <svg
              viewBox="0 0 24 24"
              className="size-4 animate-spin text-[var(--accent)]"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
            >
              <path d="M21 12a9 9 0 11-9-9" />
            </svg>
            Finding the official video…
          </div>
        ) : (
          <div className="max-w-xs px-5 text-center">
            <div className="mx-auto grid size-10 place-items-center rounded-full bg-white/10 text-white/70">
              <svg
                viewBox="0 0 24 24"
                className="size-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              >
                <path d="M15 10l4.5-2.5v9L15 14M4 6h11v12H4z" />
              </svg>
            </div>
            <p className="mt-3 text-[12.5px] font-medium text-white/80">
              No video match found for this track. Audio is still available.
            </p>
            <button
              onClick={() => setVideoMode(false)}
              className="mt-3 rounded-full bg-white px-3.5 py-1.5 text-[11.5px] font-semibold text-surface-90"
            >
              Back to audio
            </button>
          </div>
        )}
      </div>

      <p className="mt-2 shrink-0 text-[10.5px] text-surface-35">
        Video has its own controls. Switch to Audio only to return to queue and
        mini-player controls.
      </p>
    </div>
  );
}
