import { useEffect, useMemo, useRef, useState } from "react";
import { clsx } from "clsx";
import { openUrl } from "@tauri-apps/plugin-opener";
import { usePlayer, resolveTrackStream, type Track } from "../stores/player";
import { useHistory } from "../stores/history";
import { useLibrary } from "../stores/library";
import { useSearch } from "../stores/search";
import { useSettings } from "../stores/settings";
import {
  EXTENDED_SOURCE_IDS,
  sourceById,
} from "../services/sources";
import {
  discoverMusic,
  searchSource,
  youtubeSuggest,
  type SearchTrackDto,
} from "../lib/api";
import { TrackRow } from "./TrackRow";
import {
  OfficialBadge,
  SourceBadge,
  formatDuration,
  formatViews,
} from "./TrackCard";

type Tab = "all" | "songs" | "videos";
type Status = "idle" | "loading" | "done" | "error";

const BROWSE_LIMIT = 12;
const BROWSE_TTL = 10 * 60 * 1000;

let browseCache: { at: number; tracks: Track[] } | null = null;

const SEED_CACHE_TTL = 10 * 60 * 1000;
const seedCache = new Map<string, { at: number; tracks: SearchTrackDto[] }>();

/**
 * Supplemental vibe-seed searches with throttling protection: 10-minute
 * cache, max 3 requests in flight, one delayed retry. YouTube bot-guards
 * burst traffic — a 6-seed vibe is two polite waves, never a burst.
 */
async function fetchSeedTracks(
  seeds: string[],
  keys: {
    jamendoClientId?: string;
    youtubeApiKey?: string;
    pipedInstance?: string;
  },
  region: string,
): Promise<SearchTrackDto[]> {
  const fetchOne = async (sq: string): Promise<SearchTrackDto[]> => {
    const hit = seedCache.get(sq);
    if (hit && Date.now() - hit.at < SEED_CACHE_TTL) return hit.tracks;
    try {
      const res = await searchSource(sq, "youtube", keys, 4, region);
      seedCache.set(sq, { at: Date.now(), tracks: res.tracks });
      return res.tracks;
    } catch {
      await new Promise((r) => setTimeout(r, 600));
      const retry = await searchSource(sq, "youtube", keys, 4, region).catch(
        () => null,
      );
      if (retry) {
        seedCache.set(sq, { at: Date.now(), tracks: retry.tracks });
        return retry.tracks;
      }
      return [];
    }
  };
  const out: SearchTrackDto[] = [];
  for (let i = 0; i < seeds.length; i += 3) {
    const batch = await Promise.all(seeds.slice(i, i + 3).map(fetchOne));
    for (const b of batch) out.push(...b);
  }
  return out;
}

function toTrack(dto: SearchTrackDto): Track {
  return {
    ...dto,
    source: dto.source as Track["source"],
    kind: dto.kind ?? "song",
    official: dto.official ?? false,
  };
}

import {
  baseTitleKey,
  coverage,
  hasVariantWord,
  matchesSeedTitle,
  MAX_RANKED_SONGS,
  mergeCatalog,
  nameKey,
  parseFieldFilters,
  preferVideos,
  rankSongs,
  searchTokens,
  songKey,
  VARIANT_VERSION_WORDS,
} from '../lib/ranking';
import { detectVibe, seedTitleKeys } from '../lib/vibes';

const CLEAN_DISCOVERY_SOURCES = ["youtube", "deezer"];

/**
 * Catalog sources that get a toggle. Audius and Jamendo are filtered out of
 * results entirely (amateur uploads), so they get no checkbox — enabling them
 * would fetch nothing and show no status.
 */
const TOGGLEABLE_CATALOG_SOURCES = [
  "deezer",
  "itunes",
  ...EXTENDED_SOURCE_IDS.filter((id) => id !== "audius" && id !== "jamendo"),
];

/**
 * Select the #1 canonical song or artist matching the user's query intent.
 * Guarantees that audius and jamendo amateur uploads are never picked as Top Result.
 */
export function selectTopResult(
  query: string,
  songs: Track[],
  videos: Track[],
): Track | null {
  const pool = [...songs, ...videos].filter(
    (t) => t.source !== "audius" && t.source !== "jamendo",
  );
  if (pool.length === 0) return null;
  const trimmed = query.trim();
  if (!trimmed) return pool[0];

  const qNorm = nameKey(trimmed);
  const tokens = searchTokens(trimmed);
  const isVideoIntent =
    /\b(video|music video|official video|mv|live|clip|interview|trailer|concert|performance)\b/i.test(
      trimmed,
    );

  let best: Track | null = null;
  let bestScore = -Infinity;

  for (let i = 0; i < pool.length; i++) {
    const t = pool[i];
    const isVideo = t.kind === "video";
    const tNorm = nameKey(t.title);
    const tBase = baseTitleKey(t);
    const aNorm = nameKey(t.artist);
    const primaryArtist = aNorm.split(/[,&/]|feat|ft\b/)[0].trim();

    let score = 0;

    // Search position priority: higher ranking in native results gets base trust
    score += Math.max(0, 50 - i * 2);

    // Music streaming intent: songs beat videos unless video was explicitly queried
    if (!isVideo) {
      score += isVideoIntent ? 0 : 50;
    } else if (isVideoIntent) {
      score += 60;
    }

    // Exact title match
    if (tBase === qNorm || tNorm === qNorm) {
      score += 150;
    } else if (tBase.startsWith(qNorm) || tNorm.startsWith(qNorm)) {
      score += 70;
    } else if (
      tokens.length > 0 &&
      tokens.every((tok) => tNorm.split(" ").includes(tok))
    ) {
      score += 45;
    }

    // Exact artist match
    if (aNorm === qNorm || primaryArtist === qNorm) {
      score += 120;
    } else if (aNorm.startsWith(qNorm) || primaryArtist.startsWith(qNorm)) {
      score += 55;
    }

    // Exact combo match ("Title Artist" or "Artist Title")
    if (
      `${aNorm} ${tBase}` === qNorm ||
      `${tBase} ${aNorm}` === qNorm ||
      `${primaryArtist} ${tBase}` === qNorm ||
      `${tBase} ${primaryArtist}` === qNorm
    ) {
      score += 170;
    }

    // Official track release
    if (t.official) score += 35;

    // Reliable audio source boost
    if (t.source === "youtube" || t.source === "apple" || t.source === "itunes") {
      score += 35;
    } else if (t.source === "deezer") {
      score += 20;
    }

    // Views / popularity
    if ((t.views ?? 0) > 0) {
      score += Math.min(30, Math.log10((t.views ?? 0) + 1) * 3);
    }

    // Penalize variants (remix, acoustic, live) if not specifically requested
    if (
      hasVariantWord(t, tokens) &&
      !tokens.some((tok) =>
        VARIANT_VERSION_WORDS.some((vw) => nameKey(vw).includes(tok)),
      )
    ) {
      score -= 30;
    }

    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }

  return best ?? pool[0] ?? null;
}

function statusLabel(status: Status) {
  switch (status) {
    case "loading":
      return "searching…";
    case "error":
      return "unavailable";
    case "done":
      return "ready";
    default:
      return "idle";
  }
}

function StatusDot({ status }: { status: Status }) {
  return (
    <span
      className={clsx(
        "size-1.5 shrink-0 rounded-full",
        status === "loading" && "animate-pulse bg-amber-300",
        status === "error" && "bg-red-400",
        status === "done" && "bg-emerald-400",
        status === "idle" && "bg-surface-35",
      )}
    />
  );
}

export function SearchView() {
  const { jamendoClientId, youtubeApiKey, pipedInstance, region } =
    useSettings();
  const query = useSearch((s) => s.query);
  const resetTick = useSearch((s) => s.resetTick);
  const recent = useSearch((s) => s.recent);
  const setQuery = useSearch((s) => s.setQuery);
  const addRecent = useSearch((s) => s.addRecent);
  const clearRecent = useSearch((s) => s.clearRecent);

  const [debounced, setDebounced] = useState("");
  const [resultLimit, setResultLimit] = useState(40);
  const [tab, setTab] = useState<Tab>("all");
  const [service, setService] = useState<
    "all" | "youtube" | "itunes" | "deezer"
  >("all");
  const [nativeOrder, setNativeOrder] = useState(false);
  const [enabled, setEnabled] = useState<Record<string, boolean>>(() => ({
    deezer: true,
    itunes: true,
    audius: false,
    jamendo: false,
    archive: false,
  }));
  const [retryTick, setRetryTick] = useState(0);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [savedMix, setSavedMix] = useState<string | null>(null);

  const [ytSongs, setYtSongs] = useState<Track[]>([]);
  const [ytVideos, setYtVideos] = useState<Track[]>([]);
  const [ytStatus, setYtStatus] = useState<Status>("idle");
  const [ytError, setYtError] = useState("");
  const [fallbackQuery, setFallbackQuery] = useState<string | null>(null);

  const [catalog, setCatalog] = useState<Track[]>([]);
  const [catalogStatuses, setCatalogStatuses] = useState<
    Record<string, Status>
  >({});
  const [catalogErrors, setCatalogErrors] = useState<Record<string, string>>(
    {},
  );
  const [catalogPending, setCatalogPending] = useState(0);

  const [browse, setBrowse] = useState<Track[]>([]);
  const [browseStatus, setBrowseStatus] = useState<Status>("idle");
  const historyPlays = useHistory((s) => s.plays);
  const historySkips = useHistory((s) => s.skips);
  const historyArtists = useHistory((s) => s.artistScores);

  const keys = useMemo(
    () => ({
      jamendoClientId: jamendoClientId.trim() || undefined,
      youtubeApiKey: youtubeApiKey.trim() || undefined,
      pipedInstance: pipedInstance.trim() || undefined,
    }),
    [jamendoClientId, youtubeApiKey, pipedInstance],
  );

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(query.trim()), 180);
    return () => window.clearTimeout(t);
  }, [query, resetTick]);

  useEffect(() => {
    setResultLimit(40);
  }, [debounced]);

  const activeCatalogSources = useMemo(
    () => TOGGLEABLE_CATALOG_SOURCES.filter((id) => enabled[id]),
    [enabled],
  );

  const searchYoutube = service === "all" || service === "youtube";
  const catalogSources = useMemo(
    () =>
      service === "all"
        ? activeCatalogSources
        : activeCatalogSources.filter((id) => id === service),
    [service, activeCatalogSources],
  );

  // Field filters (artist:/album:) refine the ranking; the backend gets the
  // stripped text so `artist:` isn't searched as a literal word.
  const searchQuery = useMemo(() => {
    const stripped = parseFieldFilters(debounced).rest;
    return stripped || debounced;
  }, [debounced]);

  // Genre/vibe queries (sufi, ...): canonical hits that never mention the
  // genre need supplemental seed searches plus a ranking boost to surface.
  const vibeSeeds = useMemo(() => detectVibe(searchQuery), [searchQuery]);
  const seedTitles = useMemo(() => seedTitleKeys(vibeSeeds), [vibeSeeds]);

  // Your listening history gently reorders ambiguous results.
  const personalBoosts = useMemo(() => {
    const boosts = new Map<string, number>();
    const all = [...ytSongs, ...catalog];
    for (const t of all) {
      const artistKey = t.artist.trim().toLowerCase();
      const artistBoost = Math.max(
        -4,
        Math.min(6, historyArtists[artistKey] ?? 0),
      );
      const boost =
        (historyPlays[t.id] ?? 0) * 3 -
        (historySkips[t.id] ?? 0) * 2 +
        artistBoost;
      if (boost !== 0) boosts.set(t.id, boost);
    }
    return boosts;
  }, [ytSongs, catalog, historyPlays, historySkips, historyArtists]);

  // YouTube is always first and always on. Songs and videos arrive together.
  const ytRunRef = useRef(0);
  useEffect(() => {
    if (!debounced) {
      setYtSongs([]);
      setYtVideos([]);
      setYtStatus("idle");
      setYtError("");
      setFallbackQuery(null);
      return;
    }
    if (!searchYoutube) {
      setYtSongs([]);
      setYtVideos([]);
      setYtStatus("idle");
      setYtError("");
      setFallbackQuery(null);
      return;
    }
    const run = ++ytRunRef.current;
    setYtStatus("loading");
    setYtError("");
    setYtSongs([]);
    setYtVideos([]);
    setFallbackQuery(null);

    searchSource(searchQuery, "youtube", keys, resultLimit, region)
      .then((res) => {
        if (run !== ytRunRef.current) return;
        const tracks = res.tracks.map(toTrack);
        setYtSongs(tracks.filter((t) => t.kind !== "video"));
        setYtVideos(tracks.filter((t) => t.kind === "video"));
        setFallbackQuery(res.fallbackQuery ?? null);
        setYtStatus("done");
        const pack = detectVibe(searchQuery);
        if (pack) {
          const have = new Set(tracks.map((t) => t.id));
          void fetchSeedTracks(pack.seeds, keys, region).then((dtos) => {
            if (run !== ytRunRef.current) return;
            const extra: Track[] = [];
            for (const dto of dtos) {
              if (have.has(dto.id)) continue;
              have.add(dto.id);
              const t = toTrack(dto);
              if (t.kind !== "video") extra.push(t);
            }
            if (extra.length > 0) {
              setYtSongs((prev) => [
                ...prev,
                ...extra.filter((t) => !prev.some((p) => p.id === t.id)),
              ]);
            }
          });
        }
      })
      .catch((e) => {
        if (run !== ytRunRef.current) return;
        setYtError(String(e));
        setYtStatus("error");
      });
  }, [searchQuery, keys, region, resultLimit, retryTick, searchYoutube]);

  // Catalog sources load independently; slow ones never block YouTube.
  const catalogRunRef = useRef(0);
  useEffect(() => {
    if (!debounced || catalogSources.length === 0) {
      setCatalog([]);
      setCatalogStatuses({});
      setCatalogErrors({});
      setCatalogPending(0);
      return;
    }
    const run = ++catalogRunRef.current;
    setCatalog([]);
    setCatalogErrors({});
    setCatalogStatuses(
      Object.fromEntries(catalogSources.map((s) => [s, "loading"])),
    );
    setCatalogPending(catalogSources.length);

    for (const source of catalogSources) {
      searchSource(searchQuery, source, keys, Math.min(resultLimit, 40), region)
        .then((res) => {
          if (run !== catalogRunRef.current) return;
          setCatalog((prev) =>
            mergeCatalog(prev, res.tracks.map(toTrack)),
          );
          setCatalogStatuses((s) => ({ ...s, [source]: "done" }));
        })
        .catch((e) => {
          if (run !== catalogRunRef.current) return;
          setCatalogStatuses((s) => ({ ...s, [source]: "error" }));
          setCatalogErrors((e2) => ({ ...e2, [source]: String(e) }));
        })
        .finally(() => {
          if (run === catalogRunRef.current) {
            setCatalogPending((p) => Math.max(0, p - 1));
          }
        });
    }
  }, [searchQuery, catalogSources, keys, region, resultLimit, retryTick]);

  // YouTube typeahead (non-blocking). A run id drops replies from queries the
  // user has already moved past, so a slow response can't clobber a newer one.
  const suggestRunRef = useRef(0);
  useEffect(() => {
    if (debounced.length < 2) {
      setSuggestions([]);
      return;
    }
    const run = ++suggestRunRef.current;
    const t = window.setTimeout(() => {
      youtubeSuggest(searchQuery, region)
        .then((items) => {
          if (run === suggestRunRef.current) setSuggestions(items);
        })
        .catch(() => {
          if (run === suggestRunRef.current) setSuggestions([]);
        });
    }, 150);
    return () => {
      suggestRunRef.current++;
      window.clearTimeout(t);
    };
  }, [searchQuery, region]);

  // Empty query: trending songs (cached 10m).
  useEffect(() => {
    if (debounced) return;
    let cancelled = false;
    if (browseCache && Date.now() - browseCache.at < BROWSE_TTL) {
      setBrowse(browseCache.tracks);
      setBrowseStatus("done");
      return;
    }
    if (browseCache) {
      setBrowse(browseCache.tracks);
    } else {
      setBrowseStatus("loading");
    }
    discoverMusic(CLEAN_DISCOVERY_SOURCES, keys, "trending")
      .then((list) => {
        if (cancelled) return;
        const tracks = list
          .filter((t) => t.source !== "audius" && t.source !== "jamendo")
          .slice(0, BROWSE_LIMIT)
          .map(toTrack);
        browseCache = { at: Date.now(), tracks };
        setBrowse(tracks);
        setBrowseStatus("done");
      })
      .catch(() => {
        if (!cancelled) setBrowseStatus(browseCache ? "done" : "error");
      });
    return () => {
      cancelled = true;
    };
  }, [debounced, keys]);

  const mergedRaw = useMemo(() => {
    const byKey = new Map<string, Track>();
    for (const t of ytSongs) byKey.set(songKey(t), { ...t });
    const extras: Track[] = [];
    for (const c of catalog) {
      const key = songKey(c);
      const existing = byKey.get(key);
      if (existing) {
        if (!existing.album && c.album) existing.album = c.album;
        if (!existing.coverUrl && c.coverUrl) existing.coverUrl = c.coverUrl;
        if (!existing.durationMs && c.durationMs) {
          existing.durationMs = c.durationMs;
        }
      } else if (!extras.some((e) => songKey(e) === key)) {
        extras.push(c);
      }
    }
    return [...Array.from(byKey.values()), ...extras];
  }, [ytSongs, catalog]);

  // Native order (or a single-service search) skips relevance ranking so the
  // selected service's own result order is preserved.
  const songs = useMemo(() => {
    if (nativeOrder || service !== "all") return mergedRaw;
    return rankSongs(mergedRaw, debounced, personalBoosts, seedTitles);
  }, [mergedRaw, nativeOrder, service, debounced, personalBoosts, seedTitles]);

  const videos = ytVideos;
  const total = songs.length + videos.length;
  const videoFirst = useMemo(
    () => preferVideos(searchQuery, songs, videos),
    [searchQuery, songs, videos],
  );
  const songsForAll = useMemo(() => {
    if (!videoFirst || songs.length === 0) return songs;
    // The canonical recording must survive the All tab even when a video
    // leads — it is row one, then the coverage filter applies to the rest.
    const tokens = searchTokens(parseFieldFilters(debounced).rest || debounced);
    const rest = songs
      .slice(1)
      .filter(
        (track) =>
          coverage(track, tokens) >= 0.6 ||
          (seedTitles != null && matchesSeedTitle(track.title, seedTitles)),
      )
      .slice(0, 24);
    return [songs[0], ...rest];
  }, [songs, videoFirst, debounced, seedTitles]);
  const displayedSongs = tab === "songs" ? songs : songsForAll;
  const top = useMemo(
    () => selectTopResult(debounced, songs, videos),
    [debounced, songs, videos],
  );
  const artists = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const t of songs) {
      const name = t.artist.trim();
      const key = name.toLowerCase();
      if (
        name &&
        key !== "youtube music" &&
        key !== "youtube" &&
        !seen.has(key)
      ) {
        seen.add(key);
        out.push(name);
      }
      if (out.length >= 5) break;
    }
    return out;
  }, [songs]);
  const didYouMean = suggestions
    .filter((s) => s.toLowerCase() !== debounced.toLowerCase())
    .slice(0, 4);

  // Warm the first playable song while the user is looking at the results.
  // Resolution is deduplicated with the click, so this only hides latency.
  useEffect(() => {
    if (!debounced || videoFirst || songs.length === 0) return;
    const candidate = songs[0];
    if (candidate.source === "local" || candidate.source === "radio") return;
    const timer = window.setTimeout(() => {
      void resolveTrackStream(candidate).catch(() => undefined);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [debounced, videoFirst, songs]);

  return (
    <div className="flex h-full flex-col px-8 pt-8">
      <div className="shrink-0">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-bold tracking-tight text-surface-90">
              {debounced ? `Results for “${debounced}”` : "Search"}
            </h1>
            <p className="mt-1 text-[13.5px] text-surface-50">
              {debounced
                ? "YouTube songs, videos and catalog matches — ordered by relevance."
                : "Find any song, video, or artist across YouTube and the catalogs."}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <span
              className="text-[11.5px] tabular-nums text-surface-35"
              aria-live="polite"
            >
              {debounced && ytStatus !== "loading" ? `${total} results` : ""}
            </span>
            <details className="relative">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[11.5px] font-semibold text-surface-50 transition-colors hover:border-[var(--accent-soft)] hover:text-surface-90 [&::-webkit-details-marker]:hidden">
                <svg
                  viewBox="0 0 24 24"
                  className="size-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                >
                  <path d="M4 6h16M4 12h16M4 18h10" />
                </svg>
                Sources
              </summary>
              <div className="glass absolute right-0 top-9 z-30 w-72 rounded-xl p-2 shadow-2xl">
                <div className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[12px] text-surface-70">
                  <StatusDot status={ytStatus} />
                  <span className="flex-1">YouTube</span>
                  <span className="text-[10px] uppercase tracking-wide text-surface-35">
                    Always on
                  </span>
                </div>
                {TOGGLEABLE_CATALOG_SOURCES.map((id) => {
                  const def = sourceById(id);
                  return (
                    <label
                      key={id}
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[12px] text-surface-50 hover:bg-white/5"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(enabled[id])}
                        onChange={(e) =>
                          setEnabled((prev) => ({
                            ...prev,
                            [id]: e.target.checked,
                          }))
                        }
                        className="size-3.5 accent-[var(--accent)]"
                      />
                      <span className="flex-1">{def?.label ?? id}</span>
                      <StatusDot status={catalogStatuses[id] ?? "idle"} />
                    </label>
                  );
                })}
                {Object.entries(catalogErrors).map(([id, error]) => (
                  <p
                    key={id}
                    className="truncate px-2 py-1 text-[10.5px] text-red-300"
                    title={error}
                  >
                    {sourceById(id)?.label ?? id}: {error}
                  </p>
                ))}
                <p className="border-t border-white/5 px-2 pt-1.5 text-[10.5px] leading-relaxed text-surface-35">
                  YouTube + Deezer are the defaults. Extended catalogs can add
                  live/indie recordings, but are off because they are noisier.
                </p>
              </div>
            </details>
          </div>
        </div>

        {debounced && suggestions.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {suggestions.slice(0, 6).map((s) => (
              <button
                key={s}
                onClick={() => {
                  setQuery(s);
                  addRecent(s);
                }}
                className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-[11.5px] text-surface-50 transition-colors hover:border-[var(--accent-soft)] hover:text-surface-90"
              >
                {s}
              </button>
            ))}
          </div>
        )}

        {debounced && !videoFirst && artists.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-surface-35">
              Artists
            </span>
            {artists.map((artist) => (
              <button
                key={artist}
                onClick={() => {
                  setQuery(artist);
                  addRecent(artist);
                }}
                className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-[11.5px] font-medium text-surface-50 transition-colors hover:border-[var(--accent-soft)] hover:text-surface-90"
              >
                {artist}
              </button>
            ))}
          </div>
        )}

        {debounced && (
          <div className="mt-4 flex flex-wrap items-center gap-1.5">
            {(
              [
                ["all", "All services"],
                ["youtube", "YouTube Music"],
                ["itunes", "Apple Music"],
                ["deezer", "Deezer"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setService(id)}
                className={clsx(
                  "rounded-full px-3 py-1.5 text-[12px] font-semibold transition-colors",
                  service === id
                    ? "bg-[var(--accent-soft)] text-surface-90"
                    : "text-surface-50 hover:bg-white/5 hover:text-surface-90",
                )}
              >
                {label}
              </button>
            ))}
            {service === "all" && (
              <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-[11.5px] font-semibold text-surface-50">
                <input
                  type="checkbox"
                  checked={nativeOrder}
                  onChange={(e) => setNativeOrder(e.target.checked)}
                  className="size-3.5 accent-[var(--accent)]"
                />
                Native order
              </label>
            )}
          </div>
        )}

        {debounced && (
          <div className="mt-4 flex items-center gap-1.5">
            {(
              [
                ["all", "All", total],
                ["songs", "Songs", songs.length],
                ["videos", "Videos", videos.length],
              ] as const
            ).map(([id, label, count]) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={clsx(
                  "rounded-full px-3.5 py-1.5 text-[12px] font-semibold transition-colors",
                  tab === id
                    ? "bg-[var(--accent-soft)] text-surface-90"
                    : "text-surface-50 hover:bg-white/5 hover:text-surface-90",
                )}
              >
                {label}
                <span className="ml-1.5 text-[10.5px] tabular-nums opacity-60">
                  {count}
                </span>
              </button>
            ))}
          </div>
        )}

        {debounced && (
          <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-surface-35">
            <span className="flex items-center gap-1.5">
              <StatusDot status={ytStatus} /> YouTube{" "}
              {statusLabel(ytStatus)}
            </span>
            {activeCatalogSources.map((id) => (
              <span key={id} className="flex items-center gap-1.5">
                <StatusDot status={catalogStatuses[id] ?? "idle"} />
                {sourceById(id)?.label ?? id}{" "}
                {statusLabel(catalogStatuses[id] ?? "idle")}
              </span>
            ))}
            {catalogPending > 0 && (
              <span className="text-[var(--accent)]">
                {catalogPending} source{catalogPending === 1 ? "" : "s"} still
                loading — YouTube results are ready.
              </span>
            )}
            {ytStatus === "error" && (
              <button
                onClick={() => setRetryTick((v) => v + 1)}
                className="rounded-md border border-red-300/25 px-2 py-0.5 font-semibold text-red-300 hover:bg-red-400/10"
              >
                Retry YouTube
              </button>
            )}
          </div>
        )}

        {fallbackQuery && (
          <p className="mt-2 text-[11.5px] text-amber-300">
            Showing results for{" "}
            <span className="font-semibold">“{fallbackQuery}”</span>.
          </p>
        )}
      </div>

      <div className="mt-5 min-h-0 flex-1 overflow-y-auto pb-8 pr-1">
        {!debounced ? (
          <Browse
            recent={recent}
            browse={browse}
            browseStatus={browseStatus}
            onClearRecent={clearRecent}
            onPick={(q) => {
              setQuery(q);
              addRecent(q);
            }}
          />
        ) : total === 0 &&
          (ytStatus === "loading" || catalogPending > 0) ? (
          <div className="flex flex-col gap-1.5">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="skeleton h-13 rounded-xl" />
            ))}
          </div>
        ) : total === 0 ? (
          <EmptyState
            query={debounced}
            suggestions={didYouMean}
            onPick={setQuery}
            onRetry={() => setRetryTick((v) => v + 1)}
            error={ytError}
          />
        ) : (
          <div className="flex flex-col gap-7">
            {tab === "all" && top && (
              <div className="order-1">
                <TopResult
                  track={top}
                  queue={top.kind === "video" ? videos : songs.length ? songs : videos}
                />
              </div>
            )}

            {(tab === "all" || tab === "songs") && displayedSongs.length > 0 && (
              <section className={videoFirst && tab === "all" ? "order-3" : "order-2"}>
                <div className="mb-2 flex items-baseline justify-between gap-3">
                  <h2 className="text-[15px] font-bold tracking-tight text-surface-90">
                    Songs
                    <span className="ml-2 text-[11px] font-medium tabular-nums text-surface-35">
                      {displayedSongs.length}
                    </span>
                  </h2>
                  <div className="flex items-center gap-1.5">
                    {vibeSeeds && displayedSongs.length > 0 && (
                      <>
                        <button
                          onClick={() =>
                            usePlayer
                              .getState()
                              .playTrack(displayedSongs[0], displayedSongs)
                          }
                          title={`Play the ${vibeSeeds.label} top to bottom`}
                          className="flex items-center gap-1 rounded-full bg-surface-90 px-3 py-1 text-[11.5px] font-semibold text-ink-950 transition-transform hover:scale-[1.03]"
                        >
                          <svg viewBox="0 0 24 24" className="size-3" fill="currentColor">
                            <path d="M8 5v14l11-7z" />
                          </svg>
                          {vibeSeeds.label}
                        </button>
                        <button
                          onClick={() => {
                            const id = useLibrary
                              .getState()
                              .createPlaylist(vibeSeeds.label);
                            for (const t of displayedSongs) {
                              useLibrary.getState().addToPlaylist(id, t);
                            }
                            setSavedMix(debounced);
                          }}
                          disabled={savedMix === debounced}
                          title={`Save these ${displayedSongs.length} songs as a playlist`}
                          className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-[11.5px] font-semibold text-surface-50 transition-colors hover:text-surface-90 disabled:opacity-60"
                        >
                          {savedMix === debounced ? "Saved ✓" : "Save mix"}
                        </button>
                      </>
                    )}
                    {tab === "all" && songs.length > displayedSongs.length && (
                      <button
                        onClick={() => setTab("songs")}
                        className="text-[11.5px] font-semibold text-[var(--accent)] hover:underline"
                      >
                        Show all
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex flex-col gap-0.5">
                  {displayedSongs.map((t) => (
                    <TrackRow key={t.id} track={t} queue={displayedSongs} />
                  ))}
                </div>
                {displayedSongs.length > 0 && resultLimit < MAX_RANKED_SONGS && (
                  <div className="mt-3 flex justify-center">
                    <button
                      onClick={() => setResultLimit((n) => Math.min(n + 40, MAX_RANKED_SONGS))}
                      className="rounded-full border border-white/10 bg-white/[0.03] px-4 py-1.5 text-[12px] font-semibold text-surface-50 transition-colors hover:text-surface-90"
                    >
                      Show more results
                    </button>
                  </div>
                )}
                {tab === "all" && catalog.length > 0 && songs.length > 8 && (
                  <p className="mt-2 text-[10.5px] text-surface-35">
                    Includes catalog matches and alternate versions after the main recording.
                  </p>
                )}
              </section>
            )}

            {(tab === "all" || tab === "videos") && videos.length > 0 && (
              <section className={videoFirst && tab === "all" ? "order-2" : "order-3"}>
                <div className="mb-2 flex items-baseline justify-between gap-3">
                  <h2 className="text-[15px] font-bold tracking-tight text-surface-90">
                    Videos
                    <span className="ml-2 text-[11px] font-medium tabular-nums text-surface-35">
                      {videos.length}
                    </span>
                  </h2>
                  {tab === "all" && (
                    <button
                      onClick={() => setTab("videos")}
                      className="text-[11.5px] font-semibold text-[var(--accent)] hover:underline"
                    >
                      Show all
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {(tab === "all" ? videos.slice(0, 12) : videos).map((t) => (
                    <VideoCard key={t.id} track={t} queue={videos} />
                  ))}
                </div>
              </section>
            )}

            {tab === "all" &&
              catalog.length > 0 &&
              ytSongs.length === 0 &&
              songs.length > 0 && (
                <p className="order-4 text-[10.5px] text-surface-35">
                  YouTube returned no song matches; showing catalog results with
                  full-stream resolution.
                </p>
              )}
            {tab === "songs" && songs.length === 0 && (
              <p className="order-4 text-[12.5px] text-surface-35">
                No song matches.{" "}
                {videos.length > 0 ? "Check the Videos tab." : "Try another query."}
              </p>
            )}
            {tab === "videos" && videos.length === 0 && (
              <p className="order-4 text-[12.5px] text-surface-35">
                No video matches.{" "}
                {songs.length > 0 ? "Check the Songs tab." : "Try another query."}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Browse({
  recent,
  browse,
  browseStatus,
  onClearRecent,
  onPick,
}: {
  recent: string[];
  browse: Track[];
  browseStatus: Status;
  onClearRecent: () => void;
  onPick: (q: string) => void;
}) {
  return (
    <div className="flex flex-col gap-7">
      {recent.length > 0 && (
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-[15px] font-bold tracking-tight text-surface-90">
              Recent searches
            </h2>
            <button
              onClick={onClearRecent}
              className="text-[11px] font-semibold text-surface-35 hover:text-surface-90"
            >
              Clear
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {recent.map((q) => (
              <button
                key={q}
                onClick={() => onPick(q)}
                className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[12px] text-surface-50 transition-colors hover:border-[var(--accent-soft)] hover:text-surface-90"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="size-3 text-surface-35"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M12 8v4l3 2M21 12a9 9 0 11-9-9" />
                </svg>
                {q}
              </button>
            ))}
          </div>
        </section>
      )}

      <section>
        <div className="mb-2 flex items-baseline gap-2.5">
          <h2 className="text-[15px] font-bold tracking-tight text-surface-90">
            Trending on YouTube
          </h2>
          <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
            Real-time
          </span>
        </div>
        {browseStatus === "loading" ? (
          <div className="flex flex-col gap-1.5">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="skeleton h-13 rounded-xl" />
            ))}
          </div>
        ) : browse.length === 0 ? (
          <p className="text-[12.5px] text-surface-35">
            Trending is unavailable right now — type a search above.
          </p>
        ) : (
          <div className="flex flex-col gap-0.5">
            {browse.map((t) => (
              <TrackRow key={t.id} track={t} queue={browse} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function TopResult({ track, queue }: { track: Track; queue: Track[] }) {
  const { current, isPlaying, resolving, togglePlay } = usePlayer();
  const active = current?.id === track.id;
  const videoId = track.videoId || track.id.replace(/^youtube:/, "");
  const youtubeUrl = track.videoId || track.source === "youtube" ? videoId : null;

  return (
    <section className="overflow-hidden rounded-3xl border border-white/8 bg-gradient-to-br from-white/[0.07] via-white/[0.03] to-transparent p-4">
      <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--accent)]">
        Top result
      </div>
      <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="relative size-32 shrink-0 overflow-hidden rounded-2xl bg-[var(--accent-faint)] shadow-xl">
          {track.coverUrl ? (
            <img
              src={track.coverUrl}
              alt=""
              className="size-full object-cover"
              draggable={false}
            />
          ) : (
            <div className="grid size-full place-items-center">
              <svg
                viewBox="0 0 24 24"
                className="size-8 text-[var(--accent)]"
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
          <button
            onClick={() => {
              if (active) togglePlay();
              else usePlayer.getState().playTrack(track, queue);
            }}
            className="absolute inset-0 grid place-items-center bg-black/40 opacity-0 transition-opacity hover:opacity-100 focus:opacity-100"
            aria-label={active && isPlaying ? "Pause" : `Play ${track.title}`}
          >
            {active && resolving ? (
              <svg
                viewBox="0 0 24 24"
                className="size-7 animate-spin text-white"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
              >
                <path d="M21 12a9 9 0 11-9-9" />
              </svg>
            ) : active && isPlaying ? (
              <svg viewBox="0 0 24 24" className="size-8 text-white" fill="currentColor">
                <path d="M7 5h4v14H7zM13 5h4v14h-4z" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" className="size-8 text-white" fill="currentColor">
                <path d="M8 5v14l11-7z" />
              </svg>
            )}
          </button>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-2xl font-bold tracking-tight text-surface-90">
              {track.title}
            </h2>
            {track.official && <OfficialBadge />}
          </div>
          <div className="mt-1 truncate text-[13.5px] text-surface-50">
            {track.artist}
            {track.album ? ` · ${track.album}` : ""}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <SourceBadge source={track.source} kind={track.kind} />
            <span className="text-[10.5px] tabular-nums text-surface-35">
              {formatDuration(track.durationMs)}
            </span>
            {track.views ? (
              <span className="text-[10.5px] text-surface-35">
                {formatViews(track.views)}
              </span>
            ) : null}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              onClick={() => {
                if (active) togglePlay();
                else usePlayer.getState().playTrack(track, queue);
              }}
              className="flex items-center gap-1.5 rounded-full bg-surface-90 px-4 py-1.5 text-[12.5px] font-semibold text-ink-950 transition-transform hover:scale-[1.03]"
            >
              <svg viewBox="0 0 24 24" className="size-3.5" fill="currentColor">
                <path d="M8 5v14l11-7z" />
              </svg>
              {active && isPlaying ? "Pause" : "Play"}
            </button>
            {youtubeUrl && (
              <button
                onClick={() =>
                  void openUrl(`https://www.youtube.com/watch?v=${youtubeUrl}`)
                }
                className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-3.5 py-1.5 text-[12px] font-semibold text-surface-50 transition-colors hover:text-surface-90"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="size-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M14 3h7v7M21 3l-9 9M10 5H5a2 2 0 00-2 2v12a2 2 0 002 2h12a2 2 0 002-2v-5" />
                </svg>
                Open on YouTube
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function VideoCard({ track, queue }: { track: Track; queue: Track[] }) {
  const { current, isPlaying, resolving, togglePlay } = usePlayer();
  const active = current?.id === track.id;
  const videoId = track.videoId || track.id.replace(/^youtube:/, "");

  return (
    <div className="group relative">
      <button
        onClick={() => {
          if (active) togglePlay();
          else usePlayer.getState().playTrack(track, queue);
        }}
        className="block w-full text-left"
      >
        <div className="relative aspect-video overflow-hidden rounded-xl bg-[var(--accent-faint)]">
          {track.coverUrl ? (
            <img
              src={track.coverUrl}
              alt=""
              className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
              loading="lazy"
              draggable={false}
            />
          ) : (
            <div className="grid size-full place-items-center">
              <svg
                viewBox="0 0 24 24"
                className="size-7 text-[var(--accent)]"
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
          <span className="absolute inset-0 grid place-items-center bg-black/30 opacity-0 transition-opacity group-hover:opacity-100">
            {active && resolving ? (
              <svg
                viewBox="0 0 24 24"
                className="size-7 animate-spin text-white"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
              >
                <path d="M21 12a9 9 0 11-9-9" />
              </svg>
            ) : active && isPlaying ? (
              <svg viewBox="0 0 24 24" className="size-8 text-white" fill="currentColor">
                <path d="M7 5h4v14H7zM13 5h4v14h-4z" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" className="size-8 text-white" fill="currentColor">
                <path d="M8 5v14l11-7z" />
              </svg>
            )}
          </span>
          {track.durationMs > 0 && (
            <span className="absolute bottom-1.5 right-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-white">
              {formatDuration(track.durationMs)}
            </span>
          )}
        </div>
        <div className="mt-2 min-w-0">
          <div className="flex min-w-0 items-center gap-1.5">
            <div className="truncate text-[12.5px] font-semibold text-surface-90">
              {track.title}
            </div>
            {track.official && <OfficialBadge />}
          </div>
          <div className="mt-0.5 truncate text-[11px] text-surface-50">
            {track.artist}
            {track.views ? ` · ${formatViews(track.views)}` : ""}
          </div>
        </div>
      </button>
      <button
        onClick={() => void openUrl(`https://www.youtube.com/watch?v=${videoId}`)}
        className="absolute right-1.5 top-1.5 grid size-7 place-items-center rounded-full bg-black/55 text-white/80 opacity-0 backdrop-blur transition-opacity hover:text-white group-hover:opacity-100"
        aria-label="Open on YouTube"
        title="Open on YouTube"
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
          <path d="M14 3h7v7M21 3l-9 9M10 5H5a2 2 0 00-2 2v12a2 2 0 002 2h12a2 2 0 002-2v-5" />
        </svg>
      </button>
    </div>
  );
}

function EmptyState({
  query,
  suggestions,
  onPick,
  onRetry,
  error,
}: {
  query: string;
  suggestions: string[];
  onPick: (q: string) => void;
  onRetry: () => void;
  error: string;
}) {
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center text-center">
      <div className="grid size-14 place-items-center rounded-2xl bg-white/[0.04]">
        <svg
          viewBox="0 0 24 24"
          className="size-6 text-surface-35"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        >
          <path d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z" />
        </svg>
      </div>
      <h2 className="mt-4 text-lg font-bold text-surface-90">
        No results for “{query}”
      </h2>
      <p className="mt-1 max-w-md text-[12.5px] leading-relaxed text-surface-50">
        {error
          ? "YouTube could not be reached. Check your connection and retry."
          : "YouTube returned no songs or videos for this exact query. Try a broader spelling or one of these."}
      </p>
      {suggestions.length > 0 && (
        <div className="mt-4 flex flex-wrap justify-center gap-1.5">
          {suggestions.map((s) => (
            <button
              key={s}
              onClick={() => onPick(s)}
              className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[12px] text-surface-50 transition-colors hover:border-[var(--accent-soft)] hover:text-surface-90"
            >
              {s}
            </button>
          ))}
        </div>
      )}
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        <button
          onClick={onRetry}
          className="rounded-full bg-surface-90 px-4 py-1.5 text-[12.5px] font-semibold text-ink-950 transition-transform hover:scale-[1.03]"
        >
          Try again
        </button>
        <button
          onClick={() =>
            void openUrl(
              `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
            )
          }
          className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-3.5 py-1.5 text-[12px] font-semibold text-surface-50 transition-colors hover:text-surface-90"
        >
          <svg
            viewBox="0 0 24 24"
            className="size-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M14 3h7v7M21 3l-9 9M10 5H5a2 2 0 00-2 2v12a2 2 0 002 2h12a2 2 0 002-2v-5" />
          </svg>
          Open YouTube search
        </button>
      </div>
    </div>
  );
}
