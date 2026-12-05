import { useEffect, useState } from "react";
import { usePlayer, type RepeatMode } from "../../stores/player";
import { QueuePanel } from "../QueuePanel";
import { setMiniModeWindow } from "../../lib/api";
import { describeVia, formatStreamQuality } from "../TrackCard";
import { useNavigation } from "../../stores/navigation";

function formatTime(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function IconBtn({
  label,
  active,
  disabled,
  className,
  children,
  onClick,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
  onClick?: () => void;
}) {
  return (
    <button
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={
        "grid size-9 shrink-0 place-items-center rounded-full transition-colors " +
        (className ? className + " " : "") +
        (disabled
          ? "cursor-not-allowed opacity-30"
          : active
            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
            : "text-surface-50 hover:text-surface-90")
      }
    >
      {children}
    </button>
  );
}

export function PlayerBar() {
  const {
    current,
    isPlaying,
    resolving,
    queueLoading,
    playbackError,
    streamSource,
    progressMs,
    audioDuration,
    streamCodec,
    streamBitrate,
    volume,
    shuffle,
    repeat,
    sleepUntil,
    nowPlayingOpen,
    videoMode,
    togglePlay,
    next,
    previous,
    seek,
    seekBy,
    setVolume,
    toggleShuffle,
    setRepeat,
    setSleepTimer,
    toggleNowPlaying,
    setVideoMode,
    retryStream,
  } = usePlayer();
  const [scrubbing, setScrubbing] = useState<number | null>(null);
  const [sleepOpen, setSleepOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [, setNow] = useState(Date.now());

  useEffect(() => {
    if (!sleepUntil) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [sleepUntil]);

  const cycleRepeat = () => {
    const order: Record<RepeatMode, RepeatMode> = {
      off: "all",
      all: "one",
      one: "off",
    };
    setRepeat(order[repeat]);
  };

  const sleepRemaining = sleepUntil
    ? Math.max(0, Math.ceil((sleepUntil - Date.now()) / 1000))
    : 0;
  const sleepLabel = sleepUntil
    ? `${Math.floor(sleepRemaining / 60)}:${String(sleepRemaining % 60).padStart(2, "0")}`
    : null;

  const isLive = current?.source === "radio";
  // The store is gaining `preMuteVolume` (default 0.85); fall back while it lands.
  const preMuteVolume =
    (usePlayer.getState() as { preMuteVolume?: number }).preMuteVolume ?? 0.85;
  const duration = audioDuration || current?.durationMs || 0;
  const displayed = scrubbing ?? progressMs;
  const pct = duration > 0 ? Math.min(100, (displayed / duration) * 100) : 0;

  return (
    <footer className="glass relative z-40 mx-3 mb-3 mt-1 grid h-[88px] shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-6 rounded-[24px] px-4 shadow-[0_18px_40px_-20px_rgba(15,23,42,0.35)] max-xl:grid-cols-[minmax(0,1fr)_auto]">
      {/* Left: now playing (click to open Fullscreen Stage + Synced Lyrics) */}
      <div className="flex min-w-0 items-center gap-3">
        {current ? (
          <button
            onClick={toggleNowPlaying}
            className="group flex min-w-0 items-center gap-3 rounded-xl p-1 text-left transition-colors hover:bg-white/[0.04]"
            title="Open Now Playing & Synced Lyrics (L)"
          >
            <div className="relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-lg bg-[var(--accent-faint)]">
              {current.coverUrl ? (
                <img
                  src={current.coverUrl}
                  alt=""
                  className="size-full object-cover"
                  draggable={false}
                />
              ) : (
                <svg
                  viewBox="0 0 24 24"
                  className="size-5 text-[var(--accent)]"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                >
                  <path d="M9 18V5l12-2v13" />
                  <circle cx="6" cy="18" r="3" />
                  <circle cx="18" cy="16" r="3" />
                </svg>
              )}
              <span className="absolute inset-0 grid place-items-center bg-black/50 opacity-0 transition-opacity group-hover:opacity-100">
                <svg
                  viewBox="0 0 24 24"
                  className="size-4 text-white"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                >
                  {nowPlayingOpen ? (
                    <path d="M6 9l6 6 6-6" />
                  ) : (
                    <path d="M18 15l-6-6-6 6" />
                  )}
                </svg>
              </span>
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-[13.5px] font-semibold text-surface-90">
                  {current.title}
                </span>
                {resolving ? (
                  <svg
                    viewBox="0 0 24 24"
                    className="size-3.5 shrink-0 animate-spin text-[var(--accent)]"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                  >
                    <path d="M21 12a9 9 0 11-9-9" />
                  </svg>
                ) : (
                  (isLive ||
                    formatStreamQuality(
                      streamCodec,
                      streamBitrate,
                      streamSource,
                    )) && (
                    <span
                      title={
                        isLive
                          ? "Live Radio"
                          : `via ${describeVia(streamSource)}`
                      }
                      className={
                        "hidden rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wide xl:inline-block " +
                        (streamSource === "preview" ||
                        streamSource === "itunes-preview"
                          ? "bg-amber-400/15 text-amber-300"
                          : "bg-[var(--accent-soft)] text-[var(--accent)]")
                      }
                    >
                      {formatStreamQuality(
                        streamCodec,
                        streamBitrate,
                        streamSource,
                        isLive,
                      )}
                    </span>
                  )
                )}
              </div>
              <div className="flex min-w-0 items-center gap-2">
                <span
                  onClick={(e) => {
                    e.stopPropagation();
                    useNavigation.getState().openArtist(current.artist);
                  }}
                  className="truncate text-[12px] text-surface-50 hover:text-surface-90 hover:underline cursor-pointer"
                  title={`View ${current.artist}`}
                >
                  {current.artist}
                </span>
                {current.album && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      useNavigation
                        .getState()
                        .openAlbum(
                          current.album!,
                          current.artist,
                          undefined,
                          current.coverUrl,
                        );
                    }}
                    className="truncate text-[12px] text-surface-40 hover:text-surface-90 hover:underline cursor-pointer hidden sm:inline"
                    title={`View album ${current.album}`}
                  >
                    • {current.album}
                  </span>
                )}
                {queueLoading && (
                  <span className="flex shrink-0 items-center gap-1 text-[10.5px] font-medium text-[var(--accent)]">
                    <svg
                      viewBox="0 0 24 24"
                      className="size-3 animate-spin"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                    >
                      <path d="M21 12a9 9 0 11-9-9" />
                    </svg>
                    Finding more songs…
                  </span>
                )}
              </div>
              {playbackError && (
                <div className="truncate text-[10.5px] text-red-300">
                  {playbackError}
                </div>
              )}
            </div>
          </button>
        ) : (
          <div className="text-[13px] text-surface-35">
            Nothing playing — search for music or tune into Radio
          </div>
        )}
      </div>

      {/* Center: transport */}
      <div className="flex w-105 flex-col items-center gap-1 max-xl:w-auto">
        <div className="flex items-center gap-1">
          <IconBtn label="Shuffle" active={shuffle} onClick={toggleShuffle}>
            <svg
              viewBox="0 0 24 24"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
            </svg>
          </IconBtn>
          <IconBtn label="Previous" onClick={previous}>
            <svg viewBox="0 0 24 24" className="size-5" fill="currentColor">
              <path d="M6 5h2v14H6zM20 5v14L9 12z" />
            </svg>
          </IconBtn>
          <button
            onClick={togglePlay}
            className="mx-1 grid size-11 place-items-center rounded-full bg-[var(--accent)] text-white shadow-[0_8px_20px_-2px_var(--accent-glow)] transition-transform hover:scale-105 active:scale-95"
            aria-label={isPlaying ? "Pause" : "Play"}
          >
            {isPlaying ? (
              <svg viewBox="0 0 24 24" className="size-5" fill="currentColor">
                <path d="M7 5h4v14H7zM13 5h4v14h-4z" />
              </svg>
            ) : (
              <svg
                viewBox="0 0 24 24"
                className="size-5 translate-x-[1px]"
                fill="currentColor"
              >
                <path d="M8 5v14l11-7z" />
              </svg>
            )}
          </button>
          <IconBtn label="Next" onClick={next}>
            <svg viewBox="0 0 24 24" className="size-5" fill="currentColor">
              <path d="M16 5h2v14h-2zM4 5v14l11-7z" />
            </svg>
          </IconBtn>
          <IconBtn
            label={`Repeat: ${repeat}`}
            active={repeat !== "off"}
            onClick={cycleRepeat}
          >
            <div className="relative">
              <svg
                viewBox="0 0 24 24"
                className="size-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M17 2l4 4-4 4M3 11v-1a4 4 0 014-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 01-4 4H3" />
              </svg>
              {repeat === "one" && (
                <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-[8px] font-bold">
                  1
                </span>
              )}
            </div>
          </IconBtn>
        </div>
        <div className="flex w-full items-center gap-2.5">
          <span
            className={
              "w-10 text-right text-[11px] tabular-nums " +
              (isLive ? "font-bold text-rose-600" : "text-surface-50")
            }
          >
            {isLive ? "LIVE" : formatTime(displayed)}
          </span>
          <div
            className={
              "group relative h-1.5 flex-1 overflow-hidden rounded-full bg-white/10 " +
              (isLive ? "cursor-default" : "cursor-pointer")
            }
            role={isLive ? "presentation" : "slider"}
            aria-label={isLive ? "Live radio broadcast" : "Seek"}
            aria-disabled={isLive}
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(displayed)}
            tabIndex={isLive ? -1 : 0}
            onClick={(e) => {
              if (isLive || duration <= 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const ratio = (e.clientX - rect.left) / rect.width;
              seek(ratio * duration);
            }}
            onKeyDown={(e) => {
              if (isLive) return;
              if (e.key === "ArrowLeft") {
                e.preventDefault();
                seekBy(-5000);
              } else if (e.key === "ArrowRight") {
                e.preventDefault();
                seekBy(5000);
              }
            }}
            onMouseMove={(e) => {
              if (isLive || e.buttons !== 1) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const ratio = (e.clientX - rect.left) / rect.width;
              setScrubbing(ratio * duration);
            }}
            onMouseLeave={() => setScrubbing(null)}
            onMouseUp={() => {
              if (isLive) return;
              if (scrubbing !== null) {
                seek(scrubbing);
                setScrubbing(null);
              }
            }}
          >
            <div
              className={
                "absolute inset-y-0 left-0 rounded-full bg-[var(--accent)] " +
                (isLive ? "w-full animate-pulse" : "")
              }
              style={isLive ? undefined : { width: `${pct}%` }}
            />
            {!isLive && (
              <div
                className="absolute top-1/2 size-3 -translate-y-1/2 rounded-full bg-surface-90 opacity-0 shadow-md transition-opacity group-hover:opacity-100"
                style={{ left: `calc(${pct}% - 6px)` }}
              />
            )}
          </div>
          <span className="w-10 text-[11px] tabular-nums text-surface-50">
            {isLive ? "ON AIR" : duration > 0 ? formatTime(duration) : "—"}
          </span>
        </div>
      </div>

      {/* Right: Lyrics Stage + Queue + Sleep + Volume */}
      <div className="flex flex-wrap items-center justify-end gap-1.5 max-xl:col-start-2 max-xl:justify-self-end">
        {playbackError && (
          <button
            onClick={retryStream}
            className="rounded-full border border-red-300/25 px-2.5 py-1 text-[11px] font-semibold text-red-200 transition-colors hover:bg-red-400/10"
            title="Retry the current stream"
          >
            Retry
          </button>
        )}
        <IconBtn
          label={
            !current
              ? "Play a song to watch its video"
              : isLive
                ? "Live radio is audio-only"
                : videoMode
                  ? "Switch back to audio"
                  : "Watch video for this song"
          }
          active={videoMode}
          disabled={!current || isLive}
          onClick={() => {
            if (!current || isLive) return;
            if (videoMode) {
              setVideoMode(false);
              return;
            }
            if (!nowPlayingOpen) toggleNowPlaying();
            setVideoMode(true);
          }}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="3" y="5" width="18" height="14" rx="3" />
            <path d="M10 9l5 3-5 3z" />
          </svg>
        </IconBtn>

        <IconBtn
          label="Lyrics & Audio Stage (L)"
          active={nowPlayingOpen}
          onClick={toggleNowPlaying}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M9 18V5l12-2v13" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="18" cy="16" r="3" />
          </svg>
        </IconBtn>

        <IconBtn
          label="Queue"
          active={queueOpen}
          onClick={() => setQueueOpen((o) => !o)}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4 6h16M4 12h16M4 18h10" />
            <path d="M17 18l3-3 3 3M20 15v6" />
          </svg>
        </IconBtn>

        <IconBtn
          label="Mini player"
          onClick={() => {
            void setMiniModeWindow(true).catch(() => undefined);
          }}
          className="max-lg:hidden"
        >
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="3" y="4" width="18" height="16" rx="3" />
            <rect x="12" y="11" width="6" height="5" rx="1.5" fill="currentColor" />
          </svg>
        </IconBtn>

        <div className="relative max-lg:hidden">
          <IconBtn
            label="Sleep timer"
            active={!!sleepUntil}
            onClick={() => setSleepOpen((o) => !o)}
          >
            <svg
              viewBox="0 0 24 24"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 12a9 9 0 11-9-9" />
              <path d="M21 3v6h-6" />
            </svg>
          </IconBtn>
          {sleepLabel && (
            <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded-full bg-[var(--accent-soft)] px-1.5 text-[9px] font-semibold text-[var(--accent)]">
              {sleepLabel}
            </span>
          )}
          {sleepOpen && (
            <div className="glass absolute bottom-12 right-0 z-30 w-44 rounded-xl p-1.5 shadow-2xl">
              <div className="px-2 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-surface-35">
                Sleep timer
              </div>
              {[10, 15, 30, 45, 60].map((m) => (
                <button
                  key={m}
                  onClick={() => {
                    setSleepTimer(m);
                    setSleepOpen(false);
                  }}
                  className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[12.5px] text-surface-50 transition-colors hover:bg-white/5 hover:text-surface-90"
                >
                  {m} min
                  {sleepUntil &&
                    Math.ceil((sleepUntil - Date.now()) / 60000) === m && (
                      <span className="text-[var(--accent)]">✓</span>
                    )}
                </button>
              ))}
              {sleepUntil && (
                <button
                  onClick={() => {
                    setSleepTimer(null);
                    setSleepOpen(false);
                  }}
                  className="mt-0.5 flex w-full items-center rounded-lg border-t border-white/5 px-2 py-1.5 text-[12.5px] text-red-400 transition-colors hover:bg-red-500/10"
                >
                  Cancel timer
                </button>
              )}
            </div>
          )}
        </div>

        <IconBtn
          label="Mute / Unmute (M)"
          onClick={() =>
            setVolume(volume > 0 ? 0 : preMuteVolume)
          }
        >
          <svg
            viewBox="0 0 24 24"
            className="size-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M11 5L6 9H2v6h4l5 4z" />
            {volume === 0 ? (
              <path d="M22 9l-6 6M16 9l6 6" />
            ) : volume < 0.5 ? (
              <path d="M15.5 8.5a5 5 0 010 7" />
            ) : (
              <>
                <path d="M15.5 8.5a5 5 0 010 7" />
                <path d="M18.5 5.5a9.5 9.5 0 010 13" />
              </>
            )}
          </svg>
        </IconBtn>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
          className="volume-slider w-24 max-xl:hidden"
          aria-label="Volume"
        />
      </div>
      <QueuePanel open={queueOpen} onClose={() => setQueueOpen(false)} />
    </footer>
  );
}
