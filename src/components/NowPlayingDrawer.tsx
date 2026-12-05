import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { clsx } from "clsx";
import { usePlayer } from "../stores/player";
import { useSettings, type EqPreset } from "../stores/settings";
import { getTrackLyrics, type LyricsDto } from "../lib/api";
import {
  SourceBadge,
  describeVia,
  formatDuration,
  formatStreamQuality,
  useTrackActions,
} from "./TrackCard";
import { VideoPanel } from "./VideoPanel";

interface LrcLine {
  timeMs: number;
  text: string;
}

function parseSyncedLrc(raw?: string | null): LrcLine[] {
  if (!raw) return [];
  const lines: LrcLine[] = [];
  // Supports MM:SS and HH:MM:SS, each with an optional fractional-second part.
  const regex = /\[(\d{1,3}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?\](.*)/;
  for (const line of raw.split("\n")) {
    const m = line.match(regex);
    if (!m) continue;
    // Three time fields means HH:MM:SS; otherwise the first field is minutes.
    const hasHours = m[3] !== undefined;
    const hours = hasHours ? parseInt(m[1], 10) : 0;
    const mins = hasHours ? parseInt(m[2], 10) : parseInt(m[1], 10);
    const secs = hasHours ? parseInt(m[3], 10) : parseInt(m[2], 10);
    const fracRaw = m[4] || "0";
    const fracMs =
      fracRaw.length === 1
        ? parseInt(fracRaw, 10) * 100
        : fracRaw.length === 2
          ? parseInt(fracRaw, 10) * 10
          : parseInt(fracRaw.slice(0, 3), 10);
    const text = m[5].trim();
    if (!text) continue;
    lines.push({
      timeMs: ((hours * 60 + mins) * 60 + secs) * 1000 + fracMs,
      text,
    });
  }
  return lines.sort((a, b) => a.timeMs - b.timeMs);
}

// Lyrics resolution is expensive, so cache per track id for a short TTL.
const LYRICS_CACHE_TTL_MS = 30 * 60 * 1000;
const lyricsCache = new Map<string, { lyrics: LyricsDto; cachedAt: number }>();

// Real EQ presets backed by the settings store.
const EQ_PRESETS: { id: EqPreset; label: string }[] = [
  { id: "flat", label: "Flat" },
  { id: "bass", label: "Bass Boost" },
  { id: "vocal", label: "Vocal" },
  { id: "midnight", label: "Midnight" },
  { id: "late-night", label: "Late Night" },
];

export function NowPlayingDrawer() {
  const {
    current,
    isPlaying,
    resolving,
    streamSource,
    streamCodec,
    streamBitrate,
    progressMs,
    audioDuration,
    nowPlayingOpen,
    videoMode,
    volume,
    preMuteVolume,
    setNowPlayingOpen,
    setVideoMode,
    seek,
    togglePlay,
    next,
    previous,
    setVolume,
  } = usePlayer();
  const {
    eqPreset,
    normalizer,
    adaptiveTheme,
    setEqPreset,
    setNormalizer,
    setAdaptiveTheme,
  } = useSettings();

  const [lyrics, setLyrics] = useState<LyricsDto | null>(null);
  const [lyricsStatus, setLyricsStatus] = useState<
    "idle" | "loading" | "done" | "error"
  >("idle");
  const [isFullScreen, setIsFullScreen] = useState(false);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!current || !nowPlayingOpen || current.source === "radio") {
      setLyricsStatus("idle");
      setLyrics(null);
      return;
    }
    let cancelled = false;
    const cached = lyricsCache.get(current.id);
    if (cached && Date.now() - cached.cachedAt < LYRICS_CACHE_TTL_MS) {
      setLyrics(cached.lyrics);
      setLyricsStatus("done");
      return;
    }
    setLyricsStatus("loading");
    setLyrics(null);
    getTrackLyrics(current.title, current.artist, current.durationMs)
      .then((res) => {
        if (!cancelled) {
          lyricsCache.set(current.id, { lyrics: res, cachedAt: Date.now() });
          setLyrics(res);
          setLyricsStatus("done");
        }
      })
      .catch(() => {
        if (!cancelled) setLyricsStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [current?.id, nowPlayingOpen]);

  const syncedLines = useMemo(
    () => parseSyncedLrc(lyrics?.syncedLyrics),
    [lyrics?.syncedLyrics],
  );

  const activeLineIdx = useMemo(() => {
    if (syncedLines.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < syncedLines.length; i++) {
      if (progressMs + 250 >= syncedLines[i].timeMs) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [syncedLines, progressMs]);

  useEffect(() => {
    if (activeLineIdx >= 0 && activeLineRef.current) {
      activeLineRef.current.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }
  }, [activeLineIdx]);

  useEffect(() => {
    if (!nowPlayingOpen) {
      setIsFullScreen(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isFullScreen) setIsFullScreen(false);
        else setNowPlayingOpen(false);
      } else if (e.key.toLowerCase() === "f" && !e.ctrlKey && !e.metaKey) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName?.toLowerCase();
        if (tag !== "input" && tag !== "textarea") {
          e.preventDefault();
          setIsFullScreen((v) => !v);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nowPlayingOpen, isFullScreen, setNowPlayingOpen]);

  useEffect(() => {
    if (!nowPlayingOpen) setVideoMode(false);
  }, [nowPlayingOpen, setVideoMode]);

  const isLive = current?.source === "radio";
  const fallbackTrack = current ?? {
    id: "",
    title: "",
    artist: "",
    durationMs: 0,
    source: "youtube" as const,
  };
  const actions = useTrackActions(fallbackTrack);

  return (
    <AnimatePresence>
      {nowPlayingOpen && current && (
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 24 }}
          transition={{ duration: 0.22, ease: "easeOut" }}
          className={clsx(
            "z-40 flex flex-col overflow-hidden bg-ink-950/98 backdrop-blur-3xl transition-all duration-300",
            isFullScreen
              ? "fixed inset-0"
              : "fixed inset-x-3 bottom-[104px] top-2 rounded-[28px]",
          )}
        >
          {/* Blurred ambient album art wash */}
          {current.coverUrl && (
            <div
              className={clsx(
                "pointer-events-none absolute inset-0 bg-cover bg-center transition-all duration-1000",
                isFullScreen
                  ? "scale-150 opacity-35 blur-[120px] animate-[pulse_10s_ease-in-out_infinite]"
                  : "scale-125 opacity-20 blur-3xl",
              )}
              style={{ backgroundImage: `url(${current.coverUrl})` }}
            />
          )}
          {isFullScreen && (
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-ink-950/75 via-ink-950/40 to-ink-950/90" />
          )}

          {/* Top bar */}
          <div className="relative z-10 flex items-center justify-between px-8 pt-6">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
                <span
                  className={clsx(
                    "size-2 rounded-full",
                    isLive ? "bg-rose-500" : "bg-[var(--accent)]",
                    isPlaying && "animate-pulse",
                  )}
                />
                {isLive
                  ? "Live Radio Stage"
                  : isFullScreen
                    ? "Karaoke Synced Stage"
                    : "Now Playing Stage"}
              </span>
              <div className="flex items-center rounded-full border border-black/8 bg-white/70 p-0.5">
                <button
                  onClick={() => setVideoMode(false)}
                  className={clsx(
                    "rounded-full px-2.5 py-1 text-[10.5px] font-bold transition-colors",
                    !videoMode
                      ? "bg-surface-90 text-ink-950"
                      : "text-surface-50 hover:text-surface-90",
                  )}
                >
                  Audio
                </button>
                <button
                  onClick={() => setVideoMode(true)}
                  disabled={isLive}
                  title={isLive ? "Live radio is audio-only" : "Watch the video"}
                  className={clsx(
                    "rounded-full px-2.5 py-1 text-[10.5px] font-bold transition-colors",
                    isLive
                      ? "cursor-not-allowed text-surface-20"
                      : videoMode
                        ? "bg-[var(--accent)] text-white"
                        : "text-surface-50 hover:text-surface-90",
                  )}
                >
                  Video
                </button>
              </div>
              {(isLive ||
                formatStreamQuality(streamCodec, streamBitrate, streamSource)) && (
                <span
                  title={
                    isLive
                      ? "Live Radio"
                      : `via ${describeVia(streamSource)} — YouTube sources are lossy, typically 128–160 kbps`
                  }
                  className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-[11px] font-medium text-surface-50"
                >
                  {isLive
                    ? "Live broadcast"
                    : `Audio: ${formatStreamQuality(
                        streamCodec,
                        streamBitrate,
                        streamSource,
                      )}`}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={() => setIsFullScreen(!isFullScreen)}
                className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.05] px-3.5 py-1.5 text-[12px] font-semibold text-surface-70 transition-colors hover:bg-white/10 hover:text-surface-90"
                title="Toggle full screen karaoke stage (F)"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="size-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {isFullScreen ? (
                    <path d="M8 3v3a2 2 0 01-2 2H3m18 0h-3a2 2 0 01-2-2V3m0 18v-3a2 2 0 012-2h3M3 16h3a2 2 0 012 2v3" />
                  ) : (
                    <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                  )}
                </svg>
                {isFullScreen ? "Exit Fullscreen" : "Fullscreen (F)"}
              </button>
              <button
                onClick={() => {
                  setIsFullScreen(false);
                  setNowPlayingOpen(false);
                }}
                className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.05] px-3.5 py-1.5 text-[12px] font-semibold text-surface-70 transition-colors hover:bg-white/10 hover:text-surface-90"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="size-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M6 9l6 6 6-6" />
                </svg>
                Minimize (Esc)
              </button>
            </div>
          </div>

          {isFullScreen ? (
            /* Immersive Apple Music / Spotify Fullscreen Karaoke Stage */
            <div className="relative z-10 flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-10 no-scrollbar">
                <div className="mx-auto max-w-4xl space-y-6">
                  {lyricsStatus === "loading" ? (
                    <div className="flex h-full flex-col justify-center gap-6 py-20">
                      {Array.from({ length: 6 }).map((_, i) => (
                        <div
                          key={i}
                          className="skeleton h-12 rounded-2xl"
                          style={{ width: `${60 + ((i * 15) % 35)}%` }}
                        />
                      ))}
                    </div>
                  ) : syncedLines.length > 0 ? (
                    <div className="space-y-6 py-24">
                      {syncedLines.map((line, i) => {
                        const active = i === activeLineIdx;
                        const passed = i < activeLineIdx;
                        return (
                          <button
                            key={`${line.timeMs}-${i}`}
                            ref={active ? activeLineRef : null}
                            onClick={() => seek(line.timeMs)}
                            className={clsx(
                              "block w-full rounded-2xl px-6 py-3.5 text-left transition-all duration-300",
                              active
                                ? "scale-[1.03] bg-white/[0.08] text-3xl sm:text-4xl lg:text-5xl font-black text-white drop-shadow-[0_4px_30px_rgba(255,255,255,0.45)] backdrop-blur-md ring-1 ring-white/15"
                                : passed
                                  ? "text-xl sm:text-2xl lg:text-3xl font-bold text-white/25 hover:text-white/60"
                                  : "text-xl sm:text-2xl lg:text-3xl font-bold text-white/45 hover:text-white/80",
                            )}
                          >
                            {line.text}
                          </button>
                        );
                      })}
                    </div>
                  ) : lyrics?.plainLyrics ? (
                    <div className="whitespace-pre-wrap py-12 text-2xl font-medium leading-relaxed text-surface-80">
                      {lyrics.plainLyrics}
                    </div>
                  ) : (
                    <div className="flex h-full flex-col items-center justify-center py-20 text-center">
                      <p className="text-xl font-medium text-surface-50">
                        {lyrics?.instrumental
                          ? "Instrumental track — enjoy the music."
                          : "Synced lyrics aren't available for this track yet."}
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Floating Bottom HUD in Fullscreen */}
              <div className="relative z-20 flex items-center justify-between border-t border-white/10 bg-black/40 px-10 py-5 backdrop-blur-2xl">
                <div className="flex items-center gap-4">
                  {current.coverUrl && (
                    <img
                      src={current.coverUrl}
                      alt={current.title}
                      className="size-14 rounded-xl object-cover shadow-lg ring-1 ring-white/10"
                    />
                  )}
                  <div className="min-w-0 max-w-xs">
                    <h3 className="truncate text-base font-bold text-surface-90">
                      {current.title}
                    </h3>
                    <p className="truncate text-sm text-surface-50">
                      {current.artist}
                    </p>
                  </div>
                </div>

                {/* Central Controls & Scrubber */}
                <div className="flex w-full max-w-xl flex-col items-center gap-2 px-8">
                  <div className="flex items-center gap-5">
                    <button
                      onClick={previous}
                      className="grid size-9 place-items-center rounded-full text-surface-70 transition-colors hover:bg-white/10 hover:text-surface-90"
                      title="Previous"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        className="size-5"
                        fill="currentColor"
                      >
                        <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                      </svg>
                    </button>
                    <button
                      onClick={togglePlay}
                      className="grid size-12 place-items-center rounded-full bg-[var(--accent)] text-ink-950 shadow-lg transition-transform hover:scale-105"
                      title={isPlaying ? "Pause" : "Play"}
                    >
                      <svg
                        viewBox="0 0 24 24"
                        className="size-6"
                        fill="currentColor"
                      >
                        {isPlaying ? (
                          <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                        ) : (
                          <path d="M8 5v14l11-7z" />
                        )}
                      </svg>
                    </button>
                    <button
                      onClick={next}
                      className="grid size-9 place-items-center rounded-full text-surface-70 transition-colors hover:bg-white/10 hover:text-surface-90"
                      title="Next"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        className="size-5"
                        fill="currentColor"
                      >
                        <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" />
                      </svg>
                    </button>
                  </div>
                  <div className="flex w-full items-center gap-3 text-xs text-surface-45">
                    <span>{formatDuration(progressMs)}</span>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(
                        audioDuration || current.durationMs || 1,
                        1,
                      )}
                      value={progressMs}
                      onChange={(e) => seek(Number(e.target.value))}
                      className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-white/15 accent-[var(--accent)]"
                    />
                    <span>
                      {formatDuration(
                        audioDuration || current.durationMs || 0,
                      )}
                    </span>
                  </div>
                </div>

                {/* Volume & Like */}
                <div className="flex items-center gap-4">
                  <button
                    onClick={actions.toggleFav}
                    className={clsx(
                      "grid size-9 place-items-center rounded-full transition-colors",
                      actions.isFav
                        ? "text-[var(--accent)]"
                        : "text-surface-50 hover:text-surface-90",
                    )}
                    title={actions.isFav ? "Favorited" : "Favorite"}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="size-5"
                      fill={actions.isFav ? "currentColor" : "none"}
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="M12 21s-7.5-4.7-9.5-9C1.2 9.2 2.7 6 5.8 6c2 0 3.4 1.2 4.2 2.4h4C14.8 7.2 16.2 6 18.2 6c3.1 0 4.6 3.2 3.3 6-2 4.3-9.5 9-9.5 9z" />
                    </svg>
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() =>
                        setVolume(volume > 0 ? 0 : preMuteVolume || 0.85)
                      }
                      className="text-surface-50 hover:text-surface-90"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        className="size-4"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                      >
                        {volume === 0 ? (
                          <path d="M11 5L6 9H2v6h4l5 4V5zm12 4l-6 6m0-6l6 6" />
                        ) : (
                          <path d="M11 5L6 9H2v6h4l5 4V5zm4.5 3a5 5 0 010 8m3-11a9 9 0 010 14" />
                        )}
                      </svg>
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={volume}
                      onChange={(e) => setVolume(Number(e.target.value))}
                      className="h-1.5 w-24 cursor-pointer appearance-none rounded-full bg-white/15 accent-[var(--accent)]"
                    />
                  </div>
                </div>
              </div>
            </div>
          ) : (
            /* Main 2-column stage */
            <div className="relative z-10 grid min-h-0 flex-1 grid-cols-1 gap-8 px-10 py-6 lg:grid-cols-[400px_1fr]">
            {/* Left column: Artwork + Track Meta + Audio DSP controls */}
            <div className="flex flex-col justify-center">
              <div className="relative mx-auto aspect-square w-full max-w-[320px] overflow-hidden rounded-3xl bg-[var(--accent-faint)] shadow-2xl ring-1 ring-white/10">
                {current.coverUrl ? (
                  <img
                    src={current.coverUrl}
                    alt={current.title}
                    className="size-full object-cover"
                    draggable={false}
                  />
                ) : (
                  <div className="grid size-full place-items-center">
                    <svg
                      viewBox="0 0 24 24"
                      className="size-16 text-[var(--accent)]"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    >
                      <path d="M9 18V5l12-2v13" />
                      <circle cx="6" cy="18" r="3" />
                      <circle cx="18" cy="16" r="3" />
                    </svg>
                  </div>
                )}
                {resolving && (
                  <div className="absolute inset-0 grid place-items-center bg-black/50 backdrop-blur-xs">
                    <div className="flex items-center gap-2 rounded-full bg-black/70 px-4 py-2 text-[12px] font-semibold text-white">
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
                      Resolving full audio…
                    </div>
                  </div>
                )}
              </div>

              <div className="mt-6 text-center lg:text-left">
                <div className="flex flex-wrap items-center justify-center gap-2 lg:justify-start">
                  <SourceBadge source={current.source} />
                  {current.album && (
                    <span className="truncate text-[12px] text-surface-50">
                      {current.album}
                    </span>
                  )}
                </div>
                <h2 className="mt-2 truncate text-2xl font-bold tracking-tight text-surface-90">
                  {current.title}
                </h2>
                <p className="mt-0.5 truncate text-[15px] font-medium text-surface-50">
                  {current.artist}
                </p>

                {/* Track Quick Actions */}
                <div className="mt-4 flex items-center justify-center gap-2 lg:justify-start">
                  <button
                    onClick={actions.toggleFav}
                    className={clsx(
                      "flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[12px] font-semibold transition-colors",
                      actions.isFav
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "border-white/10 bg-white/[0.04] text-surface-70 hover:text-surface-90",
                    )}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="size-3.5"
                      fill={actions.isFav ? "currentColor" : "none"}
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="M12 21s-7.5-4.7-9.5-9C1.2 9.2 2.7 6 5.8 6c2 0 3.4 1.2 4.2 2.4h4C14.8 7.2 16.2 6 18.2 6c3.1 0 4.6 3.2 3.3 6-2 4.3-9.5 9-9.5 9z" />
                    </svg>
                    {actions.isFav ? "Liked" : "Like"}
                  </button>
                  {!isLive && (
                    <>
                      <button
                        onClick={actions.handleRadio}
                        className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1.5 text-[12px] font-semibold text-surface-70 transition-colors hover:text-surface-90"
                      >
                        Start Radio
                      </button>
                      <button
                        onClick={actions.handleDownload}
                        className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1.5 text-[12px] font-semibold text-surface-70 transition-colors hover:text-surface-90"
                      >
                        {actions.downloadingId === current.id
                          ? "Saving…"
                          : "Download MP3"}
                      </button>
                      <button
                        onClick={actions.handleShare}
                        title="Copy the track name to share it anywhere"
                        className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1.5 text-[12px] font-semibold text-surface-70 transition-colors hover:text-surface-90"
                      >
                        Share
                      </button>
                    </>
                  )}
                </div>

                {/* Sound & Theme Panel (plain gain trims — no DSP) */}
                <div className="mt-5 rounded-2xl border border-white/8 bg-white/[0.03] p-3 text-left">
                  <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.12em] text-surface-35">
                    <span>Sound & Theme</span>
                    <div className="flex items-center gap-3">
                      <button
                        onClick={() => setNormalizer(!normalizer)}
                        className={clsx(
                          "rounded-md px-2 py-0.5 text-[10.5px] font-semibold transition-colors",
                          normalizer
                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "bg-white/5 text-surface-50",
                        )}
                      >
                        Loudness trim {normalizer ? "ON" : "OFF"}
                      </button>
                      <button
                        onClick={() => setAdaptiveTheme(!adaptiveTheme)}
                        className={clsx(
                          "rounded-md px-2 py-0.5 text-[10.5px] font-semibold transition-colors",
                          adaptiveTheme
                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "bg-white/5 text-surface-50",
                        )}
                      >
                        Chameleon {adaptiveTheme ? "ON" : "OFF"}
                      </button>
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {EQ_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        onClick={() => setEqPreset(p.id)}
                        className={clsx(
                          "rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                          eqPreset === p.id
                            ? "bg-[var(--accent)] text-ink-950 font-semibold"
                            : "bg-white/[0.04] text-surface-50 hover:text-surface-90",
                        )}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Right column: live radio, video stage, or time-synced lyrics */}
            {isLive ? (
              <div className="relative flex min-h-0 flex-col overflow-hidden rounded-3xl border border-black/5 bg-white/60 p-6">
                <div className="pointer-events-none absolute -right-20 -top-20 size-64 rounded-full bg-rose-400/10 blur-3xl" />
                <div className="relative flex items-center justify-between">
                  <span className="inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] text-rose-600">
                    <span className="size-2 animate-pulse rounded-full bg-rose-500" />
                    On air now
                  </span>
                  <span className="rounded-full border border-black/5 bg-white/70 px-2.5 py-1 text-[10.5px] font-semibold text-surface-35">
                    Live audio only
                  </span>
                </div>

                <div className="relative flex flex-1 flex-col items-center justify-center py-10 text-center">
                  <div className="relative grid size-32 place-items-center rounded-full border border-[var(--accent)]/15 bg-[var(--accent-faint)]">
                    <div className="absolute inset-3 animate-[ping_3.5s_ease-in-out_infinite] rounded-full border border-[var(--accent)]/15" />
                    <div className="flex h-12 items-end gap-1.5">
                      {[18, 34, 26, 44, 31, 39, 22].map((height, index) => (
                        <span
                          key={index}
                          className="w-1.5 animate-pulse rounded-full bg-[var(--accent)]"
                          style={{
                            height,
                            animationDelay: `${index * 130}ms`,
                            animationDuration: `${900 + index * 90}ms`,
                          }}
                        />
                      ))}
                    </div>
                  </div>
                  <div className="mt-5 text-[10.5px] font-bold uppercase tracking-[0.16em] text-[var(--accent)]">
                    Dholak World Radio
                  </div>
                  <h3 className="mt-1 max-w-lg text-2xl font-bold tracking-tight text-surface-90">
                    {current.title}
                  </h3>
                  <p className="mt-1 text-[13px] font-medium text-surface-50">
                    {current.artist}
                  </p>
                  {current.album && (
                    <p className="mt-2 max-w-md text-[11.5px] leading-relaxed text-surface-35">
                      {current.album}
                    </p>
                  )}
                  <p className="mt-6 max-w-sm text-[11.5px] leading-relaxed text-surface-35">
                    You are listening to a live broadcast. Pause, skip station,
                    or return to the mini player — there is no timeline to seek.
                  </p>
                </div>
              </div>
            ) : videoMode ? (
              <VideoPanel track={current} />
            ) : (
            <div className="flex min-h-0 flex-col rounded-3xl border border-white/8 bg-white/[0.02] p-6">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
                  {syncedLines.length > 0
                    ? "Time-Synced Lyrics (Click any line to jump)"
                    : "Lyrics"}
                </span>
                {syncedLines.length > 0 && (
                  <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[10.5px] font-semibold text-[var(--accent)]">
                    Live Sync
                  </span>
                )}
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto pr-2">
                {lyricsStatus === "loading" ? (
                  <div className="flex h-full flex-col justify-center gap-4">
                    {Array.from({ length: 6 }).map((_, i) => (
                      <div
                        key={i}
                        className="skeleton h-7 rounded-xl"
                        style={{ width: `${65 + ((i * 17) % 30)}%` }}
                      />
                    ))}
                  </div>
                ) : syncedLines.length > 0 ? (
                  <div className="space-y-4 py-12">
                    {syncedLines.map((line, i) => {
                      const active = i === activeLineIdx;
                      const passed = i < activeLineIdx;
                      return (
                        <button
                          key={`${line.timeMs}-${i}`}
                          ref={active ? activeLineRef : null}
                          onClick={() => seek(line.timeMs)}
                          className={clsx(
                            "block w-full rounded-xl px-3 py-1.5 text-left transition-all duration-300",
                            active
                              ? "scale-[1.02] bg-white/[0.05] text-2xl font-bold text-surface-90 shadow-sm"
                              : passed
                                ? "text-lg font-semibold text-surface-35 hover:text-surface-70"
                                : "text-lg font-semibold text-surface-50 hover:text-surface-90",
                          )}
                        >
                          {line.text}
                        </button>
                      );
                    })}
                  </div>
                ) : lyrics?.plainLyrics ? (
                  <div className="whitespace-pre-wrap py-4 text-[15px] leading-relaxed font-medium text-surface-70">
                    {lyrics.plainLyrics}
                  </div>
                ) : (
                  <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
                    <div className="flex items-end gap-1.5 h-12">
                      {[0.4, 0.8, 1.0, 0.6, 0.9, 0.5, 0.75, 0.35].map((h, i) => (
                        <span
                          key={i}
                          className="w-2 rounded-full bg-[var(--accent)] transition-all duration-300"
                          style={{
                            height: isPlaying ? `${h * 100}%` : "20%",
                            opacity: 0.4 + h * 0.6,
                          }}
                        />
                      ))}
                    </div>
                    <p className="text-[13.5px] font-medium text-surface-50">
                      {lyrics?.instrumental
                        ? "Instrumental track — enjoy the music."
                        : "Synced lyrics aren't available for this track yet."}
                    </p>
                  </div>
                )}
              </div>
            </div>
            )}
          </div>
        )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
