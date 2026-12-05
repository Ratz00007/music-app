import { motion } from "motion/react";
import { usePlayer, type Track } from "../stores/player";
import { SourceBadge, formatDuration } from "./TrackCard";
import { EqualizerBars } from "./TrackRow";

export function QueuePanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { queue, queueIndex, current, isPlaying, playAt, removeAt, moveInQueue, clearQueue } =
    usePlayer();

  if (!open) return null;

  const upcoming = queue.slice(queueIndex + 1);

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <motion.div
        initial={{ opacity: 0, y: 12, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.16, ease: "easeOut" }}
        className="glass fixed bottom-24 right-4 z-50 flex max-h-[60vh] w-[400px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-white/5 px-4 py-3">
          <div className="min-w-0">
            <h3 className="text-[14px] font-bold tracking-tight text-surface-90">Queue</h3>
            <p className="truncate text-[11px] text-surface-35">
              {queue.length} track{queue.length === 1 ? "" : "s"} · {upcoming.length} up next
            </p>
          </div>
          {queue.length > 1 && (
            <button
              onClick={clearQueue}
              className="shrink-0 rounded-lg px-2 py-1 text-[11.5px] font-semibold text-surface-50 transition-colors hover:bg-white/5 hover:text-red-400"
              aria-label="Clear queue"
            >
              Clear queue
            </button>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {!current && (
            <p className="px-3 py-6 text-center text-[12.5px] text-surface-35">
              Nothing in the queue — play a track or add with “Play next”.
            </p>
          )}

          {current && (
            <>
              <div className="px-2 pb-1 pt-1 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-surface-35">
                Now playing
              </div>
              <QueueRow track={current} isCurrent isPlaying={isPlaying} />
            </>
          )}

          {current && (
            <div className="px-2 pb-1 pt-2.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-surface-35">
              Next up
            </div>
          )}

          {current && upcoming.length === 0 && (
            <p className="px-3 py-3 text-[12px] text-surface-35">
              End of queue — radio will extend it with related tracks.
            </p>
          )}

          {upcoming.map((t, i) => {
            const index = queueIndex + 1 + i;
            return (
              <QueueRow
                key={t.id}
                track={t}
                index={index}
                canUp={index > queueIndex + 1}
                canDown={index < queue.length - 1}
                onPlay={() => playAt(index)}
                onUp={() => moveInQueue(index, index - 1)}
                onDown={() => moveInQueue(index, index + 1)}
                onRemove={() => removeAt(index)}
              />
            );
          })}
        </div>
      </motion.div>
    </>
  );
}

function QueueRow({
  track,
  isCurrent,
  isPlaying,
  canUp,
  canDown,
  onPlay,
  onUp,
  onDown,
  onRemove,
}: {
  track: Track;
  isCurrent?: boolean;
  isPlaying?: boolean;
  index?: number;
  canUp?: boolean;
  canDown?: boolean;
  onPlay?: () => void;
  onUp?: () => void;
  onDown?: () => void;
  onRemove?: () => void;
}) {
  const row = (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <div className="relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg bg-[var(--accent-faint)]">
        {track?.coverUrl ? (
          <img src={track.coverUrl} alt="" className="size-full object-cover" draggable={false} />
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
        {isCurrent && (
          <span className="absolute bottom-0.5 right-0.5 grid size-3.5 place-items-center rounded-full bg-[var(--accent)]">
            <EqualizerBars
              active={Boolean(isPlaying)}
              className="h-2 gap-[1px]"
              barClassName="!w-[2px]"
              ariaLabel={isPlaying ? "Now playing" : "Selected track"}
            />
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12.5px] font-medium text-surface-90">{track?.title}</div>
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[11px] text-surface-50">{track?.artist}</span>
          <SourceBadge source={track?.source ?? ""} />
        </div>
      </div>
      <span className="shrink-0 text-[10.5px] tabular-nums text-surface-35">
        {formatDuration(track?.durationMs ?? 0)}
      </span>
    </div>
  );

  if (isCurrent) {
    return <div className="flex items-center gap-1 rounded-xl bg-white/[0.04] px-2 py-1.5">{row}</div>;
  }

  return (
    <div className="group flex items-center gap-1 rounded-xl px-2 py-1.5 transition-colors hover:bg-white/[0.04]">
      <button
        onClick={onPlay}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        title="Play now"
        aria-label={`Play ${track?.title ?? "track"} now`}
      >
        {row}
      </button>
      <div className="flex shrink-0 items-center gap-0.5">
        <button
          onClick={onUp}
          disabled={!canUp}
          className="grid size-7 place-items-center rounded-md text-surface-35 transition-colors hover:bg-white/5 hover:text-surface-90 disabled:invisible"
          title="Move up"
          aria-label={track?.title ? `Move ${track.title} up in queue` : "Move up"}
        >
          <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 15l6-6 6 6" />
          </svg>
        </button>
        <button
          onClick={onDown}
          disabled={!canDown}
          className="grid size-7 place-items-center rounded-md text-surface-35 transition-colors hover:bg-white/5 hover:text-surface-90 disabled:invisible"
          title="Move down"
          aria-label={track?.title ? `Move ${track.title} down in queue` : "Move down"}
        >
          <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
        <button
          onClick={onRemove}
          className="grid size-7 place-items-center rounded-md text-surface-35 transition-colors hover:bg-red-500/15 hover:text-red-400"
          title="Remove from queue"
          aria-label={track?.title ? `Remove ${track.title} from queue` : "Remove from queue"}
        >
          <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
    </div>
  );
}
