import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { clsx } from "clsx";
import { usePlayer, type Track } from "../stores/player";
import { useHistory } from "../stores/history";
import { useLibrary } from "../stores/library";
import { useSettings } from "../stores/settings";
import {
  browseCategories,
  categoryTracks,
  cityCharts,
  cityChartTracks,
  discoverMusic,
  relatedMusic,
  topCharts,
  REGIONS,
  type BrowseCategoryDto,
  type CityChartDto,
  type DiscoverKind,
  type SearchTrackDto,
} from "../lib/api";
import { TrackCard } from "./TrackCard";
import { TrackRow } from "./TrackRow";

const ROW_CAP = 12;
const ROW_TTL = 10 * 60 * 1000;
const FORYOU_TTL = 15 * 60 * 1000;
const CLEAN_DISCOVERY_SOURCES = ["youtube", "deezer"];

/** Soft edge fade for horizontal snap rails — content dissolves at the edges. */
const RAIL_FADE: CSSProperties = {
  maskImage:
    "linear-gradient(to right, transparent 0, black 28px, black calc(100% - 28px), transparent 100%)",
  WebkitMaskImage:
    "linear-gradient(to right, transparent 0, black 28px, black calc(100% - 28px), transparent 100%)",
};

interface CachedRow {
  at: number;
  tracks: Track[];
}

const rowCache = new Map<string, CachedRow>();
let citiesCache: CityChartDto[] | null = null;
let categoriesCache: BrowseCategoryDto[] | null = null;

interface RowState {
  status: "idle" | "loading" | "done" | "error";
  tracks: Track[];
  error?: string;
}

function greeting() {
  const h = new Date().getHours();
  if (h < 5) return "Listening late";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

function toTracks(dtos: SearchTrackDto[]): Track[] {
  return dtos.map((d) => ({ ...d, source: d.source as Track["source"] }));
}

function Row({
  title,
  tag,
  state,
}: {
  title: string;
  tag: string;
  state: RowState;
}) {
  const { playTrack } = usePlayer();
  if (state.status === "idle") return null;
  return (
    <section className="mt-8 first:mt-0">
      <div className="flex items-center justify-between gap-2.5">
        <div className="flex items-baseline gap-2.5">
          <h2 className="text-[16px] font-bold tracking-tight text-surface-90">
            {title}
          </h2>
          <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
            {tag}
          </span>
        </div>
        {state.status === "done" && state.tracks.length > 0 && (
          <button
            onClick={() => playTrack(state.tracks[0], state.tracks)}
            className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-[11px] font-semibold text-surface-70 transition-colors hover:border-[var(--accent-soft)] hover:text-surface-90"
          >
            Play all
          </button>
        )}
      </div>
      {state.status === "loading" ? (
        <div className="mt-3 flex gap-3 overflow-hidden">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="skeleton h-36 w-72 shrink-0 rounded-2xl" />
          ))}
        </div>
      ) : state.status === "error" ? (
        <p className="mt-3 text-[12.5px] text-surface-35">{state.error}</p>
      ) : state.tracks.length === 0 ? (
        <p className="mt-3 text-[12.5px] text-surface-35">Nothing here yet.</p>
      ) : (
        <div
          className="mt-3 flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2 scrollbar-hide"
          style={RAIL_FADE}
        >
          {state.tracks.map((t) => (
            <TrackCard
              key={t.id}
              track={t}
              queue={state.tracks}
              className="w-72 shrink-0 snap-start"
            />
          ))}
        </div>
      )}
    </section>
  );
}/** Your-stats shelf (Spotify Wrapped / Apple Replay, pocket-size): total
 * plays, top artist, and your most-played tracks with one-tap playback. */
function StatsShelf() {
  const totalPlays = useHistory((s) =>
    Object.values(s.plays).reduce((sum, n) => sum + n, 0),
  );
  const plays = useHistory((s) => s.plays);
  const artistScores = useHistory((s) => s.artistScores);
  const topTracksFn = useHistory((s) => s.topTracks);
  const favCount = useLibrary((s) => s.favorites.length);
  if (totalPlays === 0) return null;
  const top = topTracksFn(6);
  const topArtist = Object.entries(artistScores).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "—";
  void plays;
  return (
    <section className="mt-8 rounded-3xl border border-white/8 bg-white/[0.02] p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
            Your stats
          </span>
          <h2 className="mt-0.5 text-lg font-bold tracking-tight text-surface-90">
            Listening so far
          </h2>
        </div>
        <div className="flex gap-5 text-center">
          <div>
            <div className="text-lg font-bold tabular-nums text-surface-90">{totalPlays}</div>
            <div className="text-[10.5px] uppercase tracking-wide text-surface-35">plays</div>
          </div>
          <div>
            <div className="max-w-32 truncate text-lg font-bold text-surface-90 capitalize">{topArtist}</div>
            <div className="text-[10.5px] uppercase tracking-wide text-surface-35">top artist</div>
          </div>
          <div>
            <div className="text-lg font-bold tabular-nums text-surface-90">{favCount}</div>
            <div className="text-[10.5px] uppercase tracking-wide text-surface-35">liked</div>
          </div>
        </div>
      </div>
      {top.length > 0 && (
        <div className="mt-3 grid grid-cols-1 gap-1 lg:grid-cols-2">
          {top.map((t, idx) => (
            <TrackRow key={t.id} track={t} rank={idx + 1} queue={top} />
          ))}
        </div>
      )}
    </section>
  );
}

export function HomeView({
  onOpenCategory,
}: {
  onOpenCategory: (c: BrowseCategoryDto) => void;
}) {
  const {
    jamendoClientId,
    youtubeApiKey,
    pipedInstance,
    region,
    cityId,
    setRegion,
    setCityId,
  } = useSettings();
  const { playTrack } = usePlayer();
  const [regionMenuOpen, setRegionMenuOpen] = useState(false);
  const [showAllCharts, setShowAllCharts] = useState(false);
  const [showAllCity, setShowAllCity] = useState(false);

  const entries = useHistory((s) => s.entries);
  const totalPlays = useHistory((s) =>
    Object.values(s.plays).reduce((sum, n) => sum + n, 0),
  );
  const historyTick = Math.floor(totalPlays / 10);
  const smartSeedsFn = useHistory((s) => s.smartSeeds);
  const favorites = useLibrary((s) => s.favorites);

  const keys = useMemo(
    () => ({
      jamendoClientId: jamendoClientId.trim() || undefined,
      youtubeApiKey: youtubeApiKey.trim() || undefined,
      pipedInstance: pipedInstance.trim() || undefined,
    }),
    [jamendoClientId, youtubeApiKey, pipedInstance],
  );

  const recent = useMemo(
    () => entries.slice(0, ROW_CAP).map((e) => e.track),
    [entries],
  );

  const seeds = useMemo(
    () => smartSeedsFn(favorites, 3),
    // Recompute on favorites or every 10 plays; not on every history write.
    [smartSeedsFn, favorites, historyTick],
  );
  const seedKey = useMemo(() => seeds.map((s) => s.id).join("|"), [seeds]);

  const [cities, setCities] = useState<CityChartDto[]>([]);
  const [cityState, setCityState] = useState<RowState>({
    status: "idle",
    tracks: [],
  });
  const [trending, setTrending] = useState<RowState>({
    status: "idle",
    tracks: [],
  });
  const [fresh, setFresh] = useState<RowState>({ status: "idle", tracks: [] });
  const [forYou, setForYou] = useState<RowState>({
    status: "idle",
    tracks: [],
  });
  const [categories, setCategories] = useState<BrowseCategoryDto[]>([]);
  const [genreRails, setGenreRails] = useState<Record<number, RowState>>({});
  const [charts, setCharts] = useState<RowState>({
    status: "idle",
    tracks: [],
  });

  // Load curated City Charts index + Genre categories once per session.
  useEffect(() => {
    let cancelled = false;
    if (citiesCache) {
      setCities(citiesCache);
    } else {
      cityCharts()
        .then((list) => {
          citiesCache = list;
          if (!cancelled) setCities(list);
        })
        .catch(() => {});
    }
    if (categoriesCache) {
      setCategories(categoriesCache);
    } else {
      browseCategories()
        .then((cats) => {
          categoriesCache = cats;
          if (!cancelled) setCategories(cats);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, []);

  const activeCity = useMemo(
    () => cities.find((c) => c.id === cityId) ?? cities[0] ?? null,
    [cities, cityId],
  );

  // Load live Apple Music City Chart tracks whenever activeCity changes.
  useEffect(() => {
    if (!activeCity) return;
    let cancelled = false;
    const key = `city:${activeCity.playlistId}`;
    const cached = rowCache.get(key);
    if (cached) {
      setCityState({ status: "done", tracks: cached.tracks });
      if (Date.now() - cached.at < ROW_TTL) return;
    } else {
      setCityState({ status: "loading", tracks: [] });
    }
    cityChartTracks(activeCity.playlistId)
      .then((list) => {
        if (cancelled) return;
        const tracks = toTracks(list);
        rowCache.set(key, { at: Date.now(), tracks });
        setCityState({ status: "done", tracks });
      })
      .catch((e) => {
        if (!cancelled && !cached) {
          setCityState({
            status: "error",
            tracks: [],
            error: String(e),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeCity]);

  // Real-time Country / Global Top 100 chart (Apple Music Daily Top 100 + iTunes RSS)
  useEffect(() => {
    let cancelled = false;
    const key = `charts:${region || "global"}`;
    const cached = rowCache.get(key);
    if (cached) {
      setCharts({ status: "done", tracks: cached.tracks });
      if (Date.now() - cached.at < ROW_TTL) return;
    } else {
      setCharts({ status: "loading", tracks: [] });
    }
    topCharts(region || undefined)
      .then((list) => {
        if (cancelled) return;
        const tracks = toTracks(list);
        rowCache.set(key, { at: Date.now(), tracks });
        setCharts({ status: "done", tracks });
      })
      .catch(() => {
        if (!cancelled && !cached) {
          setCharts({ status: "error", tracks: [] });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [region]);

  // Trending now + new releases, cached across view switches.
  useEffect(() => {
    let cancelled = false;
    const load = (
      kind: DiscoverKind,
      set: (r: RowState) => void,
    ) => {
      const key = `discover:${kind}`;
      const cached = rowCache.get(key);
      if (cached) {
        set({ status: "done", tracks: cached.tracks });
        if (Date.now() - cached.at < ROW_TTL) return;
      } else {
        set({ status: "loading", tracks: [] });
      }
      discoverMusic(CLEAN_DISCOVERY_SOURCES, keys, kind)
        .then((list) => {
          if (cancelled) return;
          const tracks = toTracks(list)
            .filter((t) => t.source !== "audius" && t.source !== "jamendo")
            .slice(0, ROW_CAP);
          rowCache.set(key, { at: Date.now(), tracks });
          set({ status: "done", tracks });
        })
        .catch((e) => {
          if (cancelled || cached) return;
          set({ status: "error", tracks: [], error: String(e) });
        });
    };
    load("trending", setTrending);
    load("new", setFresh);
    return () => {
      cancelled = true;
    };
  }, [keys]);

  // Genres & Moods — live Top 50 rail per category for the first six genres.
  useEffect(() => {
    if (categories.length === 0) return;
    let cancelled = false;
    const loadGenre = (c: BrowseCategoryDto) => {
      const key = `genre:${c.id}:${region || "global"}`;
      const cached = rowCache.get(key);
      if (cached) {
        setGenreRails((prev) => ({
          ...prev,
          [c.id]: { status: "done", tracks: cached.tracks },
        }));
        if (Date.now() - cached.at < ROW_TTL) return;
      } else {
        setGenreRails((prev) => ({
          ...prev,
          [c.id]: { status: "loading", tracks: [] },
        }));
      }
      categoryTracks(c.id, c.name, region)
        .then((list) => {
          if (cancelled) return;
          const tracks = toTracks(list).slice(0, ROW_CAP);
          rowCache.set(key, { at: Date.now(), tracks });
          setGenreRails((prev) => ({
            ...prev,
            [c.id]: { status: "done", tracks },
          }));
        })
        .catch((e) => {
          if (cancelled) return;
          setGenreRails((prev) => ({
            ...prev,
            [c.id]: { status: "error", tracks: [], error: String(e) },
          }));
        });
    };
    categories.slice(0, 6).forEach(loadGenre);
    return () => {
      cancelled = true;
    };
  }, [categories, region]);

  // "For you" — YouTube radio seeded from favorites & smart non-skipped history.
  // Cached per seed set and only recomputed every 10 plays / on favorite changes.
  useEffect(() => {
    if (seeds.length === 0) {
      setForYou({ status: "idle", tracks: [] });
      return;
    }
    let cancelled = false;
    const key = `foryou:${seedKey}:${region}:${historyTick}`;
    const cached = rowCache.get(key);
    if (cached) {
      setForYou({ status: "done", tracks: cached.tracks });
      if (Date.now() - cached.at < FORYOU_TTL) return;
    } else {
      setForYou({ status: "loading", tracks: [] });
    }
    Promise.all(
      seeds.map((s) =>
        relatedMusic(
          {
            id: s.id,
            title: s.title,
            artist: s.artist,
            source: s.source,
            durationMs: s.durationMs,
          },
          CLEAN_DISCOVERY_SOURCES,
          keys,
          region,
        ).catch(() => [] as SearchTrackDto[]),
      ),
    ).then((groups) => {
      if (cancelled) return;
      const seen = new Set<string>();
      const merged: Track[] = [];
      outer: for (const g of groups) {
        for (const d of g) {
          if (d.source === "audius" || d.source === "jamendo") continue;
          if (!seen.has(d.id)) {
            seen.add(d.id);
            merged.push({ ...d, source: d.source as Track["source"] });
          }
          if (merged.length >= ROW_CAP) break outer;
        }
      }
      rowCache.set(key, { at: Date.now(), tracks: merged });
      setForYou({ status: "done", tracks: merged });
    });
    return () => {
      cancelled = true;
    };
  }, [seedKey, seeds, keys, region, historyTick]);

  const displayedCityTracks = showAllCity
    ? cityState.tracks
    : cityState.tracks.slice(0, 10);
  const displayedChartTracks = showAllCharts
    ? charts.tracks.slice(0, 50)
    : charts.tracks.slice(0, 10);

  return (
    <div className="flex h-full flex-col px-8 pt-7">
      <div className="flex items-baseline justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-surface-90">
            {greeting()}
          </h1>
          <p className="mt-1 text-[13.5px] text-surface-50">
            Real-time Apple Music City Charts, Country Top 100 & full-length
            intelligent streaming.
          </p>
        </div>
      </div>

      <div className="mt-5 min-h-0 flex-1 overflow-y-auto pb-10 pr-1">
        {/* 1. City Pulse — Real-Time Apple Music City Charts (Dublin, NYC, London, LA, etc.) */}
        {cities.length > 0 && (
          <section className="rounded-3xl border border-white/8 bg-white/[0.02] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="size-2 rounded-full bg-emerald-400 animate-pulse" />
                  <span className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
                    Live Apple Music City Charts
                  </span>
                </div>
                <h2 className="mt-0.5 text-lg font-bold tracking-tight text-surface-90">
                  {activeCity ? activeCity.name : "City Pulse"}
                  {activeCity && (
                    <span className="ml-2 text-[13px] font-normal text-surface-50">
                      · {activeCity.country}
                    </span>
                  )}
                </h2>
              </div>

              {cityState.status === "done" && cityState.tracks.length > 0 && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setShowAllCity((v) => !v)}
                    className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[11.5px] font-semibold text-surface-50 transition-colors hover:text-surface-90"
                  >
                    {showAllCity
                      ? "Show Top 10"
                      : `Show All ${cityState.tracks.length}`}
                  </button>
                  <button
                    onClick={() =>
                      playTrack(cityState.tracks[0], cityState.tracks)
                    }
                    className="flex items-center gap-1.5 rounded-full bg-surface-90 px-3.5 py-1.5 text-[12px] font-semibold text-ink-950 transition-transform hover:scale-[1.03]"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="size-3.5"
                      fill="currentColor"
                    >
                      <path d="M8 5v14l11-7z" />
                    </svg>
                    Play {activeCity?.city ?? "City"} Top 25
                  </button>
                </div>
              )}
            </div>

            {/* City Selector Pills */}
            <div
              className="mt-3.5 flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1.5 scrollbar-hide"
              style={RAIL_FADE}
            >
              {cities.map((c) => {
                const selected = activeCity?.id === c.id;
                return (
                  <button
                    key={c.id}
                    onClick={() => setCityId(c.id)}
                    className={clsx(
                      "shrink-0 snap-start rounded-full border px-3.5 py-1.5 text-[12px] font-semibold transition-all",
                      selected
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-surface-90 shadow-sm"
                        : "border-white/10 bg-white/[0.03] text-surface-50 hover:border-white/20 hover:text-surface-90",
                    )}
                  >
                    {c.city}
                    <span className="ml-1.5 text-[10px] opacity-65">
                      {c.country === "Ireland"
                        ? "IE"
                        : c.country === "United States"
                          ? "US"
                          : c.country === "United Kingdom"
                            ? "UK"
                            : c.country}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* City Chart Tracks */}
            {cityState.status === "loading" ? (
              <div className="mt-3 grid grid-cols-1 gap-1.5 lg:grid-cols-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="skeleton h-13 rounded-xl" />
                ))}
              </div>
            ) : cityState.status === "error" ||
              cityState.tracks.length === 0 ? (
              <p className="mt-3 text-[12.5px] text-surface-35">
                City chart temporarily unavailable — try another city.
              </p>
            ) : (
              <div className="mt-3 grid grid-cols-1 gap-1 lg:grid-cols-2">
                {displayedCityTracks.map((t, idx) => (
                  <TrackRow
                    key={t.id}
                    track={t}
                    rank={idx + 1}
                    queue={cityState.tracks}
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {/* 2. Daily Top 100 Charts — Regional (Ireland default, Global, US, UK, etc.) */}
        {charts.status !== "idle" && (
          <section className="mt-8">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5">
                <h2 className="text-[16px] font-bold tracking-tight text-surface-90">
                  Daily Top 100
                </h2>
                <div className="relative">
                  <button
                    onClick={() => setRegionMenuOpen((o) => !o)}
                    className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[11.5px] font-semibold text-surface-70 transition-colors hover:border-[var(--accent-soft)] hover:text-surface-90"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="size-3.5 text-[var(--accent)]"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                    >
                      <circle cx="12" cy="12" r="9" />
                      <path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3z" />
                    </svg>
                    {region
                      ? (REGIONS.find((r) => r.code === region)?.name ?? region)
                      : "Global Top 100"}
                    <svg
                      viewBox="0 0 24 24"
                      className="size-3 opacity-70"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                  {regionMenuOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-40"
                        onClick={() => setRegionMenuOpen(false)}
                      />
                      <div className="glass absolute left-0 top-8 z-50 max-h-72 w-56 overflow-y-auto rounded-xl p-1.5 shadow-2xl">
                        <button
                          onClick={() => {
                            setRegion("");
                            setRegionMenuOpen(false);
                          }}
                          className={clsx(
                            "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] transition-colors",
                            region === ""
                              ? "text-[var(--accent)] font-semibold"
                              : "text-surface-50 hover:bg-white/5 hover:text-surface-90",
                          )}
                        >
                          <span className="flex-1 truncate">
                            Global Top 100
                          </span>
                          {region === "" && (
                            <span className="text-[11px]">✓</span>
                          )}
                        </button>
                        {REGIONS.map((r) => (
                          <button
                            key={r.code}
                            onClick={() => {
                              setRegion(r.code);
                              setRegionMenuOpen(false);
                            }}
                            className={clsx(
                              "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] transition-colors",
                              region === r.code
                                ? "text-[var(--accent)] font-semibold"
                                : "text-surface-50 hover:bg-white/5 hover:text-surface-90",
                            )}
                          >
                            <span className="flex-1 truncate">{r.name}</span>
                            <span className="text-[10px] font-medium uppercase tracking-wide text-surface-35">
                              {r.code}
                            </span>
                            {region === r.code && (
                              <span className="text-[11px]">✓</span>
                            )}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </div>

              {charts.status === "done" && charts.tracks.length > 0 && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setShowAllCharts((v) => !v)}
                    className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-[11px] font-semibold text-surface-50 transition-colors hover:text-surface-90"
                  >
                    {showAllCharts
                      ? "Show Top 10"
                      : `Show Top ${Math.min(50, charts.tracks.length)}`}
                  </button>
                  <button
                    onClick={() => playTrack(charts.tracks[0], charts.tracks)}
                    className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-[11px] font-semibold text-surface-70 transition-colors hover:border-[var(--accent-soft)] hover:text-surface-90"
                  >
                    Play Chart
                  </button>
                </div>
              )}
            </div>

            {charts.status === "loading" ? (
              <div className="mt-3 grid grid-cols-1 gap-1.5 lg:grid-cols-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="skeleton h-13 rounded-xl" />
                ))}
              </div>
            ) : charts.status === "error" || charts.tracks.length === 0 ? (
              <p className="mt-3 text-[12.5px] text-surface-35">
                Charts unavailable right now.
              </p>
            ) : (
              <div className="mt-3 grid grid-cols-1 gap-1 lg:grid-cols-2">
                {displayedChartTracks.map((t, idx) => (
                  <TrackRow
                    key={t.id}
                    track={t}
                    rank={idx + 1}
                    queue={charts.tracks}
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {/* 3. Browse categories — Real Genre Top 50s */}
        {categories.length > 0 && (
          <section className="mt-8">
            <div className="flex items-baseline gap-2.5">
              <h2 className="text-[16px] font-bold tracking-tight text-surface-90">
                Browse genres & moods
              </h2>
              <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
                Live Genre Top 50
              </span>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-4 xl:grid-cols-6">
              {categories.map((c) => (
                <button
                  key={c.id}
                  onClick={() => onOpenCategory(c)}
                  className="group relative aspect-[4/3] overflow-hidden rounded-2xl bg-[var(--accent-faint)] text-left"
                  title={`Browse ${c.name} Top 50`}
                >
                  {c.coverUrl ? (
                    <img
                      src={c.coverUrl}
                      alt=""
                      className="absolute inset-0 size-full object-cover transition-transform duration-300 group-hover:scale-105"
                      loading="lazy"
                      draggable={false}
                    />
                  ) : (
                    <svg
                      viewBox="0 0 24 24"
                      className="absolute inset-0 m-auto size-7 text-[var(--accent)]"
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
                  <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent p-2.5 pt-8">
                    <span className="text-[12.5px] font-semibold text-white">
                      {c.name}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        <StatsShelf />
        {forYou.status !== "idle" && (
          <Row title="Made for you" tag="Smart Taste Mix" state={forYou} />
        )}
        <Row title="Trending now" tag="Real-Time Hits" state={trending} />
        <Row title="New This Week" tag="Fresh Drops" state={fresh} />

        {/* 4. Genres & Moods — live Top 50 rails per genre */}
        {categories.length > 0 && (
          <section className="mt-8">
            <div className="flex items-baseline gap-2.5">
              <h2 className="text-[16px] font-bold tracking-tight text-surface-90">
                Genres & Moods
              </h2>
              <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
                Live Top 50
              </span>
            </div>
            <div className="mt-4 flex flex-col">
              {categories.slice(0, 6).map((c) => (
                <Row
                  key={c.id}
                  title={c.name}
                  tag="Live Top 50"
                  state={genreRails[c.id] ?? { status: "idle", tracks: [] }}
                />
              ))}
            </div>
          </section>
        )}

        {recent.length > 0 && (
          <Row
            title="Recently played"
            tag="History"
            state={{ status: "done", tracks: recent }}
          />
        )}
      </div>
    </div>
  );
}
