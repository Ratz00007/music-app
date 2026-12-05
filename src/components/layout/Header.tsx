import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { clsx } from "clsx";
import { usePlayer, type Track } from "../../stores/player";
import { useHistory } from "../../stores/history";
import { useLibrary } from "../../stores/library";
import { useSettings } from "../../stores/settings";
import { useSearch } from "../../stores/search";
import { DEFAULT_ACTIVE_SOURCES } from "../../services/sources";
import {
  browseCategories,
  discoverMusic,
  searchSource,
  youtubeSuggest,
  type BrowseCategoryDto,
  type ApiKeysDto,
} from "../../lib/api";
import { SourceBadge } from "../TrackCard";

const TOP_LIMIT = 6;
const LIVE_LIMIT = 6;
const SUGGEST_LIMIT = 5;

/** Top songs fetched once, reused for the session. */
let trendingCache: Track[] | null = null;
let trendingPromise: Promise<Track[]> | null = null;

/** Real category index fetched once, reused for the session. */
let categoriesCache: BrowseCategoryDto[] | null = null;
let categoriesPromise: Promise<BrowseCategoryDto[]> | null = null;

function loadCategories() {
  if (categoriesCache) return Promise.resolve(categoriesCache);
  if (!categoriesPromise) {
    categoriesPromise = browseCategories()
      .then((cats) => {
        categoriesCache = cats;
        return cats;
      })
      .finally(() => {
        categoriesPromise = null;
      });
  }
  return categoriesPromise;
}

function loadTrending(keys: ApiKeysDto) {
  if (trendingCache) return Promise.resolve(trendingCache);
  if (!trendingPromise) {
    trendingPromise = discoverMusic(DEFAULT_ACTIVE_SOURCES, keys, "trending")
      .then((list) => {
        const t = list
          .slice(0, TOP_LIMIT)
          .map((d) => ({ ...d, source: d.source as Track["source"] }));
        trendingCache = t;
        return t;
      })
      .finally(() => {
        trendingPromise = null;
      });
  }
  return trendingPromise;
}

type DropdownItem =
  | { kind: "track"; track: Track }
  | { kind: "suggest"; text: string };

export function Header({
  onOpenSearch,
  onOpenCategory,
}: {
  onOpenSearch: (query: string) => void;
  onOpenCategory: (c: BrowseCategoryDto) => void;
}) {
  const { query, setQuery, clearQuery, focusTick, addRecent } = useSearch();
  const { jamendoClientId, youtubeApiKey, pipedInstance, region } =
    useSettings();
  const entries = useHistory((s) => s.entries);
  const favorites = useLibrary((s) => s.favorites);
  const { playTrack } = usePlayer();

  const [open, setOpen] = useState(false);
  const [debounced, setDebounced] = useState("");
  const [topSongs, setTopSongs] = useState<Track[]>([]);
  const [cats, setCats] = useState<BrowseCategoryDto[]>([]);
  const [live, setLive] = useState<Track[]>([]);
  const [liveLoading, setLiveLoading] = useState(false);
  const [apiSuggestions, setApiSuggestions] = useState<string[]>([]);
  const [hl, setHl] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const inPanel = useRef(false);

  const keys = useMemo(
    () => ({
      jamendoClientId: jamendoClientId.trim() || undefined,
      youtubeApiKey: youtubeApiKey.trim() || undefined,
      pipedInstance: pipedInstance.trim() || undefined,
    }),
    [jamendoClientId, youtubeApiKey, pipedInstance],
  );

  // Ctrl+F anywhere focuses the header search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Command palette / external focus requests.
  useEffect(() => {
    if (focusTick === 0) return;
    inputRef.current?.focus();
    setOpen(true);
  }, [focusTick]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(query.trim()), 250);
    return () => window.clearTimeout(t);
  }, [query]);

  // Top songs + categories for the empty-query state (lazy, once).
  useEffect(() => {
    if (!open || debounced) return;
    let cancelled = false;
    loadTrending(keys)
      .then((t) => {
        if (!cancelled) setTopSongs(t);
      })
      .catch(() => {});
    loadCategories()
      .then((c) => {
        if (!cancelled) setCats(c);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, debounced, keys]);

  // YouTube typeahead: 150ms debounce, never a full multi-source search.
  useEffect(() => {
    if (!open || debounced.length < 2) {
      setApiSuggestions([]);
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      youtubeSuggest(debounced, region)
        .then((items) => {
          if (!cancelled) setApiSuggestions(items);
        })
        .catch(() => {
          if (!cancelled) setApiSuggestions([]);
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [open, debounced, region]);

  // Quick YouTube matches while typing (max 5, songs + videos).
  useEffect(() => {
    if (!open || !debounced) {
      setLive([]);
      setLiveLoading(false);
      return;
    }
    let cancelled = false;
    setLiveLoading(true);
    const t = window.setTimeout(() => {
      searchSource(debounced, "youtube", keys, 30, region)
        .then((res) => {
          if (cancelled) return;
          const tracks = res.tracks.map((d) => ({
            ...d,
            source: d.source as Track["source"],
            kind: d.kind ?? "song",
          }));
          const songs = tracks.filter((d) => d.kind !== "video");
          const videos = tracks.filter((d) => d.kind === "video");
          setLive([...songs, ...videos].slice(0, LIVE_LIMIT));
        })
        .catch(() => {
          if (!cancelled) setLive([]);
        })
        .finally(() => {
          if (!cancelled) setLiveLoading(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [open, debounced, keys, region]);

  const suggestions = useMemo(() => {
    if (!debounced) return [];
    const q = debounced.toLowerCase();
    const seen = new Set<string>();
    const out: string[] = [];
    for (const s of apiSuggestions) {
      if (!seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
      if (out.length >= SUGGEST_LIMIT) break;
    }
    // If the typeahead is unavailable, fall back to local history/favorites.
    if (out.length < SUGGEST_LIMIT) {
      for (const e of entries) {
        const t = e.track.title;
        if (t.toLowerCase().includes(q) && !seen.has(t)) {
          seen.add(t);
          out.push(t);
        }
        if (out.length >= SUGGEST_LIMIT) break;
      }
    }
    if (out.length < SUGGEST_LIMIT) {
      for (const f of favorites) {
        if (f.title.toLowerCase().includes(q) && !seen.has(f.title)) {
          seen.add(f.title);
          out.push(f.title);
        }
        if (out.length >= SUGGEST_LIMIT) break;
      }
    }
    return out;
  }, [debounced, apiSuggestions, entries, favorites]);

  const items = useMemo<DropdownItem[]>(() => {
    if (!debounced)
      return topSongs.map((t) => ({ kind: "track" as const, track: t }));
    const out: DropdownItem[] = [];
    for (const s of suggestions) out.push({ kind: "suggest", text: s });
    for (const t of live) out.push({ kind: "track", track: t });
    return out;
  }, [debounced, topSongs, suggestions, live]);

  const close = useCallback(() => {
    setOpen(false);
    setHl(-1);
  }, []);

  const submit = useCallback(() => {
    const q = query.trim();
    if (!q) return;
    addRecent(q);
    onOpenSearch(q);
    close();
  }, [query, onOpenSearch, close, addRecent]);

  const activate = useCallback(
    (item: DropdownItem) => {
      if (item.kind === "suggest") {
        setQuery(item.text);
        addRecent(item.text);
        onOpenSearch(item.text);
        close();
        return;
      }
      const t = item.track;
      const queue = debounced ? live : topSongs;
      playTrack(t, [t, ...queue.filter((x) => x.id !== t.id)]);
      close();
    },
    [debounced, live, topSongs, playTrack, setQuery, onOpenSearch, close, addRecent],
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      inputRef.current?.blur();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setHl((h) => (items.length === 0 ? -1 : (h + 1) % items.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHl((h) =>
        items.length === 0 ? -1 : (h - 1 + items.length) % items.length,
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (hl >= 0 && items[hl]) activate(items[hl]);
      else submit();
    }
  };

  return (
    <header className="relative z-20 flex h-[72px] shrink-0 items-center justify-center px-8">
      <div className="relative w-full max-w-[520px]">
        <div className="flex items-center gap-3 rounded-full border border-black/5 bg-[var(--surface-hover)] px-4 transition-all focus-within:border-transparent focus-within:bg-white focus-within:ring-[3px] focus-within:ring-[rgb(46_91_255_/_0.18)]">
          <svg
            viewBox="0 0 24 24"
            className="size-4 shrink-0 text-surface-50"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <path d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z" />
          </svg>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
              setHl(-1);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => {
              window.setTimeout(() => {
                if (!inPanel.current) close();
              }, 120);
            }}
            onKeyDown={onKeyDown}
            placeholder="Search songs, artists, moods… (Ctrl+F)"
            className="h-11 w-full bg-transparent text-[13.5px] text-surface-90 outline-none placeholder:text-surface-35"
            aria-label="Search music"
          />
          {query && (
            <button
              onClick={() => {
                clearQuery();
                inputRef.current?.focus();
              }}
              className="grid size-6 shrink-0 place-items-center rounded-full text-surface-50 hover:text-surface-90"
              aria-label="Clear search"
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

        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.12 }}
            onMouseDown={() => {
              inPanel.current = true;
            }}
            onMouseUp={() => {
              window.setTimeout(() => {
                inPanel.current = false;
              }, 0);
            }}
            className="glass absolute left-0 right-0 top-[52px] z-50 overflow-hidden rounded-2xl p-2 shadow-2xl"
          >
            {!debounced ? (
              <>
                <div className="px-3 pb-1.5 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-surface-35">
                  Trending songs
                </div>
                <div className="max-h-72 overflow-y-auto">
                  {topSongs.length === 0 ? (
                    <p className="px-3 py-2 text-[12.5px] text-surface-35">
                      Loading top songs…
                    </p>
                  ) : (
                    items.map((item, i) => (
                      <DropdownRow
                        key={item.kind === "track" ? item.track.id : item.text}
                        item={item}
                        highlighted={i === hl}
                        onHover={() => setHl(i)}
                        onActivate={() => activate(item)}
                      />
                    ))
                  )}
                </div>
                <div className="mt-1.5 border-t border-white/5 px-2 pt-2">
                  <div className="px-1 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-surface-35">
                    Browse genres & moods
                  </div>
                  <div className="flex flex-wrap gap-1.5 pb-1">
                    {cats.length === 0 ? (
                      <span className="px-2 py-1 text-[11.5px] text-surface-35">
                        Loading categories…
                      </span>
                    ) : (
                      cats.slice(0, 10).map((c) => (
                        <button
                          key={c.id}
                          onClick={() => {
                            onOpenCategory(c);
                            close();
                          }}
                          className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-[12px] font-medium text-surface-50 transition-colors hover:border-[var(--accent-soft)] hover:text-surface-90"
                        >
                          {c.name}
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </>
            ) : (
              <>
                {items.length === 0 && !liveLoading && (
                  <p className="px-3 py-2 text-[12.5px] text-surface-35">
                    No matches yet — keep typing.
                  </p>
                )}
                <div className="max-h-80 overflow-y-auto">
                  {items.map((item, i) => {
                    const isSuggestSectionStart =
                      item.kind === "suggest" &&
                      (i === 0 || items[i - 1]?.kind !== "suggest");
                    const isTrackSectionStart =
                      item.kind === "track" &&
                      (i === 0 || items[i - 1]?.kind !== "track");
                    return (
                      <div
                        key={item.kind === "track" ? item.track.id : item.text}
                      >
                        {isSuggestSectionStart && (
                          <div className="px-3 pb-1.5 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-surface-35">
                            Suggestions
                          </div>
                        )}
                        {isTrackSectionStart && (
                          <div className="px-3 pb-1.5 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-surface-35">
                            Top YouTube matches
                          </div>
                        )}
                        <DropdownRow
                          item={item}
                          highlighted={i === hl}
                          onHover={() => setHl(i)}
                          onActivate={() => activate(item)}
                        />
                      </div>
                    );
                  })}
                </div>
                {liveLoading && (
                  <p className="px-3 py-2 text-[12.5px] text-surface-35">
                    Searching YouTube…
                  </p>
                )}
              </>
            )}

            <div className="mt-1.5 flex items-center justify-between border-t border-white/5 px-3 pt-2">
              <span className="text-[11px] text-surface-35">
                ↑↓ navigate · Enter play · Esc close
              </span>
              <button
                onClick={submit}
                className="rounded-lg px-2 py-1 text-[11.5px] font-semibold text-[var(--accent)] transition-colors hover:bg-[var(--accent-faint)]"
                disabled={!query.trim()}
              >
                See all results ↵
              </button>
            </div>
          </motion.div>
        )}
      </div>
    </header>
  );
}

function DropdownRow({
  item,
  highlighted,
  onHover,
  onActivate,
}: {
  item: DropdownItem;
  highlighted: boolean;
  onHover: () => void;
  onActivate: () => void;
}) {
  return (
    <button
      onMouseEnter={onHover}
      onClick={onActivate}
      className={clsx(
        "flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors",
        highlighted
          ? "bg-[var(--surface-hover)]"
          : "hover:bg-[var(--surface-hover)]",
      )}
    >
      {item.kind === "track" ? (
        <>
          <div className="relative grid size-9 shrink-0 place-items-center overflow-hidden rounded-lg bg-[var(--accent-faint)]">
            {item.track.coverUrl ? (
              <img
                src={item.track.coverUrl}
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
          </div>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-surface-90">
              {item.track.title}
            </span>
            <span className="block truncate text-[11.5px] text-surface-50">
              {item.track.artist}
            </span>
          </span>
          <SourceBadge source={item.track.source} kind={item.track.kind} />
        </>
      ) : (
        <>
          <svg
            viewBox="0 0 24 24"
            className="size-4 shrink-0 text-surface-50"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
          >
            <path d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z" />
          </svg>
          <span className="truncate text-[13px] text-surface-90">
            {item.text}
          </span>
        </>
      )}
    </button>
  );
}
