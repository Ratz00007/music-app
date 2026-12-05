import { useRef } from "react";
import { clsx } from "clsx";
import {
  usePlayer,
  canResolveOrPlay,
  resolveTrackStream,
  type Track,
} from "../stores/player";
import { useNavigation } from "../stores/navigation";
import {
  OfficialBadge,
  PlaylistMenu,
  SourceBadge,
  VersionBadge,
  formatTrackDuration,
  formatViews,
  useTrackActions,
} from "./TrackCard";

interface TrackRowProps {
  track: Track;
  /** Queue to play this track inside (defaults to the single track). */
  queue?: Track[];
  /** Optional 1-based chart rank (e.g. 1..50 for Top 50 Dublin / NYC / Global). */
  rank?: number;
  /** Optional remove callback (used in Library / Playlist views). */
  onRemove?: () => void;
  onToast?: (msg: string) => void;
}

/** Small animated 3-bar equalizer — the shared now-playing indicator.
 *  Rendered only for the active track; `active` gates the animation so paused
 *  tracks show static bars instead of a moving one. Mirrors RadioView's bars. */
export function EqualizerBars({
  active,
  className,
  barClassName,
  ariaLabel,
}: {
  active: boolean;
  className?: string;
  /** Overrides the default bar width/color utilities. */
  barClassName?: string;
  ariaLabel?: string;
}) {
  return (
    <span
      className={clsx("flex items-end gap-[2.5px]", className)}
      role="img"
      aria-label={ariaLabel}
    >
      {[7, 12, 9, 14].map((height, index) => (
        <span
          key={index}
          className={clsx(
            "w-[3px] shrink-0 rounded-full bg-[var(--accent)]",
            active ? "animate-pulse" : "opacity-60",
            barClassName,
          )}
          style={{
            height,
            animationDelay: `${index * 120}ms`,
          }}
        />
      ))}
    </span>
  );
}

/** Dense list row — the whole row plays/pauses the track on click. */
export function TrackRow({
  track,
  queue,
  rank,
  onRemove,
  onToast,
}: TrackRowProps) {
  const { current, isPlaying, resolving, playTrack, togglePlay } = usePlayer();
  const actions = useTrackActions(track, onToast);
  const playQueue = queue ?? [track];
  const isActive = current?.id === track.id;
  const playable = canResolveOrPlay(track);
  const prefetchTimer = useRef<number | null>(null);

  const cancelPrefetch = () => {
    if (prefetchTimer.current != null) {
      window.clearTimeout(prefetchTimer.current);
      prefetchTimer.current = null;
    }
  };

  const schedulePrefetch = () => {
    if (!playable) return;
    cancelPrefetch();
    prefetchTimer.current = window.setTimeout(() => {
      prefetchTimer.current = null;
      void resolveTrackStream(track).catch(() => undefined);
    }, 300);
  };

  const handlePlay = () => {
    if (isActive) {
      togglePlay();
    } else {
      playTrack(track, playQueue);
    }
  };

  return (
    <div
      onMouseEnter={schedulePrefetch}
      onMouseLeave={cancelPrefetch}
      className={clsx(
        "group relative flex items-center gap-3 rounded-xl px-2.5 py-1.5 transition-colors",
        isActive ? "bg-[var(--accent-soft)]" : "hover:bg-white/[0.05]",
      )}
    >
      {rank != null && (
        <span
          className={clsx(
            "w-6 shrink-0 text-center text-[12px] font-bold tabular-nums",
            isActive
              ? "text-[var(--accent)]"
              : rank <= 3
                ? "text-surface-90"
                : "text-surface-35",
          )}
        >
          {String(rank).padStart(2, "0")}
        </span>
      )}

      <button
        onClick={handlePlay}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
        aria-label={
          isActive
            ? isPlaying
              ? `Pause ${track.title}`
              : `Play ${track.title}`
            : `Play ${track.title}`
        }
        aria-pressed={isActive && isPlaying}
        title={isActive && isPlaying ? "Pause" : `Play ${track.title}`}
      >
        <div className="relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg bg-[var(--accent-faint)]">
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
              className="size-4 text-[var(--accent)]"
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
          <span
            className={clsx(
              "absolute inset-0 grid place-items-center bg-black/45 transition-opacity",
              isActive ? "opacity-100" : "opacity-0 group-hover:opacity-100",
            )}
          >
            {isActive && resolving ? (
              <svg
                viewBox="0 0 24 24"
                className="size-4 animate-spin text-white"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
              >
                <path d="M21 12a9 9 0 11-9-9" />
              </svg>
            ) : isActive && isPlaying ? (
              <svg
                viewBox="0 0 24 24"
                className="size-4 text-white"
                fill="currentColor"
              >
                <path d="M7 5h4v14H7zM13 5h4v14h-4z" />
              </svg>
            ) : (
              <svg
                viewBox="0 0 24 24"
                className="size-4 text-white"
                fill="currentColor"
              >
                <path d="M8 5v14l11-7z" />
              </svg>
            )}
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            {isActive && (
              <EqualizerBars
                active={isPlaying}
                className="h-3.5 shrink-0"
                ariaLabel={isPlaying ? "Now playing" : "Selected track"}
              />
            )}
            <div
              className={clsx(
                "truncate text-[13px] font-medium",
                isActive ? "text-[var(--accent)] font-semibold" : "text-surface-90",
              )}
            >
              {track.title}
            </div>
            {track.official && <OfficialBadge />}
            <VersionBadge title={track.title} />
          </div>
          <div className="truncate text-[11.5px] text-surface-50">
            <span
              onClick={(e) => {
                e.stopPropagation();
                useNavigation.getState().openArtist(track.artist);
              }}
              className="cursor-pointer hover:text-surface-90 hover:underline"
              title={`View ${track.artist}`}
            >
              {track.artist}
            </span>
            {track.album && (
              <>
                {" · "}
                <span
                  onClick={(e) => {
                    e.stopPropagation();
                    useNavigation
                      .getState()
                      .openAlbum(track.album!, track.artist, undefined, track.coverUrl);
                  }}
                  className="cursor-pointer hover:text-surface-90 hover:underline"
                  title={`View album ${track.album}`}
                >
                  {track.album}
                </span>
              </>
            )}
            {track.kind === "video" && track.views
              ? ` · ${formatViews(track.views)}`
              : ""}
          </div>
        </div>
        <span className="hidden shrink-0 sm:block">
          <SourceBadge source={track.source} kind={track.kind} />
        </span>
      </button>

      <span className="shrink-0 text-[10.5px] tabular-nums text-surface-35">
        {formatTrackDuration(track)}
      </span>

      <div className="flex shrink-0 items-center gap-0.5">
        <button
          onClick={actions.toggleFav}
          className={clsx(
            "grid size-7 place-items-center rounded-lg transition-colors",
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
            className="size-3.5"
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
          className="grid size-7 place-items-center rounded-lg text-surface-50 transition-colors hover:bg-white/5 hover:text-surface-90"
          title="Queue or add to playlist"
          aria-label="Queue or add to playlist"
          aria-expanded={actions.menuOpen}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-3.5"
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
          className="grid size-7 place-items-center rounded-lg text-surface-50 transition-colors hover:bg-white/5 hover:text-surface-90 disabled:opacity-40"
          title={
            track.source === "radio"
              ? "Live radio cannot be downloaded"
              : "Download offline MP3"
          }
          aria-label={
            track.source === "radio"
              ? "Live radio cannot be downloaded"
              : "Download offline MP3"
          }
        >
          {actions.downloadingId === track.id ? (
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
          ) : (
            <svg
              viewBox="0 0 24 24"
              className="size-3.5"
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
          className="grid size-7 place-items-center rounded-lg text-surface-50 transition-colors hover:bg-white/5 hover:text-surface-90 disabled:opacity-40"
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
              className="size-3.5 animate-spin text-[var(--accent)]"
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
              className="size-3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4.9 19.1a10 10 0 010-14.2M19.1 4.9a10 10 0 010 14.2M8.5 15.5a5 5 0 010-7M15.5 8.5a5 5 0 010 7" />
              <circle
                cx="12"
                cy="12"
                r="1.2"
                fill="currentColor"
                stroke="none"
              />
            </svg>
          )}
        </button>

        {onRemove && (
          <button
            onClick={onRemove}
            className="grid size-7 place-items-center rounded-lg text-surface-35 transition-colors hover:bg-red-500/10 hover:text-red-400"
            title="Remove"
            aria-label={`Remove ${track.title} from this list`}
          >
            <svg
              viewBox="0 0 24 24"
              className="size-3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        )}
      </div>

      {actions.menuOpen && (
        <PlaylistMenu
          actions={actions}
          track={track}
          className="right-2 top-9"
        />
      )}
    </div>
  );
}
