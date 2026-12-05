import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { clsx } from "clsx";
import {
  usePlayer,
  resolveTrackStreamMeta,
  canResolveOrPlay,
  type Track,
} from "../stores/player";
import { useLibrary } from "../stores/library";
import { useToast } from "../stores/toast";
import { sourceById } from "../services/sources";
import { downloadTrack } from "../lib/api";
import { openUrl } from "@tauri-apps/plugin-opener";
import { EqualizerBars } from "./TrackRow";
import { useNavigation } from "../stores/navigation";

export function formatDuration(ms: number) {
  if (!ms || ms <= 0) return "—";
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

/** Older Apple history entries persisted the 30s preview time. Don't keep
 * presenting that as the song's real length after the full-track fix. */
export function formatTrackDuration(track: Pick<Track, "durationMs" | "source">) {
  if (track.source === "radio") return "LIVE";
  if ((track.source === "apple" || track.source === "itunes") && track.durationMs > 0 && track.durationMs <= 35_000) {
    return "—";
  }
  return formatDuration(track.durationMs);
}

export function SourceBadge({
  source,
  kind,
}: {
  source: string;
  kind?: string;
}) {
  const def = sourceById(source);
  if (!def) return null;
  const label =
    source === "youtube"
      ? kind === "video"
        ? "YouTube"
        : "YouTube Music"
      : def.label;
  return (
    <span className="rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-surface-50">
      {label}
    </span>
  );
}

const VARIANT_CHIP_RE =
  /\(([^)]*(?:remix|acoustic|unplugged|live|demo|edit|version|remaster|reprise|extended|instrumental|radio edit|slowed|sped up|cover|tribute|karaoke|session|lofi|piano|orchestral)[^)]*)\)/i;

export function versionTag(title: string): string | null {
  const m = title.match(VARIANT_CHIP_RE);
  if (!m) return null;
  const tag = m[1].trim();
  return tag.length > 0 && tag.length <= 28 ? tag : null;
}

/** Small version chip so alternates read as versions, not duplicates. */
export function VersionBadge({ title }: { title: string }) {
  const tag = versionTag(title);
  if (!tag) return null;
  return (
    <span
      title={`Version: ${tag}`}
      className="inline-flex max-w-28 shrink-0 truncate items-center rounded-md border border-white/10 bg-white/[0.05] px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wide text-surface-50"
    >
      {tag}
    </span>
  );
}

export function OfficialBadge() {
  return (
    <span
      title="Official release"
      className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-emerald-400/25 bg-emerald-400/10 px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wide text-emerald-300"
    >
      <svg
        viewBox="0 0 24 24"
        className="size-2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M20 6L9 17l-5-5" />
      </svg>
      Official
    </span>
  );
}

/**
 * Honest stream-quality label. Only describes what the resolver verified:
 * codec from the MIME type, bitrate in kbps when reported. Returns null when
 * nothing is known so callers show no badge instead of inventing one.
 */
export function formatStreamQuality(
  codec: string | null | undefined,
  bitrate: number | null | undefined,
  via: string | null | undefined,
  live = false,
): string | null {
  if (live) return "Live Radio";
  const v = (via ?? "").toLowerCase();
  if (v === "preview" || v === "itunes-preview") return "Preview";
  const kbps =
    typeof bitrate === "number" && bitrate > 0 ? Math.round(bitrate / 1000) : 0;
  if (codec && kbps > 0) return `${codec} · ${kbps} kbps`;
  if (codec) return codec;
  if (kbps > 0) return `${kbps} kbps`;
  if (v === "local") return "Offline file";
  return null;
}

/** Plain-language resolver path for tooltips and the Now Playing stage. */
export function describeVia(via: string | null | undefined): string {
  switch ((via ?? "").toLowerCase()) {
    case "innertube":
      return "YouTube direct";
    case "alternate":
      return "Alternate upload";
    case "yt-dlp":
      return "yt-dlp extraction";
    case "piped":
      return "Piped";
    case "cache":
      return "Cached stream";
    case "preloaded":
      return "Buffered stream";
    case "direct":
      return "Direct file";
    case "offline":
      return "Offline (Saved locally)";
    case "local":
      return "Offline file";
    case "full-match":
      return "Catalog match";
    case "preview":
    case "itunes-preview":
      return "Preview clip";
    default:
      return via || "Unknown source";
  }
}

export function formatViews(views?: number) {
  if (!views || views <= 0) return "";
  if (views >= 1_000_000_000) {
    return `${(views / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}B views`;
  }
  if (views >= 1_000_000) {
    return `${(views / 1_000_000).toFixed(1).replace(/\.0$/, "")}M views`;
  }
  if (views >= 1_000) {
    return `${(views / 1_000).toFixed(1).replace(/\.0$/, "")}K views`;
  }
  return `${views} views`;
}

/** Shared per-track action state + handlers. Used by TrackCard and TrackRow. */
export interface TrackActions {
  isFav: boolean;
  downloadingId: string | null;
  radioing: boolean;
  menuOpen: boolean;
  newPlaylistName: string;
  setNewPlaylistName: (v: string) => void;
  toggleFav: () => void;
  handleDownload: () => void;
  handleRadio: () => void;
  handleShare: () => void;
  playNext: () => void;
  toggleMenu: () => void;
  closeMenu: () => void;
  addToNewPlaylist: () => void;
  toast: (msg: string) => void;
}

export function useTrackActions(
  track: Track,
  onToast?: (msg: string) => void,
): TrackActions {
  const { startRadio, playNext } = usePlayer();
  const {
    favorites,
    toggleFavorite,
    createPlaylist,
    addToPlaylist,
    addDownload,
  } = useLibrary();
  const globalToast = useToast((s) => s.showToast);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [radioing, setRadioing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState("");

  const toast = useCallback(
    (msg: string) => {
      if (onToast) onToast(msg);
      else globalToast(msg);
    },
    [onToast, globalToast],
  );
  const isFav = favorites.some((f) => f.id === track.id);

  const handleDownload = useCallback(async () => {
    if (track.source === "radio") {
      toast("Live radio cannot be downloaded");
      return;
    }
    setDownloadingId(track.id);
    try {
      const meta = await resolveTrackStreamMeta(track);
      if (!meta?.url) {
        toast("Could not resolve a stream for this track");
        return;
      }
      const dl = await downloadTrack(
        meta.url,
        track.title,
        track.artist,
        meta.mimeType,
      );
      addDownload({
        trackId: track.id,
        title: dl.title,
        artist: dl.artist,
        album: track.album,
        coverUrl: track.coverUrl,
        durationMs: track.durationMs,
        path: dl.path,
        format: dl.format,
        sizeBytes: dl.sizeBytes,
      });
      toast(`Downloaded "${track.title}" for offline play`);
    } catch (error) {
      const message = String(error).replace(/^Error: /, "").slice(0, 140);
      toast(`Download failed: ${message}`);
    } finally {
      setDownloadingId(null);
    }
  }, [track, toast, addDownload]);

  const handleRadio = useCallback(async () => {
    if (track.source === "radio") {
      toast("This station is already live");
      return;
    }
    if (radioing) return;
    setRadioing(true);
    try {
      await startRadio(track);
      toast(`Started YouTube radio from "${track.title}"`);
    } catch {
      toast("Could not find related tracks");
    } finally {
      setRadioing(false);
    }
  }, [track, radioing, startRadio, toast]);

  const handleShare = useCallback(async () => {
    const text = `\u266B ${track.title} \u2014 ${track.artist}`;
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied track name to share");
    } catch {
      toast("Copy not available");
    }
  }, [track, toast]);

  const addToNewPlaylist = useCallback(() => {
    const id = createPlaylist(newPlaylistName || "New playlist");
    addToPlaylist(id, track);
    setNewPlaylistName("");
    setMenuOpen(false);
    toast("Added to new playlist");
  }, [newPlaylistName, track, createPlaylist, addToPlaylist, toast]);

  return {
    isFav,
    downloadingId,
    radioing,
    menuOpen,
    newPlaylistName,
    setNewPlaylistName,
    toggleFav: () => {
      toggleFavorite(track);
      toast(isFav ? "Removed from Favorites" : "Added to Favorites");
    },
    handleDownload,
    handleRadio,
    handleShare,
    playNext: () => {
      playNext(track);
      setMenuOpen(false);
      toast(`Playing "${track.title}" next`);
    },
    toggleMenu: () => setMenuOpen((o) => !o),
    closeMenu: () => setMenuOpen(false),
    addToNewPlaylist,
    toast,
  };
}

export function PlaylistMenu({
  actions,
  track,
  className,
}: {
  actions: TrackActions;
  track: Track;
  className?: string;
}) {
  const { playlists, addToPlaylist } = useLibrary();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        actions.closeMenu();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") actions.closeMenu();
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [actions]);

  return (
    <div
      ref={menuRef}
      className={clsx(
        "glass absolute right-3 top-14 z-30 w-64 rounded-xl p-2 shadow-2xl",
        className,
      )}
    >
      <button
        onClick={() => {
          actions.playNext();
          actions.closeMenu();
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] text-surface-50 hover:bg-white/5 hover:text-surface-90"
      >
        <svg
          viewBox="0 0 24 24"
          className="size-3.5 shrink-0 opacity-60"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        >
          <path d="M4 6h16M4 12h12M4 18h8M20 16v6M17 19h6" />
        </svg>
        <span>Play next in queue</span>
      </button>
      {(track.videoId || track.id.startsWith("youtube:")) && (
        <button
          onClick={() => {
            const id = track.videoId || track.id.replace(/^youtube:/, "");
            void openUrl(`https://www.youtube.com/watch?v=${id}`);
            actions.closeMenu();
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] text-surface-50 hover:bg-white/5 hover:text-surface-90"
        >
          <svg
            viewBox="0 0 24 24"
            className="size-3.5 shrink-0 opacity-60"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M14 3h7v7M21 3l-9 9M10 5H5a2 2 0 00-2 2v12a2 2 0 002 2h12a2 2 0 002-2v-5" />
          </svg>
          <span>Open on YouTube</span>
        </button>
      )}
      <div className="mt-1 border-t border-white/5 px-2 pb-1.5 pt-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-surface-35">
        Add to playlist
      </div>
      <div className="max-h-44 overflow-y-auto">
        {playlists.length === 0 && (
          <p className="px-2 py-1 text-[12px] text-surface-35">
            No playlists yet — create one below
          </p>
        )}
        {playlists.map((p) => (
          <button
            key={p.id}
            onClick={() => {
              addToPlaylist(p.id, track);
              actions.closeMenu();
              actions.toast(`Added to "${p.name}"`);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] text-surface-50 hover:bg-white/5 hover:text-surface-90"
          >
            <svg
              viewBox="0 0 24 24"
              className="size-3.5 shrink-0 opacity-60"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              <path d="M9 18V5l12-2v13" />
              <circle cx="6" cy="18" r="3" />
              <circle cx="18" cy="16" r="3" />
            </svg>
            <span className="truncate">{p.name}</span>
          </button>
        ))}
      </div>
      <div className="mt-1 flex items-center gap-1.5 border-t border-white/5 pt-1.5">
        <input
          value={actions.newPlaylistName}
          onChange={(e) => actions.setNewPlaylistName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") actions.addToNewPlaylist();
          }}
          placeholder="New playlist name…"
          className="h-8 min-w-0 flex-1 rounded-lg bg-white/5 px-2 text-[12px] text-surface-90 outline-none placeholder:text-surface-35"
        />
        <button
          onClick={actions.addToNewPlaylist}
          className="grid size-8 shrink-0 place-items-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent-faint)]"
          title="Create and add"
          aria-label={`Create a new playlist and add ${track.title}`}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>
    </div>
  );
}

interface TrackCardProps {
  track: Track;
  /** Queue to play this track inside (defaults to the single track). */
  queue?: Track[];
  onToast?: (msg: string) => void;
  className?: string;
}

export function TrackCard({
  track,
  queue,
  onToast,
  className,
}: TrackCardProps) {
  const { current, isPlaying, resolving, playTrack, togglePlay } = usePlayer();
  const actions = useTrackActions(track, onToast);
  const playQueue = queue ?? [track];
  const isActive = current?.id === track.id;
  const playable = canResolveOrPlay(track);

  const handlePlayClick = () => {
    // Non-playable tracks must not silently swallow the click: say so instead.
    if (!playable) {
      actions.toast(`"${track.title}" is unavailable — no playable audio found`);
      return;
    }
    if (isActive) {
      togglePlay();
    } else {
      playTrack(track, playQueue);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      className={clsx(
        "group relative rounded-2xl p-3 transition-colors",
        isActive
          ? "bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/30"
          : "bg-white/[0.03] hover:bg-white/[0.06]",
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <div className="relative grid size-14 shrink-0 place-items-center overflow-hidden rounded-xl bg-[var(--accent-faint)]">
          {track.coverUrl ? (
            <img
              src={track.coverUrl}
              alt=""
              className="size-full object-cover"
              draggable={false}
              loading="lazy"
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
          {playable && (
            <button
              onClick={handlePlayClick}
              className={clsx(
                "absolute inset-0 grid place-items-center bg-black/45 transition-opacity",
                isActive ? "opacity-100" : "opacity-0 group-hover:opacity-100",
              )}
              aria-label={isActive && isPlaying ? "Pause" : `Play ${track.title}`}
              title={isActive && isPlaying ? "Pause" : "Play now"}
            >
              {isActive && resolving ? (
                <svg
                  viewBox="0 0 24 24"
                  className="size-5 animate-spin text-white"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                >
                  <path d="M21 12a9 9 0 11-9-9" />
                </svg>
              ) : isActive && isPlaying ? (
                <svg viewBox="0 0 24 24" className="size-6 text-white" fill="currentColor">
                  <path d="M7 5h4v14H7zM13 5h4v14h-4z" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" className="size-6 text-white" fill="currentColor">
                  <path d="M8 5v14l11-7z" />
                </svg>
              )}
            </button>
          )}
          {!playable && (
            <span className="absolute inset-0 grid place-items-center bg-black/55">
              <span className="rounded-md bg-black/70 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-surface-35">
                Unavailable
              </span>
            </span>
          )}
        </div>
        <div
          onClick={handlePlayClick}
          className={clsx(
            "min-w-0 flex-1",
            playable ? "cursor-pointer" : "cursor-not-allowed",
          )}
          aria-label={
            playable
              ? isActive && isPlaying
                ? `Pause ${track.title}`
                : `Play ${track.title}`
              : `${track.title} is unavailable`
          }
        >
          <div className="truncate text-[13px] font-semibold text-surface-90">
            {track.title}
          </div>
          <div
            onClick={(e) => {
              e.stopPropagation();
              useNavigation.getState().openArtist(track.artist);
            }}
            className="truncate text-[12px] text-surface-50 hover:text-surface-90 hover:underline cursor-pointer"
            title={`View ${track.artist}`}
          >
            {track.artist}
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            {isActive && (
              <EqualizerBars
                active={isPlaying}
                className="h-3.5 shrink-0"
                ariaLabel={isPlaying ? "Now playing" : "Selected track"}
              />
            )}
            <SourceBadge source={track.source} kind={track.kind} />
            {track.official && <OfficialBadge />}
            <span className="text-[10.5px] tabular-nums text-surface-35">
              {formatTrackDuration(track)}
            </span>
            {track.kind === "video" && track.views ? (
              <span className="truncate text-[10.5px] text-surface-35">
                {formatViews(track.views)}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {/* Actions */}
      <div className="mt-3 flex items-center gap-1">
        <button
          onClick={actions.toggleFav}
          className={clsx(
            "grid size-8 place-items-center rounded-lg transition-colors",
            actions.isFav
              ? "text-[var(--accent)]"
              : "text-surface-50 hover:bg-white/5 hover:text-surface-90",
          )}
          title={actions.isFav ? "Remove from favorites" : "Add to favorites"}
          aria-label={actions.isFav ? "Remove from favorites" : "Add to favorites"}
          aria-pressed={actions.isFav}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            fill={actions.isFav ? "currentColor" : "none"}
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
          >
            <path d="M12 21s-7.5-4.7-9.5-9C1.2 9.2 2.7 6 5.8 6c2 0 3.4 1.2 4.2 2.4h4C14.8 7.2 16.2 6 18.2 6c3.1 0 4.6 3.2 3.3 6-2 4.3-9.5 9-9.5 9z" />
          </svg>
        </button>

        <button
          onClick={actions.toggleMenu}
          className="grid size-8 place-items-center rounded-lg text-surface-50 transition-colors hover:bg-white/5 hover:text-surface-90"
          title="Queue or add to playlist"
          aria-label="Queue or add to playlist"
          aria-expanded={actions.menuOpen}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>

        <button
          onClick={actions.handleDownload}
          disabled={
            !playable ||
            actions.downloadingId === track.id ||
            track.source === "radio"
          }
          className="grid size-8 place-items-center rounded-lg text-surface-50 transition-colors hover:bg-white/5 hover:text-surface-90 disabled:opacity-40"
          title={
            track.source === "radio"
              ? "Live radio cannot be downloaded"
              : "Download offline audio"
          }
          aria-label={
            track.source === "radio"
              ? "Live radio cannot be downloaded"
              : "Download offline audio"
          }
        >
          {actions.downloadingId === track.id ? (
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
          ) : (
            <svg
              viewBox="0 0 24 24"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 21h16" />
            </svg>
          )}
        </button>

        <button
          onClick={actions.handleRadio}
          disabled={actions.radioing || track.source === "radio"}
          className="grid size-8 place-items-center rounded-lg text-surface-50 transition-colors hover:bg-white/5 hover:text-surface-90 disabled:opacity-40"
          title={
            track.source === "radio"
              ? "This is already a live station"
              : "Start multi-artist radio from this track"
          }
          aria-label={
            track.source === "radio"
              ? "This is already a live station"
              : "Start multi-artist radio from this track"
          }
        >
          {actions.radioing ? (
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
          ) : (
            <svg
              viewBox="0 0 24 24"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4.9 19.1a10 10 0 010-14.2M19.1 4.9a10 10 0 010 14.2M8.5 15.5a5 5 0 010-7M15.5 8.5a5 5 0 010 7" />
              <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
            </svg>
          )}
        </button>

        <span className="ml-auto text-[10.5px] font-medium text-surface-35">
          {isActive && isPlaying ? (
            <span className="text-[var(--accent)]">playing</span>
          ) : playable ? (
            "full audio"
          ) : (
            "unavailable"
          )}
        </span>
      </div>

      {actions.menuOpen && <PlaylistMenu actions={actions} track={track} />}
    </motion.div>
  );
}
