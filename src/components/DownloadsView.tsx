import { useMemo, useState } from "react";
import { openPath } from "@tauri-apps/plugin-opener";
import { clsx } from "clsx";
import { useLibrary } from "../stores/library";
import { usePlayer, type Track } from "../stores/player";
import { useToast } from "../stores/toast";
import { deleteDownload } from "../lib/api";
import { formatDuration } from "./TrackCard";

function formatBytes(bytes: number) {
  if (!bytes) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function DownloadsView() {
  const { downloads, removeDownload } = useLibrary();
  const { current, isPlaying, playLocal, togglePlay } = usePlayer();
  const showToast = useToast((s) => s.showToast);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const totalBytes = downloads.reduce((sum, d) => sum + d.sizeBytes, 0);

  const localQueue = useMemo<Track[]>(
    () =>
      downloads
        // Skip partially written/zero-byte files: they carry no usable
        // duration and would play as a 0:00 track that advances instantly.
        .filter((d) => (d.durationMs ?? 0) > 0 && d.sizeBytes > 0)
        .map((d) => ({
          // Identity comes from the download id, not the path — a re-download
          // to the same filename must not collide with the previous entry.
          id: `local:${d.id}`,
          title: d.title,
          artist: d.artist,
          album: d.album,
          coverUrl: d.coverUrl,
          durationMs: d.durationMs ?? 0,
          source: "local",
          streamUrl: d.path,
        })),
    [downloads],
  );

  const handlePlay = (trackId: string) => {
    const track = localQueue.find((t) => t.id === trackId);
    if (!track) return;
    if (current?.id === track.id) {
      togglePlay();
    } else {
      playLocal(track, localQueue);
    }
  };

  const handleRemove = async (d: (typeof downloads)[number]) => {
    setRemovingId(d.id);
    try {
      await deleteDownload(d.path);
    } catch {
      // The file is locked or already gone. Keep the row so the list still
      // matches what is on disk, and tell the user instead of failing silently.
      showToast(`Couldn't delete "${d.title}" — the file may be in use`);
      return;
    } finally {
      setRemovingId(null);
    }
    removeDownload(d.id);
    showToast(`Deleted "${d.title}" from disk`);
  };

  return (
    <div className="flex h-full flex-col px-8 pt-8">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-surface-90">
            Downloads
          </h1>
          <p className="mt-1 text-[13.5px] text-surface-50">
            Offline audio files saved to your Downloads/Dholak folder — each
            in its real container, with its size on disk.
          </p>
        </div>
        {downloads.length > 0 && (
          <div className="flex items-center gap-4">
            <button
              onClick={() => {
                const first = localQueue[0];
                if (first) handlePlay(first.id);
              }}
              className="flex items-center gap-1.5 rounded-full bg-surface-90 px-3.5 py-1.5 text-[12px] font-semibold text-ink-950 transition-transform hover:scale-[1.03]"
            >
              <svg viewBox="0 0 24 24" className="size-3.5" fill="currentColor">
                <path d="M8 5v14l11-7z" />
              </svg>
              Play All Offline
            </button>
            <div className="text-right">
              <div className="text-[13px] font-semibold text-surface-90">
                {formatBytes(totalBytes)}
              </div>
              <div className="text-[11px] text-surface-35">on disk</div>
            </div>
          </div>
        )}
      </div>

      <div className="mt-6 min-h-0 flex-1 overflow-y-auto pb-8">
        {downloads.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <div className="grid size-14 place-items-center rounded-2xl bg-[var(--accent-faint)]">
              <svg
                viewBox="0 0 24 24"
                className="size-6 text-[var(--accent)]"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 21h16" />
              </svg>
            </div>
            <p className="max-w-sm text-[13px] leading-relaxed text-surface-50">
              Download any track from Home, City Charts, or Search — it'll
              appear here with full offline queue playback.
            </p>
          </div>
        ) : (
          <div className="space-y-1">
            {downloads.map((d) => {
              const trackId = `local:${d.id}`;
              const isActive = current?.id === trackId;
              return (
                <div
                  key={d.id}
                  className={clsx(
                    "group flex items-center gap-3 rounded-xl px-3 py-2 transition-colors",
                    isActive
                      ? "bg-[var(--accent-soft)]"
                      : "hover:bg-white/[0.04]",
                  )}
                >
                  <button
                    onClick={() => handlePlay(trackId)}
                    className="relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg bg-[var(--accent-faint)] text-[var(--accent)]"
                    title={isActive && isPlaying ? "Pause" : "Play offline"}
                  >
                    {d.coverUrl ? (
                      <img
                        src={d.coverUrl}
                        alt=""
                        className="size-full object-cover"
                        draggable={false}
                      />
                    ) : (
                      <svg
                        viewBox="0 0 24 24"
                        className="size-4"
                        fill="currentColor"
                      >
                        <path d="M8 5v14l11-7z" />
                      </svg>
                    )}
                    <span className="absolute inset-0 grid place-items-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                      {isActive && isPlaying ? (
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
                  </button>

                  <div
                    onClick={() => handlePlay(trackId)}
                    className="min-w-0 flex-1 cursor-pointer"
                  >
                    <div
                      className={clsx(
                        "truncate text-[13px] font-medium",
                        isActive
                          ? "text-[var(--accent)] font-semibold"
                          : "text-surface-90",
                      )}
                    >
                      {d.title}
                    </div>
                    <div className="truncate text-[12px] text-surface-50">
                      {d.artist}
                    </div>
                  </div>

                  {d.durationMs ? (
                    <span className="hidden text-[11px] tabular-nums text-surface-35 sm:block">
                      {formatDuration(d.durationMs)}
                    </span>
                  ) : null}

                  {d.format && (
                    <span
                      title={`Saved as .${d.format} — the real container, not a renamed stream`}
                      className="hidden rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-medium uppercase sm:block"
                    >
                      {d.format}
                    </span>
                  )}

                  <span className="hidden text-[11.5px] text-surface-35 sm:block">
                    {formatBytes(d.sizeBytes)}
                  </span>

                  <button
                    onClick={() => openPath(d.path.replace(/[\\/][^\\/]+$/, ""))}
                    className="grid size-8 place-items-center rounded-lg text-surface-50 transition-colors hover:bg-white/5 hover:text-surface-90"
                    title="Show in folder"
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
                      <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
                    </svg>
                  </button>

                  <button
                    onClick={() => handleRemove(d)}
                    disabled={removingId === d.id}
                    className="grid size-8 place-items-center rounded-lg text-surface-50 transition-colors hover:bg-red-500/10 hover:text-red-400 disabled:opacity-40"
                    title="Remove from disk"
                  >
                    {removingId === d.id ? (
                      <svg
                        viewBox="0 0 24 24"
                        className="size-4 animate-spin"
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
                        <path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />
                      </svg>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
