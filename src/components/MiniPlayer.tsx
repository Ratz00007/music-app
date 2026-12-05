import { useEffect, useMemo, useState } from "react";
import { clsx } from "clsx";
import { usePlayer, type Track } from "../stores/player";
import { useSettings } from "../stores/settings";
import {
  searchSource,
  setMiniModeWindow,
  setMiniPanel,
  type SearchTrackDto,
} from "../lib/api";

function formatTime(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function toTrack(dto: SearchTrackDto): Track {
  return {
    ...dto,
    source: dto.source as Track["source"],
    kind: dto.kind ?? "song",
  };
}

function TransportIcon({ name }: { name: "prev" | "next" | "play" | "pause" }) {
  if (name === "prev") {
    return (
      <svg viewBox="0 0 24 24" className="size-4" fill="currentColor">
        <path d="M6 5h2v14H6zM20 5v14L9 12z" />
      </svg>
    );
  }
  if (name === "next") {
    return (
      <svg viewBox="0 0 24 24" className="size-4" fill="currentColor">
        <path d="M16 5h2v14h-2zM4 5v14l11-7z" />
      </svg>
    );
  }
  if (name === "pause") {
    return (
      <svg viewBox="0 0 24 24" className="size-[18px]" fill="currentColor">
        <path d="M7 5h4v14H7zM13 5h4v14h-4z" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" className="size-[18px] translate-x-px" fill="currentColor">
      <path d="M8 5v14l11-7z" />
    </svg>
  );
}

export function MiniPlayer({ onExpand }: { onExpand: () => void }) {
  const {
    current,
    isPlaying,
    resolving,
    progressMs,
    audioDuration,
    togglePlay,
    previous,
    next,
    playTrack,
  } = usePlayer();
  const { jamendoClientId, youtubeApiKey, pipedInstance, region } =
    useSettings();
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [results, setResults] = useState<Track[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "done" | "error">(
    "idle",
  );

  const keys = useMemo(
    () => ({
      jamendoClientId: jamendoClientId.trim() || undefined,
      youtubeApiKey: youtubeApiKey.trim() || undefined,
      pipedInstance: pipedInstance.trim() || undefined,
    }),
    [jamendoClientId, youtubeApiKey, pipedInstance],
  );

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(query.trim()), 240);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    if (!expanded || debounced.length < 2) {
      setResults([]);
      setStatus("idle");
      return;
    }
    let cancelled = false;
    setStatus("loading");
    searchSource(debounced, "youtube", keys, 8, region)
      .then((res) => {
        if (cancelled) return;
        setResults(res.tracks.slice(0, 6).map(toTrack));
        setStatus("done");
      })
      .catch(() => {
        if (!cancelled) {
          setResults([]);
          setStatus("error");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, debounced, keys, region]);

  useEffect(() => {
    void setMiniPanel(expanded).catch(() => undefined);
  }, [expanded]);

  const leaveMini = () => {
    void setMiniModeWindow(false)
      .catch(() => undefined)
      .finally(onExpand);
  };

  const isLive = current?.source === "radio";
  const duration = audioDuration || current?.durationMs || 0;
  const pct = duration > 0 ? Math.min(100, (progressMs / duration) * 100) : 0;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--accent-faint)] p-2.5">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[20px] border border-white/80 bg-white/90 shadow-[0_18px_50px_-12px_rgba(15,23,42,0.22)] backdrop-blur-2xl">
        <div
          data-tauri-drag-region
          className="flex h-8 shrink-0 select-none items-center gap-2 px-3"
        >
          <div data-tauri-drag-region className="flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-[var(--accent)]" />
            <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-surface-35">
              Dholak
            </span>
          </div>
          <div className="ml-auto flex items-center gap-0.5">
            <button
              onClick={() => setExpanded((v) => !v)}
              className={clsx(
                "grid size-6 place-items-center rounded-full transition-colors",
                expanded
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-surface-50 hover:bg-[var(--surface-hover)] hover:text-surface-90",
              )}
              title={expanded ? "Hide search" : "Search and play more songs"}
            >
              <svg
                viewBox="0 0 24 24"
                className="size-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
              >
                <path d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z" />
              </svg>
            </button>
            <button
              onClick={leaveMini}
              className="grid size-6 place-items-center rounded-full text-surface-50 transition-colors hover:bg-[var(--surface-hover)] hover:text-surface-90"
              title="Expand to full player"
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
                <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
              </svg>
            </button>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5 px-3 pb-2">
          <div className="relative size-12 shrink-0 overflow-hidden rounded-xl bg-[var(--accent-faint)] ring-1 ring-black/5">
            {current?.coverUrl ? (
              <img
                src={current.coverUrl}
                alt=""
                className="size-full object-cover"
                draggable={false}
              />
            ) : (
              <div className="grid size-full place-items-center text-[var(--accent)]">
                <svg
                  viewBox="0 0 24 24"
                  className="size-5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                >
                  <path d="M9 18V5l12-2v13" />
                  <circle cx="6" cy="18" r="3" />
                  <circle cx="18" cy="16" r="3" />
                </svg>
              </div>
            )}
            {resolving && (
              <div className="absolute inset-0 grid place-items-center bg-white/70">
                <svg
                  viewBox="0 0 24 24"
                  className="size-4 animate-spin text-[var(--accent)]"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                >
                  <path d="M21 12a9 9 0 11-9-9" />
                </svg>
              </div>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-bold text-surface-90">
              {current?.title ?? "Nothing playing"}
            </div>
            <div className="truncate text-[11.5px] font-medium text-surface-50">
              {current?.artist ?? "Search for a song to start"}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              onClick={previous}
              className="grid size-8 place-items-center rounded-full text-surface-70 transition-colors hover:bg-[var(--surface-hover)] hover:text-surface-90"
              title="Previous"
              aria-label="Previous track"
            >
              <TransportIcon name="prev" />
            </button>
            <button
              onClick={togglePlay}
              className="grid size-9 place-items-center rounded-full bg-[var(--accent)] text-white shadow-[0_6px_18px_-4px_var(--accent-glow)] transition-transform hover:scale-105 active:scale-95"
              title={isPlaying ? "Pause" : "Play"}
              aria-label={isPlaying ? "Pause" : "Play"}
              aria-pressed={isPlaying}
            >
              <TransportIcon name={isPlaying ? "pause" : "play"} />
            </button>
            <button
              onClick={next}
              className="grid size-8 place-items-center rounded-full text-surface-70 transition-colors hover:bg-[var(--surface-hover)] hover:text-surface-90"
              title="Next"
              aria-label="Next track"
            >
              <TransportIcon name="next" />
            </button>
          </div>
        </div>

        <div className="mx-3 flex shrink-0 items-center gap-2 pb-1.5">
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--surface-hover)]">
            <div
              className={clsx(
                "h-full rounded-full bg-[var(--accent)] transition-[width] duration-300",
                isLive && "w-full animate-pulse",
              )}
              style={isLive ? undefined : { width: `${pct}%` }}
            />
          </div>
          <span className="w-8 text-right text-[9.5px] font-semibold tabular-nums text-surface-35">
            {isLive ? "LIVE" : formatTime(progressMs)}
          </span>
        </div>

        {expanded && (
          <div className="flex min-h-0 flex-1 flex-col border-t border-black/5 px-3 pb-3 pt-2">
            <div className="flex h-9 shrink-0 items-center gap-2 rounded-full border border-black/5 bg-[var(--surface-hover)] px-3">
              <svg
                viewBox="0 0 24 24"
                className="size-3.5 shrink-0 text-surface-50"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <path d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z" />
              </svg>
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search songs to play next…"
                className="min-w-0 flex-1 bg-transparent text-[12px] font-medium text-surface-90 outline-none placeholder:text-surface-35"
              />
              {query && (
                <button
                  onClick={() => setQuery("")}
                  className="text-[10px] font-semibold text-surface-35 hover:text-surface-90"
                >
                  Clear
                </button>
              )}
            </div>

            <div className="mt-2 min-h-0 flex-1 overflow-y-auto">
              {status === "loading" ? (
                <div className="flex items-center gap-2 px-2 py-3 text-[11.5px] font-medium text-surface-50">
                  <svg
                    viewBox="0 0 24 24"
                    className="size-3.5 animate-spin text-[var(--accent)]"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                  >
                    <path d="M21 12a9 9 0 11-9-9" />
                  </svg>
                  Searching…
                </div>
              ) : status === "error" ? (
                <p className="px-2 py-3 text-[11.5px] text-surface-50">
                  Search failed. Check your connection.
                </p>
              ) : results.length > 0 ? (
                <div className="space-y-1">
                  {results.map((track) => (
                    <button
                      key={track.id}
                      onClick={() => playTrack(track, results)}
                      className={clsx(
                        "flex w-full items-center gap-2.5 rounded-xl p-1.5 text-left transition-colors hover:bg-[var(--surface-hover)]",
                        current?.id === track.id && "bg-[var(--accent-faint)]",
                      )}
                    >
                      <div className="size-8 shrink-0 overflow-hidden rounded-lg bg-[var(--surface-hover)]">
                        {track.coverUrl ? (
                          <img
                            src={track.coverUrl}
                            alt=""
                            className="size-full object-cover"
                            draggable={false}
                          />
                        ) : null}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div
                          className={clsx(
                            "truncate text-[11.5px] font-semibold",
                            current?.id === track.id
                              ? "text-[var(--accent)]"
                              : "text-surface-90",
                          )}
                        >
                          {track.title}
                        </div>
                        <div className="truncate text-[10px] text-surface-50">
                          {track.artist}
                        </div>
                      </div>
                      <span className="text-[9.5px] font-semibold tabular-nums text-surface-35">
                        {track.durationMs > 0
                          ? formatTime(track.durationMs)
                          : "—"}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="px-2 py-4 text-[11.5px] leading-relaxed text-surface-50">
                  {debounced.length < 2
                    ? "Type at least two characters. Results play here without leaving the widget."
                    : "No results. Try another song."}
                </div>
              )}
            </div>
            <p className="shrink-0 pt-1.5 text-center text-[9px] font-medium text-surface-35">
              Mini player stays on top · search below
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
