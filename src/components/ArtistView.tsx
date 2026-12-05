import { useEffect, useState, useMemo } from "react";
import { artistDetails, type ArtistDetailsDto } from "../lib/api";
import { usePlayer, type Track } from "../stores/player";
import { useSettings } from "../stores/settings";
import { TrackRow } from "./TrackRow";

interface Props {
  artistName: string;
  onOpenAlbum: (
    albumId: string,
    albumTitle: string,
    artistName: string,
    coverUrl?: string,
  ) => void;
  onOpenArtist: (name: string) => void;
  onBack: () => void;
}

export function ArtistView({
  artistName,
  onOpenAlbum,
  onOpenArtist,
  onBack,
}: Props) {
  const { playTrack, startRadio } = usePlayer();
  const { region } = useSettings();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<ArtistDetailsDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    artistDetails(artistName, region)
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
  }, [artistName, region]);

  const topSongsQueue = useMemo<Track[]>(() => {
    if (!data?.topTracks) return [];
    return data.topTracks.map((t) => ({
      id: t.id,
      title: t.title,
      artist: t.artist || data.name,
      album: t.album,
      durationMs: t.durationMs,
      coverUrl: t.coverUrl,
      streamUrl: t.streamUrl,
      source: (t.source as Track["source"]) || "itunes",
      official: true,
      kind: "song",
    }));
  }, [data]);

  const handlePlayTopSongs = () => {
    if (topSongsQueue.length > 0) {
      playTrack(topSongsQueue[0], topSongsQueue);
    }
  };

  const handleStartRadio = () => {
    if (topSongsQueue.length > 0) {
      startRadio(topSongsQueue[0]);
    }
  };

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
          Artist Profile
        </span>
      </div>

      {loading ? (
        <div className="mt-8 space-y-6">
          <div className="flex items-center gap-6">
            <div className="skeleton size-36 rounded-full" />
            <div className="space-y-3">
              <div className="skeleton h-4 w-28 rounded-md" />
              <div className="skeleton h-10 w-64 rounded-xl" />
              <div className="skeleton h-8 w-44 rounded-full" />
            </div>
          </div>
          <div className="space-y-2 pt-6">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="skeleton h-14 w-full rounded-xl" />
            ))}
          </div>
        </div>
      ) : error || !data ? (
        <div className="mt-16 flex flex-col items-center justify-center text-center">
          <p className="text-[15px] font-semibold text-surface-80">
            Could not load artist profile
          </p>
          <p className="mt-1 text-[13px] text-surface-40">
            {error || "Unknown error occurred"}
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
          {/* Hero Banner */}
          <div className="relative mt-6 flex flex-col gap-6 sm:flex-row sm:items-center">
            {data.headerImage ? (
              <div className="relative size-36 shrink-0 overflow-hidden rounded-full shadow-2xl ring-2 ring-white/10">
                <img
                  src={data.headerImage}
                  alt={data.name}
                  className="size-full object-cover"
                />
              </div>
            ) : (
              <div className="grid size-36 shrink-0 place-items-center rounded-full bg-[var(--accent-faint)] text-[var(--accent)] shadow-2xl ring-2 ring-white/10">
                <svg
                  viewBox="0 0 24 24"
                  className="size-16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                >
                  <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2" />
                  <circle cx="12" cy="7" r="4" />
                </svg>
              </div>
            )}

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-sky-400">
                  <svg
                    viewBox="0 0 24 24"
                    className="size-3"
                    fill="currentColor"
                  >
                    <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
                  </svg>
                  Verified Artist
                </span>
              </div>
              <h1 className="mt-2 text-3xl font-black tracking-tight text-surface-90 sm:text-4xl lg:text-5xl">
                {data.name}
              </h1>

              {/* Action Buttons */}
              <div className="mt-5 flex flex-wrap items-center gap-3">
                {topSongsQueue.length > 0 && (
                  <button
                    onClick={handlePlayTopSongs}
                    className="flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2 text-[12.5px] font-bold text-ink-950 shadow-lg transition-transform hover:scale-105"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="size-4"
                      fill="currentColor"
                    >
                      <path d="M8 5v14l11-7z" />
                    </svg>
                    Play Top Songs
                  </button>
                )}
                {topSongsQueue.length > 0 && (
                  <button
                    onClick={handleStartRadio}
                    className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.05] px-4 py-2 text-[12.5px] font-semibold text-surface-70 transition-colors hover:bg-white/10 hover:text-surface-90"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="size-4 text-[var(--accent)]"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="M4.9 19.1a10 10 0 010-14.2M19.1 4.9a10 10 0 010 14.2M8.5 15.5a5 5 0 010-7M15.5 8.5a5 5 0 010 7" />
                    </svg>
                    Artist Radio
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Top Songs */}
          <div className="mt-10">
            <h2 className="text-lg font-bold tracking-tight text-surface-90">
              Popular Songs
            </h2>
            <div className="mt-3 space-y-1">
              {topSongsQueue.slice(0, 10).map((track, idx) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  rank={idx + 1}
                  queue={topSongsQueue}
                />
              ))}
            </div>
          </div>

          {/* Discography / Albums & Singles */}
          {data.albums.length > 0 && (
            <div className="mt-12">
              <h2 className="text-lg font-bold tracking-tight text-surface-90">
                Discography
              </h2>
              <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                {data.albums.map((album) => (
                  <button
                    key={album.id}
                    onClick={() =>
                      onOpenAlbum(
                        album.id,
                        album.title,
                        album.artist,
                        album.coverUrl,
                      )
                    }
                    className="group flex flex-col text-left transition-transform hover:scale-[1.02]"
                  >
                    <div className="aspect-square w-full overflow-hidden rounded-2xl bg-white/[0.03] shadow-md ring-1 ring-white/10 transition-shadow group-hover:shadow-xl">
                      {album.coverUrl ? (
                        <img
                          src={album.coverUrl}
                          alt={album.title}
                          className="size-full object-cover transition-transform duration-300 group-hover:scale-105"
                          loading="lazy"
                        />
                      ) : (
                        <div className="grid size-full place-items-center text-surface-30">
                          <svg
                            viewBox="0 0 24 24"
                            className="size-10"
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
                    <p className="mt-2.5 truncate text-[13.5px] font-semibold text-surface-90 group-hover:text-[var(--accent)]">
                      {album.title}
                    </p>
                    <p className="text-[12px] text-surface-50">
                      {album.releaseYear || "Album"}
                      {album.trackCount
                        ? ` • ${album.trackCount} tracks`
                        : ""}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Fans Also Like / Related Artists */}
          {data.relatedArtists.length > 0 && (
            <div className="mt-12">
              <h2 className="text-lg font-bold tracking-tight text-surface-90">
                Fans Also Like
              </h2>
              <div className="mt-4 flex flex-wrap gap-3">
                {data.relatedArtists.map((rel) => (
                  <button
                    key={rel}
                    onClick={() => onOpenArtist(rel)}
                    className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-4 py-2 text-[12.5px] font-semibold text-surface-70 transition-all hover:bg-white/10 hover:text-surface-90 hover:scale-105"
                  >
                    <div className="grid size-5 place-items-center rounded-full bg-[var(--accent-faint)] text-[10px] text-[var(--accent)] font-bold">
                      {rel.charAt(0)}
                    </div>
                    {rel}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
