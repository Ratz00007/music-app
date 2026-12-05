import { useState, useMemo } from "react";
import { motion } from "motion/react";
import { clsx } from "clsx";
import { usePlayer, type Track } from "../stores/player";
import { useLibrary, type Playlist } from "../stores/library";
import { useToast } from "../stores/toast";
import { downloadTrack, deleteDownload } from "../lib/api";
import { resolveTrackStreamMeta } from "../stores/player/streams";
import { TrackRow } from "./TrackRow";
import { formatDuration } from "./TrackCard";

interface Props {
  selectedPlaylistId: string | null;
  onOpenPlaylist: (id: string) => void;
  onBack: () => void;
}

function PlaylistDetail({
  playlist,
  onBack,
}: {
  playlist: Playlist;
  onBack: () => void;
}) {
  const { playTrack } = usePlayer();
  const { renamePlaylist, deletePlaylist, removeFromPlaylist, addDownload } =
    useLibrary();
  const showToast = useToast((s) => s.showToast);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(playlist.name);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<string | null>(null);

  const commitRename = () => {
    renamePlaylist(playlist.id, name);
    setEditing(false);
  };

  const handleDownloadAll = async () => {
    if (playlist.tracks.length === 0 || downloadingAll) return;
    setDownloadingAll(true);
    let successCount = 0;
    for (let i = 0; i < playlist.tracks.length; i++) {
      const track = playlist.tracks[i];
      setDownloadProgress(`${i + 1}/${playlist.tracks.length}`);
      try {
        const meta = await resolveTrackStreamMeta(track);
        if (meta?.url) {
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
          successCount++;
        }
      } catch {
        // Continue downloading the remaining tracks
      }
    }
    setDownloadingAll(false);
    setDownloadProgress(null);
    showToast(
      `Downloaded ${successCount} of ${playlist.tracks.length} tracks offline`,
    );
  };

  return (
    <div className="flex h-full flex-col px-8 pt-8">
      <div className="flex items-center gap-3">
        <button
          onClick={onBack}
          className="grid size-8 place-items-center rounded-lg text-surface-50 transition-colors hover:bg-white/5 hover:text-surface-90"
          title="Back to library"
        >
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <path d="M15 6l-6 6 6 6" />
          </svg>
        </button>
        {editing ? (
          <div className="flex items-center gap-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitRename();
                if (e.key === "Escape") setEditing(false);
              }}
              autoFocus
              className="h-9 w-56 rounded-lg bg-white/5 px-3 text-[15px] font-semibold text-surface-90 outline-none"
            />
            <button
              onClick={commitRename}
              className="grid size-8 place-items-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]"
            >
              <svg
                viewBox="0 0 24 24"
                className="size-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M5 13l4 4L19 7" />
              </svg>
            </button>
          </div>
        ) : (
          <h1
            className="cursor-text text-2xl font-bold tracking-tight text-surface-90"
            onClick={() => {
              setName(playlist.name);
              setEditing(true);
            }}
            title="Click to rename"
          >
            {playlist.name}
          </h1>
        )}
        <span className="text-[12px] text-surface-50">
          {playlist.tracks.length}{" "}
          {playlist.tracks.length === 1 ? "track" : "tracks"}
        </span>
        <div className="ml-auto flex gap-1.5">
          <button
            onClick={() => {
              if (playlist.tracks.length > 0)
                playTrack(playlist.tracks[0], playlist.tracks);
            }}
            disabled={playlist.tracks.length === 0}
            className="flex items-center gap-1.5 rounded-full bg-surface-90 px-3.5 py-1.5 text-[12px] font-semibold text-ink-950 transition-transform hover:scale-[1.03] disabled:opacity-40"
          >
            <svg viewBox="0 0 24 24" className="size-3.5" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
            Play all
          </button>
          <button
            onClick={handleDownloadAll}
            disabled={playlist.tracks.length === 0 || downloadingAll}
            className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1.5 text-[12px] font-semibold text-surface-70 transition-colors hover:text-surface-90 disabled:opacity-40"
            title="Download all tracks for offline playback"
          >
            <svg
              viewBox="0 0 24 24"
              className={clsx("size-3.5", downloadingAll && "animate-bounce text-[var(--accent)]")}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 21h16" />
            </svg>
            {downloadingAll ? `Saving ${downloadProgress}…` : "Download all"}
          </button>
          <button
            onClick={() => {
              deletePlaylist(playlist.id);
              onBack();
            }}
            className="grid size-8 place-items-center rounded-lg text-surface-50 transition-colors hover:bg-red-500/10 hover:text-red-400"
            title="Delete playlist"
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
              <path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />
            </svg>
          </button>
        </div>
      </div>

      <div className="mt-6 min-h-0 flex-1 space-y-1 overflow-y-auto pb-8">
        {playlist.tracks.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <p className="max-w-sm text-[13px] text-surface-50">
              Nothing here yet — find songs in Home or Search and add them to
              this playlist.
            </p>
          </div>
        ) : (
          playlist.tracks.map((t, idx) => (
            <TrackRow
              key={t.id}
              track={t}
              rank={idx + 1}
              queue={playlist.tracks}
              onRemove={() => removeFromPlaylist(playlist.id, t.id)}
            />
          ))
        )}
      </div>
    </div>
  );
}

export function LibraryView({
  selectedPlaylistId,
  onOpenPlaylist,
  onBack,
}: Props) {
  const { favorites, playlists, downloads, createPlaylist, removeDownload } =
    useLibrary();
  const { playTrack, playLocal, current, togglePlay } = usePlayer();
  const showToast = useToast((s) => s.showToast);
  const [newName, setNewName] = useState("");
  const [activeTab, setActiveTab] = useState<
    "all" | "favorites" | "playlists" | "downloads"
  >("all");

  const playlist =
    playlists.find((p) => p.id === selectedPlaylistId) ?? null;

  if (playlist) {
    return <PlaylistDetail playlist={playlist} onBack={onBack} />;
  }

  const handleCreatePlaylist = () => {
    const id = createPlaylist(newName || "New playlist");
    setNewName("");
    onOpenPlaylist(id);
  };

  const localQueue = useMemo<Track[]>(
    () =>
      downloads
        .filter((d) => (d.durationMs ?? 0) > 0 && d.sizeBytes > 0)
        .map((d) => ({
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

  const formatBytes = (bytes: number) => {
    if (!bytes) return "—";
    const units = ["B", "KB", "MB", "GB"];
    let i = 0;
    let v = bytes;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i += 1;
    }
    return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
  };

  const handlePlayDownload = (trackId: string) => {
    const track = localQueue.find((t) => t.id === trackId);
    if (!track) return;
    if (current?.id === track.id) {
      togglePlay();
    } else {
      playLocal(track, localQueue);
    }
  };

  const handleDeleteDownload = async (d: (typeof downloads)[number]) => {
    try {
      await deleteDownload(d.path);
    } catch {
      showToast(`Couldn't delete "${d.title}" from disk`);
      return;
    }
    removeDownload(d.id);
    showToast(`Deleted "${d.title}" from disk`);
  };

  return (
    <div className="flex h-full flex-col px-8 pt-8">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-surface-90">
            Library
          </h1>
          <p className="mt-1 text-[13.5px] text-surface-50">
            Your favorites, playlists, and offline saved music — full quality on demand.
          </p>
        </div>

        {/* Tab switcher */}
        <div className="flex items-center rounded-full border border-white/10 bg-white/[0.04] p-1">
          {[
            { id: "all" as const, label: "All" },
            { id: "favorites" as const, label: `Favorites (${favorites.length})` },
            { id: "playlists" as const, label: `Playlists (${playlists.length})` },
            { id: "downloads" as const, label: `Downloaded (${downloads.length})` },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={clsx(
                "rounded-full px-3 py-1 text-[11.5px] font-semibold transition-colors",
                activeTab === tab.id
                  ? "bg-surface-90 text-ink-950 shadow-sm"
                  : "text-surface-50 hover:text-surface-90",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-6 min-h-0 flex-1 overflow-y-auto pb-8">
        {/* Favorites Section */}
        {(activeTab === "all" || activeTab === "favorites") && (
          <div className="mb-8">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <svg
                  viewBox="0 0 24 24"
                  className="size-4 text-[var(--accent)]"
                  fill="currentColor"
                >
                  <path d="M12 21s-7.5-4.7-9.5-9C1.2 9.2 2.7 6 5.8 6c2 0 3.4 1.2 4.2 2.4h4C14.8 7.2 16.2 6 18.2 6c3.1 0 4.6 3.2 3.3 6-2 4.3-9.5 9-9.5 9z" />
                </svg>
                <h2 className="text-[13px] font-semibold text-surface-90">
                  Favorites
                </h2>
                <span className="text-[11.5px] text-surface-35">
                  {favorites.length}
                </span>
              </div>
              {favorites.length > 0 && (
                <button
                  onClick={() => playTrack(favorites[0], favorites)}
                  className="flex items-center gap-1.5 rounded-full bg-white/5 px-3 py-1 text-[11.5px] font-semibold text-surface-70 hover:bg-white/10 hover:text-surface-90"
                >
                  <svg viewBox="0 0 24 24" className="size-3" fill="currentColor">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                  Play
                </button>
              )}
            </div>
            {favorites.length === 0 ? (
              <p className="rounded-2xl bg-white/[0.03] px-4 py-6 text-center text-[12.5px] text-surface-35">
                Tap the heart on any track to save it here.
              </p>
            ) : (
              <div className="space-y-1">
                {favorites.map((t) => (
                  <TrackRow key={t.id} track={t} queue={favorites} />
                ))}
              </div>
            )}
          </div>
        )}

        {/* Playlists Section */}
        {(activeTab === "all" || activeTab === "playlists") && (
          <div className="mb-8">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="text-[13px] font-semibold text-surface-90">
                Playlists
              </h2>
              <div className="flex items-center gap-2">
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleCreatePlaylist();
                  }}
                  placeholder="New playlist name…"
                  className="h-8 w-44 rounded-lg bg-white/5 px-2.5 text-[12px] text-surface-90 outline-none placeholder:text-surface-35"
                />
                <button
                  onClick={handleCreatePlaylist}
                  className="rounded-lg bg-[var(--accent-soft)] px-3 py-1.5 text-[12px] font-semibold text-[var(--accent)] transition-colors hover:bg-[var(--accent-faint)]"
                >
                  + Create
                </button>
              </div>
            </div>
            {playlists.length === 0 ? (
              <p className="rounded-2xl bg-white/[0.03] px-4 py-6 text-center text-[12.5px] text-surface-35">
                Create a playlist above or from the + button on any track.
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-3 xl:grid-cols-3">
                {playlists.map((p) => {
                  const cover = p.tracks.find((t) => t.coverUrl)?.coverUrl;
                  return (
                    <motion.button
                      key={p.id}
                      onClick={() => onOpenPlaylist(p.id)}
                      whileHover={{ y: -2 }}
                      className="flex items-center gap-3 rounded-2xl bg-white/[0.03] p-3 text-left transition-colors hover:bg-[var(--accent-soft)]"
                    >
                      <div className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-xl bg-[var(--accent-faint)]">
                        {cover ? (
                          <img
                            src={cover}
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
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-semibold text-surface-90">
                          {p.name}
                        </div>
                        <div className="text-[12px] text-surface-50">
                          {p.tracks.length}{" "}
                          {p.tracks.length === 1 ? "track" : "tracks"}
                        </div>
                      </div>
                    </motion.button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Downloaded Offline Section */}
        {(activeTab === "all" || activeTab === "downloads") && (
          <div>
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <svg
                  viewBox="0 0 24 24"
                  className="size-4 text-[var(--accent)]"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 21h16" />
                </svg>
                <h2 className="text-[13px] font-semibold text-surface-90">
                  Downloaded Offline
                </h2>
                <span className="text-[11.5px] text-surface-35">
                  {downloads.length}
                </span>
              </div>
              {localQueue.length > 0 && (
                <button
                  onClick={() => handlePlayDownload(localQueue[0].id)}
                  className="flex items-center gap-1.5 rounded-full bg-white/5 px-3 py-1 text-[11.5px] font-semibold text-surface-70 hover:bg-white/10 hover:text-surface-90"
                >
                  <svg viewBox="0 0 24 24" className="size-3" fill="currentColor">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                  Play All Offline
                </button>
              )}
            </div>

            {downloads.length === 0 ? (
              <p className="rounded-2xl bg-white/[0.03] px-4 py-6 text-center text-[12.5px] text-surface-35">
                No downloaded songs yet. Tap the download icon on any track or playlist to listen offline.
              </p>
            ) : (
              <div className="space-y-1">
                {downloads.map((d) => {
                  const localTrack = localQueue.find((x) => x.id === `local:${d.id}`);
                  const isCurrent = current?.id === `local:${d.id}`;
                  return (
                    <div
                      key={d.id}
                      className="group flex items-center justify-between rounded-xl px-3 py-2 transition-colors hover:bg-white/[0.04]"
                    >
                      <div
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3"
                        onClick={() => localTrack && handlePlayDownload(localTrack.id)}
                      >
                        <div className="relative size-10 shrink-0 overflow-hidden rounded-lg bg-surface-15">
                          {d.coverUrl ? (
                            <img
                              src={d.coverUrl}
                              alt={d.title}
                              className="size-full object-cover"
                            />
                          ) : (
                            <div className="grid size-full place-items-center text-surface-40">
                              <svg viewBox="0 0 24 24" className="size-5" fill="currentColor">
                                <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 21h16" />
                              </svg>
                            </div>
                          )}
                          {isCurrent && (
                            <div className="absolute inset-0 grid place-items-center bg-black/50 text-[var(--accent)]">
                              <span className="size-2 animate-pulse rounded-full bg-[var(--accent)]" />
                            </div>
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <p
                            className={clsx(
                              "truncate text-[13.5px] font-semibold",
                              isCurrent ? "text-[var(--accent)]" : "text-surface-90",
                            )}
                          >
                            {d.title}
                          </p>
                          <p className="truncate text-[12px] text-surface-50">
                            {d.artist}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 text-right">
                        {d.format && (
                          <span className="rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-surface-45">
                            {d.format}
                          </span>
                        )}
                        <span className="text-[11.5px] text-surface-40">
                          {formatBytes(d.sizeBytes)}
                        </span>
                        <span className="text-[11.5px] text-surface-50">
                          {formatDuration(d.durationMs ?? 0)}
                        </span>
                        <button
                          onClick={() => handleDeleteDownload(d)}
                          className="grid size-7 place-items-center rounded-lg text-surface-40 opacity-0 transition-opacity hover:bg-red-500/10 hover:text-red-400 group-hover:opacity-100"
                          title="Delete downloaded file"
                        >
                          <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                          </svg>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
