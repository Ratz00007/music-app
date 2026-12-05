import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Track } from "./player";

const MAX_ENTRIES = 80;
const MAX_TRACK_INDEX = 500;
const MAX_COUNT_MAP_KEYS = 500;

interface HistoryEntry {
  track: Track;
  playedAt: number;
}

interface HistoryState {
  entries: HistoryEntry[];
  trackIndex: Record<string, Track>;
  plays: Record<string, number>;
  skips: Record<string, number>;
  artistScores: Record<string, number>;

  recordPlay: (t: Track) => void;
  recordSkip: (t: Track) => void;
  recentTracks: (n?: number) => Track[];
  topTracks: (n?: number) => Track[];
  smartSeeds: (favorites: Track[], count?: number) => Track[];
}

/** Strip ephemeral signed URLs before persisting track snapshots to localStorage. */
function sanitizeTrackForStorage(t: Track): Track {
  if (t.source === "youtube" || t.source === "apple") {
    return { ...t, streamUrl: undefined };
  }
  return t;
}

function artistKeyOf(t: Track): string {
  return t.artist.trim().toLowerCase();
}

/** Keep a count-keyed map bounded: evict the lowest-count keys beyond `max`. */
function capCountMap(
  map: Record<string, number>,
  max: number,
  byAbsValue = false,
): Record<string, number> {
  const keys = Object.keys(map);
  if (keys.length <= max) return map;
  const ranked = [...keys].sort((a, b) =>
    byAbsValue ? Math.abs(map[b]) - Math.abs(map[a]) : map[b] - map[a],
  );
  const keep = new Set(ranked.slice(0, max));
  const out: Record<string, number> = {};
  for (const k of keys) if (keep.has(k)) out[k] = map[k];
  return out;
}

/**
 * Keep the track snapshot index bounded: evict the least-played keys
 * (ties fall back to insertion order, i.e. oldest first).
 */
function capTrackIndex(
  index: Record<string, Track>,
  plays: Record<string, number>,
  max: number,
): Record<string, Track> {
  const keys = Object.keys(index);
  if (keys.length <= max) return index;
  const ranked = [...keys].sort((a, b) => (plays[a] ?? 0) - (plays[b] ?? 0));
  const keep = new Set(ranked.slice(ranked.length - max));
  const out: Record<string, Track> = {};
  for (const k of keys) if (keep.has(k)) out[k] = index[k];
  return out;
}

export const useHistory = create<HistoryState>()(
  persist(
    (set, get) => ({
      entries: [],
      trackIndex: {},
      plays: {},
      skips: {},
      artistScores: {},

      recordPlay: (rawTrack) =>
        set((s) => {
          const t = sanitizeTrackForStorage(rawTrack);
          const id = t.id;
          const now = Date.now();
          // Guard against double-counting when both playTrack and audioEl 'play' fire
          const latest = s.entries[0];
          if (latest && latest.track.id === id && now - latest.playedAt < 8000) {
            return s;
          }
          const rest = s.entries.filter((e) => e.track.id !== id);
          const entries = [{ track: t, playedAt: now }, ...rest].slice(0, MAX_ENTRIES);
          const plays = capCountMap(
            { ...s.plays, [id]: (s.plays[id] ?? 0) + 1 },
            MAX_COUNT_MAP_KEYS,
          );
          const skips = capCountMap(s.skips, MAX_COUNT_MAP_KEYS);
          const artistKey = artistKeyOf(t);
          const artistScores = capCountMap(
            artistKey
              ? { ...s.artistScores, [artistKey]: (s.artistScores[artistKey] ?? 0) + 2 }
              : s.artistScores,
            MAX_COUNT_MAP_KEYS,
            true,
          );
          // Snapshot the track so it stays resolvable after it falls out of
          // the capped entries window; keep the index bounded too.
          const trackIndex = capTrackIndex(
            { ...s.trackIndex, [id]: t },
            plays,
            MAX_TRACK_INDEX,
          );
          return { entries, plays, skips, artistScores, trackIndex };
        }),

      recordSkip: (t) =>
        set((s) => {
          const id = t.id;
          const skips = capCountMap(
            { ...s.skips, [id]: (s.skips[id] ?? 0) + 1 },
            MAX_COUNT_MAP_KEYS,
          );
          const artistKey = artistKeyOf(t);
          const prevArtist = s.artistScores[artistKey] ?? 0;
          const artistScores = capCountMap(
            artistKey
              ? { ...s.artistScores, [artistKey]: Math.max(-5, prevArtist - 1) }
              : s.artistScores,
            MAX_COUNT_MAP_KEYS,
            true,
          );
          return { skips, artistScores };
        }),

      recentTracks: (n) => get().entries.slice(0, n ?? 12).map((e) => e.track),

      topTracks: (n) => {
        const { plays, skips, trackIndex } = get();
        return Object.entries(plays)
          .map(([id, count]) => {
            const skipPenalty = (skips[id] ?? 0) * 0.75;
            return [id, count - skipPenalty] as const;
          })
          .filter(([, net]) => net > 0)
          .sort((a, b) => b[1] - a[1])
          .slice(0, n ?? 12)
          .map(([id]) => trackIndex[id])
          .filter((t): t is Track => !!t);
      },

      smartSeeds: (favorites, count = 3) => {
        const { plays, artistScores, trackIndex } = get();
        // Candidate pool: explicit favorites first, then every indexed track.
        const candidates = new Map<string, Track>();
        for (const t of favorites) candidates.set(t.id, t);
        for (const [id, t] of Object.entries(trackIndex)) {
          if (!candidates.has(id)) candidates.set(id, t);
        }
        // Rank by play count + artist affinity (skips already depress it).
        const ranked = [...candidates.values()]
          .map((t) => ({
            t,
            score: (plays[t.id] ?? 0) + (artistScores[artistKeyOf(t)] ?? 0),
          }))
          .sort((a, b) => b.score - a.score);
        // Dedupe by id (the Map already does) and enforce artist diversity.
        const out: Track[] = [];
        const perArtist = new Map<string, number>();
        for (const { t } of ranked) {
          const key = artistKeyOf(t);
          const seen = perArtist.get(key) ?? 0;
          if (seen >= 2) continue;
          perArtist.set(key, seen + 1);
          out.push(t);
          if (out.length >= count) break;
        }
        return out;
      },
    }),
    { name: "musicapp-history", version: 1, migrate: (s) => s as HistoryState },
  ),
);
