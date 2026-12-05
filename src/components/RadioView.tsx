import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clsx } from "clsx";
import {
  radioCountries,
  radioStations,
  type RadioCountryDto,
  type RadioStationDto,
} from "../lib/api";
import { usePlayer, type Track } from "../stores/player";
import {
  getCachedRadioArtwork,
  useRadioArtwork,
} from "../lib/radioArtwork";
import { useLibrary } from "../stores/library";
import { useToast } from "../stores/toast";

const PAGE_SIZE = 80;

const QUICK_COUNTRIES = [
  "IN",
  "IE",
  "US",
  "GB",
  "DE",
  "FR",
  "JP",
  "BR",
  "NG",
  "AU",
];

const GENRES = [
  { label: "All genres", tag: "" },
  { label: "Bollywood", tag: "bollywood" },
  { label: "Indian", tag: "indian" },
  { label: "Pop", tag: "pop" },
  { label: "Rock", tag: "rock" },
  { label: "Hip-Hop", tag: "hip hop" },
  { label: "Electronic", tag: "electronic" },
  { label: "Jazz", tag: "jazz" },
  { label: "Classical", tag: "classical" },
  { label: "Country", tag: "country" },
  { label: "Reggae", tag: "reggae" },
  { label: "Metal", tag: "metal" },
  { label: "News", tag: "news" },
  { label: "Talk", tag: "talk" },
];

const ART_PALETTES = [
  "linear-gradient(145deg, #fff0f3 0%, #ffe0e8 55%, #fff8e8 100%)",
  "linear-gradient(145deg, #eef4ff 0%, #e3ecff 55%, #f9f3ff 100%)",
  "linear-gradient(145deg, #e8fff8 0%, #dff7ed 55%, #f5fff9 100%)",
  "linear-gradient(145deg, #fff5e5 0%, #ffe9cc 55%, #fffaf1 100%)",
  "linear-gradient(145deg, #f5efff 0%, #ebddff 55%, #fdf8ff 100%)",
];

const regionNames =
  typeof Intl.DisplayNames === "function"
    ? new Intl.DisplayNames(["en"], { type: "region" })
    : null;

function displayCountry(code: string, fallback: string) {
  try {
    return regionNames?.of(code) || fallback.replace(/^The /, "");
  } catch {
    return fallback.replace(/^The /, "");
  }
}

function toTrack(station: RadioStationDto): Track {
  return {
    id: `radio:${station.id}`,
    title: station.name,
    artist: [displayCountry(station.countryCode, station.country), station.language]
      .filter((part): part is string => Boolean(part))
      .join(" · "),
    album: station.tags.length > 0 ? station.tags.join(" · ") : "Live radio",
    durationMs: 0,
    coverUrl: station.favicon,
    streamUrl: station.url,
    source: "radio",
    hls: station.hls,
    official: false,
    kind: "song",
  };
}

function artBackground(seed: string) {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return ART_PALETTES[hash % ART_PALETTES.length];
}

function StationArt({
  station,
  playing,
}: {
  station: RadioStationDto;
  playing: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const [shouldLoadArtwork, setShouldLoadArtwork] = useState(false);

  useEffect(() => {
    const node = containerRef.current;
    if (!node || !station.favicon) return;
    if (typeof IntersectionObserver === "undefined") {
      setShouldLoadArtwork(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldLoadArtwork(true);
          observer.disconnect();
        }
      },
      { rootMargin: "320px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [station.favicon, station.id]);

  const artwork = useRadioArtwork(
    station.id,
    shouldLoadArtwork ? station.favicon : undefined,
  );

  return (
    <div
      ref={containerRef}
      className="relative grid size-13 shrink-0 place-items-center overflow-hidden rounded-xl ring-1 ring-black/5"
      style={{ background: artBackground(station.countryCode || station.name) }}
    >
      {artwork && !failed ? (
        <img
          src={artwork}
          alt=""
          className="size-full object-contain p-1"
          loading="lazy"
          draggable={false}
          onError={() => setFailed(true)}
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
          <path d="M4.9 19.1a10 10 0 010-14.2M19.1 4.9a10 10 0 010 14.2M8.5 15.5a5 5 0 010-7M15.5 8.5a5 5 0 010 7" />
          <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      )}
      <span
        className={clsx(
          "absolute inset-0 grid place-items-center bg-white/75 backdrop-blur-[1px] transition-opacity",
          playing
            ? "opacity-100"
            : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
        )}
      >
        {playing ? (
          <span className="flex h-5 items-end gap-[3px]" aria-label="Playing live">
            {[9, 16, 11, 20].map((height, index) => (
              <span
                key={index}
                className="w-[3px] animate-pulse rounded-full bg-[var(--accent)]"
                style={{
                  height,
                  animationDelay: `${index * 120}ms`,
                }}
              />
            ))}
          </span>
        ) : (
          <svg viewBox="0 0 24 24" className="size-5 text-[var(--accent)]" fill="currentColor">
            <path d="M8 5v14l11-7z" />
          </svg>
        )}
      </span>
    </div>
  );
}

function StationCard({
  station,
  selected,
  playing,
  favorite,
  onPlay,
  onFavorite,
}: {
  station: RadioStationDto;
  selected: boolean;
  playing: boolean;
  favorite: boolean;
  onPlay: () => void;
  onFavorite: () => void;
}) {
  const meta = [
    displayCountry(station.countryCode, station.country),
    station.bitrate > 0 ? `${station.bitrate} kbps` : null,
    station.hls ? "HLS" : station.codec,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div
      className={clsx(
        "group relative flex min-w-0 items-center gap-2 rounded-2xl border bg-white/70 p-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all",
        selected
          ? "border-[var(--accent-soft)] bg-[var(--accent-faint)] shadow-[0_8px_24px_-16px_var(--accent-glow)]"
          : "border-black/[0.055] hover:-translate-y-px hover:border-[var(--accent-soft)] hover:bg-white hover:shadow-[0_10px_24px_-18px_rgba(15,23,42,0.25)]",
      )}
    >
      <button
        onClick={onPlay}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
        title={`${playing ? "Pause" : "Tune in to"} ${station.name}`}
      >
        <StationArt station={station} playing={playing} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              className={clsx(
                "truncate text-[13px] font-semibold",
                selected ? "text-[var(--accent)]" : "text-surface-90",
              )}
            >
              {station.name}
            </span>
          </div>
          <div className="mt-0.5 truncate text-[11px] font-medium text-surface-50">
            {meta}
          </div>
          <div className="mt-1 flex min-w-0 items-center gap-1 overflow-hidden">
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-rose-500/10 px-1.5 py-0.5 text-[8.5px] font-extrabold uppercase tracking-[0.1em] text-rose-600">
              <span className="size-1 rounded-full bg-rose-500" />
              Live
            </span>
            {station.tags.slice(0, 2).map((tag) => (
              <span
                key={tag}
                className="max-w-24 truncate rounded-full bg-black/[0.035] px-1.5 py-0.5 text-[9px] font-medium text-surface-35"
              >
                {tag}
              </span>
            ))}
          </div>
        </div>
      </button>

      <button
        onClick={onFavorite}
        className={clsx(
          "grid size-7 shrink-0 place-items-center rounded-full transition-colors",
          favorite
            ? "text-[var(--accent)] hover:bg-[var(--accent-soft)]"
            : "text-surface-35 hover:bg-[var(--surface-hover)] hover:text-surface-90",
        )}
        title={favorite ? "Remove station from favorites" : "Save station"}
        aria-label={favorite ? "Remove station from favorites" : "Save station"}
      >
        <svg
          viewBox="0 0 24 24"
          className="size-3.5"
          fill={favorite ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        >
          <path d="M12 21s-7.5-4.7-9.5-9C1.2 9.2 2.7 6 5.8 6c2 0 3.4 1.2 4.2 2.4h4C14.8 7.2 16.2 6 18.2 6c3.1 0 4.6 3.2 3.3 6-2 4.3-9.5 9-9.5 9z" />
        </svg>
      </button>
    </div>
  );
}

function GlobeArt() {
  return (
    <div className="relative hidden h-52 w-60 shrink-0 items-center justify-center xl:flex">
      <div className="absolute inset-0 rounded-full border border-white/70" />
      <div className="absolute inset-4 rounded-full border border-[var(--accent)]/20" />
      <svg
        viewBox="0 0 220 220"
        className="size-48 text-[var(--accent)]"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        opacity="0.6"
        aria-hidden
      >
        <circle cx="110" cy="110" r="82" />
        <ellipse cx="110" cy="110" rx="42" ry="82" />
        <ellipse cx="110" cy="110" rx="82" ry="28" />
        <path d="M31 92c43 20 115 20 158 0M31 132c43-20 115-20 158 0" />
        <path d="M60 58c18 32 18 72 0 104M160 58c-18 32-18 72 0 104" />
      </svg>
      <div className="absolute left-[22%] top-[34%] size-2 animate-ping rounded-full bg-[var(--accent)]" />
      <div className="absolute bottom-[31%] right-[19%] size-1.5 rounded-full bg-[var(--accent)] shadow-[0_0_0_5px_var(--accent-soft)]" />
      <div className="absolute right-0 top-4 rounded-full border border-white/80 bg-white/85 px-2.5 py-1 text-[9px] font-bold uppercase tracking-[0.14em] text-surface-50 shadow-sm">
        On air worldwide
      </div>
    </div>
  );
}

export function RadioView() {
  const {
    current,
    isPlaying,
    togglePlay,
    playTrack,
  } = usePlayer();
  const favorites = useLibrary((state) => state.favorites);
  const toggleFavorite = useLibrary((state) => state.toggleFavorite);
  const showToast = useToast((state) => state.showToast);

  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [country, setCountry] = useState("");
  const [tag, setTag] = useState("");
  const [countries, setCountries] = useState<RadioCountryDto[]>([]);
  const [stations, setStations] = useState<RadioStationDto[]>([]);
  const [status, setStatus] = useState<"loading" | "done" | "error">("loading");
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);
  const loadSeq = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 320);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let cancelled = false;
    radioCountries()
      .then((list) => {
        if (!cancelled) setCountries(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const seq = ++loadSeq.current;
    setStatus("loading");
    setStations([]);
    setHasMore(false);
    setNextOffset(0);
    radioStations({
      query: debouncedQuery,
      country,
      tag,
      limit: PAGE_SIZE,
      offset: 0,
    })
      .then((page) => {
        if (seq !== loadSeq.current) return;
        setStations(page.stations);
        setHasMore(page.hasMore);
        setNextOffset(PAGE_SIZE);
        setStatus("done");
      })
      .catch(() => {
        if (seq !== loadSeq.current) return;
        setStatus("error");
      });
  }, [debouncedQuery, country, tag, reloadKey]);

  const countryName = useMemo(() => {
    const item = countries.find((entry) => entry.code === country);
    return item ? displayCountry(item.code, item.name) : "Worldwide";
  }, [countries, country]);

  const genreName = useMemo(
    () => GENRES.find((item) => item.tag === tag)?.label || "All genres",
    [tag],
  );

  const favoriteIds = useMemo(
    () => new Set(favorites.map((track) => track.id)),
    [favorites],
  );

  const stationTracks = useMemo(() => stations.map(toTrack), [stations]);

  const handleStation = useCallback(
    (station: RadioStationDto) => {
      const track = toTrack(station);
      if (current?.id === track.id) {
        togglePlay();
        return;
      }
      const queue = stationTracks.map((item) => {
        if (item.id !== track.id) return item;
        const artwork = getCachedRadioArtwork(station.id, station.favicon);
        return artwork ? { ...item, coverUrl: artwork } : item;
      });
      playTrack(track, queue);
    },
    [current?.id, playTrack, stationTracks, togglePlay],
  );

  const handleFavorite = useCallback(
    (station: RadioStationDto) => {
      const track = toTrack(station);
      const existed = favoriteIds.has(track.id);
      toggleFavorite(track);
      showToast(
        existed
          ? `Removed "${station.name}" from favorites`
          : `Saved "${station.name}" to favorites`,
      );
    },
    [favoriteIds, showToast, toggleFavorite],
  );

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    const seq = loadSeq.current;
    setLoadingMore(true);
    try {
      const page = await radioStations({
        query: debouncedQuery,
        country,
        tag,
        limit: PAGE_SIZE,
        offset: nextOffset,
      });
      if (seq !== loadSeq.current) return;
      setStations((previous) => {
        const seen = new Set(previous.map((station) => station.id));
        return [...previous, ...page.stations.filter((station) => !seen.has(station.id))];
      });
      setHasMore(page.hasMore);
      setNextOffset((offset) => offset + PAGE_SIZE);
    } catch {
      if (seq === loadSeq.current) {
        showToast("Couldn't load more stations. Try again.");
      }
    } finally {
      if (seq === loadSeq.current) setLoadingMore(false);
    }
  }, [country, debouncedQuery, hasMore, loadingMore, nextOffset, showToast, tag]);

  const clearFilters = () => {
    setQuery("");
    setDebouncedQuery("");
    setCountry("");
    setTag("");
  };

  const filtersActive = Boolean(query.trim() || country || tag);
  const heading = debouncedQuery
    ? `Stations matching “${debouncedQuery}”`
    : tag
      ? `${genreName} stations`
      : country
        ? `Live from ${countryName}`
        : "Top stations around the world";

  return (
    <div className="h-full overflow-y-auto px-8 pb-10 pt-7">
      <section className="relative overflow-hidden rounded-[30px] border border-white/80 bg-[linear-gradient(120deg,#fff8fa_0%,#fff1f4_47%,#f2f6ff_100%)] px-7 py-7 shadow-[0_22px_60px_-38px_rgba(71,35,65,0.4)]">
        <div className="pointer-events-none absolute -left-20 -top-28 size-72 rounded-full bg-[var(--accent)]/8 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-28 right-10 size-72 rounded-full bg-blue-500/8 blur-3xl" />
        <div className="relative z-10 flex items-center justify-between gap-8">
          <div className="min-w-0 max-w-[620px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200/80 bg-white/75 px-3 py-1 text-[10px] font-extrabold uppercase tracking-[0.16em] text-rose-600">
                <span className="size-1.5 animate-pulse rounded-full bg-rose-500" />
                Live world radio
              </span>
              <span className="text-[10.5px] font-semibold uppercase tracking-[0.13em] text-surface-35">
                {countries.length > 0 ? `${countries.length} countries` : "Every country"} · 40,000+ stations
              </span>
            </div>
            <h1 className="mt-3 text-[34px] font-extrabold leading-none tracking-[-0.045em] text-surface-90">
              Dholak <span className="text-[var(--accent)]">Radio</span>
            </h1>
            <p className="mt-2 max-w-[520px] text-[13.5px] leading-relaxed text-surface-50">
              Tune into live FM, AM and digital stations from every corner of
              the world — news, Bollywood, jazz, talk, rock and everything
              between.
            </p>

            <div className="mt-5 flex items-center gap-2">
              <div className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-full border border-black/5 bg-white/90 px-4 shadow-sm transition-all focus-within:ring-[3px] focus-within:ring-[rgb(46_91_255_/_0.14)]">
                <svg
                  viewBox="0 0 24 24"
                  className="size-4 shrink-0 text-surface-35"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z" />
                </svg>
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search stations — BBC, Radio Mirchi, jazz…"
                  aria-label="Search world radio stations"
                  spellCheck={false}
                  className="h-full min-w-0 flex-1 bg-transparent text-[13px] font-medium text-surface-90 outline-none placeholder:text-surface-35"
                />
                {query && (
                  <button
                    onClick={() => setQuery("")}
                    className="grid size-6 shrink-0 place-items-center rounded-full text-surface-35 transition-colors hover:bg-[var(--surface-hover)] hover:text-surface-90"
                    aria-label="Clear station search"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="size-3.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                    >
                      <path d="M6 6l12 12M18 6L6 18" />
                    </svg>
                  </button>
                )}
              </div>
              <button
                onClick={() => {
                  if (stations.length === 0) return;
                  const pick = stations[Math.floor(Math.random() * stations.length)];
                  handleStation(pick);
                }}
                disabled={stations.length === 0}
                className="grid size-11 shrink-0 place-items-center rounded-full bg-surface-90 text-white shadow-sm transition-transform hover:scale-105 disabled:opacity-40"
                title="Surprise me with a live station"
                aria-label="Play a random live station"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="size-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
                </svg>
              </button>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <label className="relative">
                <span className="sr-only">Choose a country</span>
                <select
                  value={country}
                  onChange={(event) => setCountry(event.target.value)}
                  className="h-8 max-w-60 appearance-none rounded-full border border-black/[0.07] bg-white/80 py-1 pl-3 pr-8 text-[11.5px] font-semibold text-surface-70 outline-none transition-colors hover:bg-white"
                >
                  <option value="">All countries</option>
                  {countries.map((item) => (
                    <option key={item.code} value={item.code}>
                      {displayCountry(item.code, item.name)} ({item.stationCount})
                    </option>
                  ))}
                </select>
                <svg
                  viewBox="0 0 24 24"
                  className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-surface-35"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                >
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </label>
              <span className="text-[10.5px] font-medium text-surface-35">
                {country
                  ? `${countryName} · ${stations.length}${hasMore ? "+" : ""} live`
                  : "Worldwide live directory"}
              </span>
            </div>
          </div>
          <GlobeArt />
        </div>
      </section>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-full border border-black/[0.055] bg-white/60 p-1">
          {GENRES.map((genre) => (
            <button
              key={genre.tag || "all"}
              onClick={() => setTag(genre.tag)}
              className={clsx(
                "shrink-0 rounded-full px-3 py-1.5 text-[11.5px] font-semibold transition-colors",
                tag === genre.tag
                  ? "bg-[var(--accent)] text-white shadow-sm"
                  : "text-surface-50 hover:bg-white hover:text-surface-90",
              )}
            >
              {genre.label}
            </button>
          ))}
        </div>
        {filtersActive && (
          <button
            onClick={clearFilters}
            className="flex shrink-0 items-center gap-1.5 rounded-full border border-black/[0.07] bg-white/75 px-3 py-1.5 text-[11.5px] font-semibold text-surface-50 transition-colors hover:text-surface-90"
          >
            <svg
              viewBox="0 0 24 24"
              className="size-3"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
            Clear filters
          </button>
        )}
      </div>

      <div className="mt-2.5 flex flex-wrap gap-1.5">
        <button
          onClick={() => setCountry("")}
          className={clsx(
            "rounded-full px-2.5 py-1 text-[10.5px] font-semibold transition-colors",
            !country
              ? "bg-[var(--accent-soft)] text-[var(--accent)]"
              : "text-surface-35 hover:bg-[var(--surface-hover)] hover:text-surface-90",
          )}
        >
          World
        </button>
        {QUICK_COUNTRIES.map((code) => {
          const item = countries.find((entry) => entry.code === code);
          if (!item) return null;
          return (
            <button
              key={code}
              onClick={() => setCountry(code)}
              className={clsx(
                "rounded-full px-2.5 py-1 text-[10.5px] font-semibold transition-colors",
                country === code
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-surface-35 hover:bg-[var(--surface-hover)] hover:text-surface-90",
              )}
            >
              {displayCountry(item.code, item.name)}
            </button>
          );
        })}
      </div>

      <section className="mt-6">
        <div className="flex items-end justify-between gap-4">
          <div>
            <div className="flex items-baseline gap-2.5">
              <h2 className="text-[16px] font-bold tracking-tight text-surface-90">
                {heading}
              </h2>
              <span className="rounded-full bg-rose-500/10 px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-[0.12em] text-rose-600">
                On air
              </span>
            </div>
            <p className="mt-0.5 text-[11.5px] text-surface-35">
              {debouncedQuery
                ? `${stations.length}${hasMore ? "+" : ""} live station${stations.length === 1 ? "" : "s"} found`
                : `${genreName} · ${country ? countryName : "worldwide"} · ranked by listeners`}
            </p>
          </div>
          <span className="hidden shrink-0 text-[10.5px] font-medium text-surface-35 sm:block">
            Powered by the Radio Browser community
          </span>
        </div>

        {status === "loading" ? (
          <div className="mt-3 grid grid-cols-1 gap-2 lg:grid-cols-2 2xl:grid-cols-3">
            {Array.from({ length: 9 }).map((_, index) => (
              <div key={index} className="skeleton h-[80px] rounded-2xl" />
            ))}
          </div>
        ) : status === "error" ? (
          <div className="mt-3 flex min-h-64 flex-col items-center justify-center rounded-3xl border border-black/5 bg-white/55 px-6 text-center">
            <span className="grid size-12 place-items-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
              <svg
                viewBox="0 0 24 24"
                className="size-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              >
                <path d="M4.9 19.1a10 10 0 010-14.2M19.1 4.9a10 10 0 010 14.2M8.5 15.5a5 5 0 010-7M15.5 8.5a5 5 0 010 7" />
              </svg>
            </span>
            <p className="mt-3 text-[13.5px] font-semibold text-surface-90">
              The world radio directory is unreachable
            </p>
            <p className="mt-1 max-w-sm text-[11.5px] leading-relaxed text-surface-50">
              Check your connection, then retry. Music search and charts are
              still available.
            </p>
            <button
              onClick={() => setReloadKey((key) => key + 1)}
              className="mt-4 rounded-full bg-surface-90 px-4 py-1.5 text-[11.5px] font-semibold text-white transition-transform hover:scale-[1.03]"
            >
              Retry radio
            </button>
          </div>
        ) : stations.length === 0 ? (
          <div className="mt-3 flex min-h-56 flex-col items-center justify-center rounded-3xl border border-black/5 bg-white/55 px-6 text-center">
            <p className="text-[13.5px] font-semibold text-surface-90">
              No live stations found
            </p>
            <p className="mt-1 text-[11.5px] text-surface-50">
              Try another country, genre or station name.
            </p>
            <button
              onClick={clearFilters}
              className="mt-4 rounded-full bg-surface-90 px-4 py-1.5 text-[11.5px] font-semibold text-white"
            >
              Show world radio
            </button>
          </div>
        ) : (
          <div className="mt-3 grid grid-cols-1 gap-2 lg:grid-cols-2 2xl:grid-cols-3">
            {stations.map((station) => {
              const track = toTrack(station);
              const selected = current?.id === track.id;
              return (
                <StationCard
                  key={station.id}
                  station={station}
                  selected={selected}
                  playing={selected && isPlaying}
                  favorite={favoriteIds.has(track.id)}
                  onPlay={() => handleStation(station)}
                  onFavorite={() => handleFavorite(station)}
                />
              );
            })}
          </div>
        )}

        {status === "done" && stations.length > 0 && hasMore && (
          <div className="mt-5 flex justify-center">
            <button
              onClick={() => void loadMore()}
              disabled={loadingMore}
              className="flex items-center gap-2 rounded-full border border-black/[0.07] bg-white/80 px-4 py-2 text-[11.5px] font-semibold text-surface-70 shadow-sm transition-colors hover:bg-white hover:text-surface-90 disabled:opacity-50"
            >
              {loadingMore ? (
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
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
              )}
              {loadingMore ? "Finding more stations…" : "Explore more live stations"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
