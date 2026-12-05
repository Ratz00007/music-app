import { useEffect, useState, useMemo } from "react";
import { clsx } from "clsx";
import { albumDetails, type AlbumDetailsDto, downloadTrack } from "../lib/api";
import { resolveTrackStreamMeta } from "../stores/player/streams";
import { usePlayer, type Track } from "../stores/player";
import { useLibrary } from "../stores/library";
import { useSettings } from "../stores/settings";
import { useToast } from "../stores/toast";
import { TrackRow } from "./TrackRow";
import { formatDuration } from "./TrackCard";

interface Props {
  albumId?: string;
  albumTitle: string;
  artistName: string;
  coverUrl?: string;
  onOpenArtist: (name: string) => void;
  onBack: () => void;
}

export function AlbumView({
  albumId,
  albumTitle,
  artistName,
  coverUrl,
  onOpenArtist,
  onBack,
}: Props) {
  const { playTrack } = usePlayer();
  const { region } = useSettings();
  const { addDownload, createPlaylist, addToPlaylist } = useLibrary();
  const showToast = useToast((s) => s.showToast);

  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<AlbumDetailsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    albumDetails(albumTitle, artistName, albumId, region)
      .then((res) => {
        if (!alive) return;
        setData(res);
        setLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setError(String(err));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [albumId, albumTitle, artistName, region]);

  const albumTracks = useMemo<Track[]>(() => {
    if (!data?.tracks) return [];
    return data.tracks.map((t) => ({
      id: t.id,
      title: t.title,
      artist: t.artist || data.artist,
      album: data.title,
      durationMs: t.durationMs,
      coverUrl: data.coverUrl || t.coverUrl || coverUrl,
      streamUrl: t.streamUrl,
      source: (t.source as Track["source"]) || "itunes",
      official: true,
      kind: "song",
    }));
  }, [data, coverUrl]);

  const totalDurationMs = useMemo(
    () => albumTracks.reduce((acc, t) => acc + (t.durationMs || 0), 0),
    [albumTracks],
  );

  const handlePlayAlbum = () => {
    if (albumTracks.length > 0) {
      playTrack(albumTracks[0], albumTracks);
    }
  };

  const handleSaveToPlaylist = () => {
    if (albumTracks.length === 0) return;
    const pid = createPlaylist(data?.title || albumTitle);
    for (const track of albumTracks) {
      addToPlaylist(pid, track);
    }
    showToast(`Saved "${data?.title || albumTitle}" to playlists`);
  };

  const handleDownloadAlbum = async () => {
    if (albumTracks.length === 0 || downloadingAll) return;
    setDownloadingAll(true);
    let successCount = 0;
    for (let i = 0; i < albumTracks.length; i++) {
      const track = albumTracks[i];
      setDownloadProgress(`${i + 1}/${albumTracks.length}`);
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
            album: data?.title || albumTitle,
            coverUrl: data?.coverUrl || coverUrl,
            durationMs: track.durationMs,
            path: dl.path,
            format: dl.format,
            sizeBytes: dl.sizeBytes,
          });
          successCount++;
        }
      } catch {
        // continue
      }
    }
    setDownloadingAll(false);
    setDownloadProgress(null);
    showToast(`Downloaded ${successCount} of ${albumTracks.length} tracks offline`);
  };

  const displayCover = data?.coverUrl || coverUrl;
  const releaseYear = data?.releaseDate
    ? new Date(data.releaseDate).getFullYear()
    : null;

  return (
    <div className="relative flex h-full flex-col overflow-y-auto px-8 pt-8 pb-16 no-scrollbar">
      {/* Top Navigation */}
      <div className="flex items-center gap-3">
        <button
          onClick={onBack}
          className="grid size-9 place-items-center rounded-xl bg-white/[0.04] text-surface-50 transition-colors hover:bg-white/10 hover:text-surface-90"
          title="Go back"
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
        <span className="text-[12px] font-semibold uppercase tracking-wider text-surface-40">
          Album View
        </span>
      </div>

      {loading ? (
        <div className="mt-8 space-y-6">
          <div className="flex items-center gap-6">
            <div className="skeleton size-48 rounded-2xl" />
            <div className="space-y-3">
              <div className="skeleton h-4 w-24 rounded-md" />
              <div className="skeleton h-10 w-72 rounded-xl" />
              <div className="skeleton h-5 w-40 rounded-md" />
              <div className="skeleton h-8 w-48 rounded-full" />
            </div>
          </div>
          <div className="space-y-2 pt-6">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="skeleton h-14 w-full rounded-xl" />
            ))}
          </div>
        </div>
      ) : error || !data ? (
        <div className="mt-16 flex flex-col items-center justify-center text-center">
          <p className="text-[15px] font-semibold text-surface-80">
            Could not load album
          </p>
          <p className="mt-1 text-[13px] text-surface-40">
            {error || "Album tracks could not be loaded from catalog."}
          </p>
          <button
            onClick={onBack}
            className="mt-4 rounded-full bg-white/10 px-4 py-1.5 text-xs font-semibold text-surface-80 hover:bg-white/15"
          >
            Return
          </button>
        </div>
      ) : (
        <>
          {/* Album Hero */}
          <div className="relative mt-6 flex flex-col gap-6 sm:flex-row sm:items-end">
            <div className="relative size-48 shrink-0 overflow-hidden rounded-2xl bg-white/[0.04] shadow-2xl ring-1 ring-white/10 sm:size-52">
              {displayCover ? (
                <img
                  src={displayCover}
                  alt={data.title}
                  className="size-full object-cover"
                />
              ) : (
                <div className="grid size-full place-items-center text-surface-30">
                  <svg
                    viewBox="0 0 24 24"
                    className="size-16 text-[var(--accent)]"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <path d="M9 18V5l12-2v13" />
                    <circle cx="6" cy="18" r="3" />
                    <circle cx="18" cy="16" r="3" />
                  </svg>
                </div>
              )}
            </div>

            <div className="min-w-0">
              <span className="inline-block text-[11px] font-bold uppercase tracking-widest text-[var(--accent)]">
                {data.genre || "Album"}
              </span>
              <h1 className="mt-1 text-2xl font-black tracking-tight text-surface-90 sm:text-3xl lg:text-4xl">
                {data.title}
              </h1>

              <div className="mt-2 flex flex-wrap items-center gap-2 text-[14px]">
                <button
                  onClick={() => onOpenArtist(data.artist)}
                  className="font-bold text-surface-90 transition-colors hover:text-[var(--accent)] hover:underline"
                >
                  {data.artist}
                </button>
                {releaseYear && (
                  <>
                    <span className="text-surface-35">•</span>
                    <span className="text-surface-50">{releaseYear}</span>
                  </>
                )}
                <span className="text-surface-35">•</span>
                <span className="text-surface-50">
                  {albumTracks.length} {albumTracks.length === 1 ? "song" : "songs"}
                </span>
                {totalDurationMs > 0 && (
                  <>
                    <span className="text-surface-35">•</span>
                    <span className="text-surface-50">
                      {formatDuration(totalDurationMs)}
                    </span>
                  </>
                )}
              </div>

              {/* Action Buttons */}
              <div className="mt-5 flex flex-wrap items-center gap-3">
                {albumTracks.length > 0 && (
                  <button
                    onClick={handlePlayAlbum}
                    className="flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2 text-[12.5px] font-bold text-ink-950 shadow-lg transition-transform hover:scale-105"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="size-4"
                      fill="currentColor"
                    >
                      <path d="M8 5v14l11-7z" />
                    </svg>
                    Play Album
                  </button>
                )}
                <button
                  onClick={handleSaveToPlaylist}
                  className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.05] px-4 py-2 text-[12.5px] font-semibold text-surface-70 transition-colors hover:bg-white/10 hover:text-surface-90"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="size-4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                  Save to Playlists
                </button>
                <button
                  onClick={handleDownloadAlbum}
                  disabled={downloadingAll || albumTracks.length === 0}
                  className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.05] px-4 py-2 text-[12.5px] font-semibold text-surface-70 transition-colors hover:bg-white/10 hover:text-surface-90 disabled:opacity-40"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className={clsx(
                      "size-4",
                      downloadingAll && "animate-bounce text-[var(--accent)]",
                    )}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 21h16" />
                  </svg>
                  {downloadingAll ? `Downloading ${downloadProgress}…` : "Download Album"}
                </button>
              </div>
            </div>
          </div>

          {/* Tracklist Table */}
          <div className="mt-10">
            <div className="mb-3 border-b border-white/8 pb-2 text-[11px] font-semibold uppercase tracking-wider text-surface-35 grid grid-cols-[36px_1fr_80px] px-3">
              <span>#</span>
              <span>Title</span>
              <span className="text-right">Duration</span>
            </div>
            <div className="space-y-1">
              {albumTracks.map((track, idx) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  rank={idx + 1}
                  queue={albumTracks}
                />
              ))}
            </div>
          </div>

          {/* Copyright Info */}
          {data.copyright && (
            <div className="mt-12 text-[11.5px] text-surface-40">
              <p>{data.copyright}</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
