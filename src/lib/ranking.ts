/**
 * Search ranking engine: canonical recordings first, legitimate versions
 * grouped after, junk rejected, your own listening history as a tiebreak.
 *
 * Deliberately DOM-free (type-only Track import) so node:test can run the
 * golden query set without Tauri, Audio, or React.
 */
import type { Track } from "../stores/player";

export const MAX_RANKED_SONGS = 24;

const DEVANAGARI_BASE: Record<string, string> = {
  क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "n",
  च: "c", छ: "ch", ज: "j", झ: "jh", ञ: "n",
  ट: "t", ठ: "th", ड: "d", ढ: "dh", ण: "n",
  त: "t", थ: "th", द: "d", ध: "dh", न: "n",
  प: "p", फ: "ph", ब: "b", भ: "bh", म: "m",
  य: "y", र: "r", ल: "l", व: "v",
  श: "sh", ष: "sh", स: "s", ह: "h",
  अ: "a", आ: "a", इ: "i", ई: "i", उ: "u", ऊ: "u",
  ऋ: "ri", ए: "e", ऐ: "ai", ओ: "o", औ: "au",
  अं: "n", अः: "h",
};
const DEVANAGARI_SIGN: Record<string, string> = {
  "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u",
  "ृ": "ri", "े": "e", "ै": "ai", "ो": "o", "ौ": "au",
  "ं": "n", "ः": "h", "ँ": "n",
};
const GURMUKHI_BASE: Record<string, string> = {
  ਕ: "k", ਖ: "kh", ਗ: "g", ਘ: "gh", ਙ: "n",
  ਚ: "c", ਛ: "ch", ਜ: "j", ਝ: "jh", ਞ: "n",
  ਟ: "t", ਠ: "th", ਡ: "d", ਢ: "dh", ਣ: "n",
  ਤ: "t", ਥ: "th", ਦ: "d", ਧ: "dh", ਨ: "n",
  ਪ: "p", ਫ: "ph", ਬ: "b", ਭ: "bh", ਮ: "m",
  ਯ: "y", ਰ: "r", ਲ: "l", ਵ: "v", ੜ: "r",
  ਸ: "s", ਹ: "h",
  ਅ: "a", ਆ: "a", ਇ: "i", ਈ: "i", ਉ: "u", ਊ: "u",
  ਏ: "e", ਐ: "ai", ਓ: "o", ਔ: "au",
  "ਸ਼": "sh", "ਖ਼": "kh", "ਗ਼": "g", "ਜ਼": "z", "ਫ਼": "f", "ਲ਼": "l",
};
const GURMUKHI_SIGN: Record<string, string> = {
  "ਾ": "a", "ਿ": "i", "ੀ": "i", "ੁ": "u", "ੂ": "u",
  "ੇ": "e", "ੈ": "ai", "ੋ": "o", "ੌ": "au",
  "ਂ": "n", "ਃ": "h",
};

/**
 * Fold Devanagari/Gurmukhi into roman letters so native-script queries
 * (तुम ही हो, ਦਿਲਜੀਤ) match roman catalog titles. Bare-consonant
 * mapping: consonants carry no inherent vowel, vowel signs supply it —
 * this mirrors how Hindi/Punjabi schwa-deletion already appears in
 * romanized titles (तुम → "tum", not "tuma"). Virama/bindi dropped.
 */
const NUKTA_DIGRAPHS: Array<[RegExp, string]> = [
  [/[सਸ]\u0A3C/g, "sh"],
  [/[कक]\u093C/g, "q"],
  [/[खख][\u093C\u0A3C]/g, "kh"],
  [/[गग][\u093C\u0A3C]/g, "g"],
  [/[जज][\u093C\u0A3C]/g, "z"],
  [/[झझ]\u093C/g, "jh"],
  [/[फफ][\u093C\u0A3C]/g, "f"],
  [/[लल]\u0A3C/g, "l"],
  [/[डड]\u093C/g, "r"],
  [/[ढढ]\u093C/g, "rh"],
];

export function transliterateIndic(s: string): string {
  if (!/[\u0900-\u097F\u0A00-\u0A7F]/.test(s)) return s;
  for (const [re, rep] of NUKTA_DIGRAPHS) s = s.replace(re, rep);
  let out = "";
  for (const ch of s) {
    if (ch === "\u093C" || ch === "\u0A3C") continue;
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x0900 && code <= 0x097f) {
      if (ch === "्" || ch === "़") continue;
      if (code >= 0x0966 && code <= 0x096f) {
        out += String(code - 0x0966);
        continue;
      }
      out += DEVANAGARI_BASE[ch] ?? DEVANAGARI_SIGN[ch] ?? " ";
    } else if (code >= 0x0a00 && code <= 0x0a7f) {
      if (ch === "੍" || ch === "ਂ") continue;
      if (code >= 0x0a66 && code <= 0x0a6f) {
        out += String(code - 0x0a66);
        continue;
      }
      out += GURMUKHI_BASE[ch] ?? GURMUKHI_SIGN[ch] ?? " ";
    } else {
      out += ch;
    }
  }
  return out;
}

export function nameKey(s: string) {
  return transliterateIndic(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Seed matching is deliberately loose: a supplemental search for
 * "Kun Faya Kun" returns "Kun Faya Kun (Lyrical Video)" and regional
 * spellings ("Tajdar E Haram"). Exact keys would miss the very hits
 * the seeds exist to surface.
 */
export function matchesSeedTitle(title: string, seeds: Set<string>): boolean {
  const key = nameKey(title);
  if (key.length === 0) return false;
  for (const seed of seeds) {
    if (seed.length === 0) continue;
    if (key.includes(seed) || seed.includes(key)) return true;
  }
  return false;
}

export function songKey(t: Track) {
  return `${nameKey(t.artist)}|${nameKey(t.title)}`;
}

export function baseTitleKey(t: Track) {
  const head = t.title.split(/[[({]/)[0].split(" - ")[0];
  return nameKey(head)
    .replace(/\b(?:radio edit|remaster|remastered|version|lyric|lyrics|official|audio|video|hd|4k)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const SEARCH_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "audio",
  "feat",
  "ft",
  "hd",
  "in",
  "lyric",
  "lyrics",
  "music",
  "of",
  "official",
  "on",
  "song",
  "the",
  "to",
  "video",
  "with",
]);

const JUNK_VERSION_WORDS = [
  "karaoke",
  "cover",
  "covers",
  "cover version",
  "rendition",
  "renditions",
  "tribute",
  "made famous",
  "made famous by",
  "in the style of",
  "8d",
  "8 bit",
  "emulation",
  "arcade",
  "slowed",
  "sped up",
  "nightcore",
  "reaction",
  "mashup",
  "medley",
  "ringtone",
  "music box",
  "lullaby",
  "chipmunk",
  "reverb",
  "bass boosted",
  "kidz bop",
  "parody",
  "backing version",
  "made popular",
  "as made famous",
  "originally perfomed",
  "originally performed",
  "perfomed by",
  "performed by",
  "string quartet",
  "performs",
];

// Legitimate alternates: shown after the main recording instead of removed.
export const VARIANT_VERSION_WORDS = [
  "remix",
  "mix",
  "radio edit",
  "extended",
  "acoustic",
  "unplugged",
  "piano",
  "orchestra",
  "orchestral",
  "symphony",
  "choir",
  "lofi",
  "lo fi",
  "session",
  "instrumental",
  "live",
  "edit",
  "remaster",
  "remastered",
  "reprise",
  "demo",
  "dub",
  "bootleg",
  "version",
];

export function searchTokens(query: string) {
  const all = nameKey(query).split(" ").filter((token) => token.length > 1);
  const meaningful = all.filter((token) => !SEARCH_STOP_WORDS.has(token));
  return meaningful.length > 0 ? meaningful : all;
}

export function hasJunkVersion(track: Track, tokens: string[]) {
  const noiseText = ` ${nameKey(
    `${track.title} ${track.artist} ${track.album ?? ""}`,
  )} `;
  const queryText = nameKey(tokens.join(" "));
  return JUNK_VERSION_WORDS.some((noise) => {
    const key = nameKey(noise);
    return noiseText.includes(` ${key} `) && !queryText.includes(key);
  });
}

export function hasVariantWord(track: Track, tokens: string[]) {
  const titleText = ` ${nameKey(track.title)} `;
  const queryText = nameKey(tokens.join(" "));
  return VARIANT_VERSION_WORDS.some((word) => {
    const key = nameKey(word);
    return titleText.includes(` ${key} `) && !queryText.includes(key);
  });
}

export function scoreSearchTrack(
  track: Track,
  tokens: string[],
  personalBoost = 0,
  originalIndex = 0,
  query = "",
  seedTitles?: Set<string>,
) {
  if (tokens.length === 0) return 0;
  const title = nameKey(track.title);
  const titleBase = baseTitleKey(track);
  const artist = nameKey(track.artist);
  const primaryArtist = artist.split(/[,&/]|feat|ft\b/)[0].trim();
  const album = nameKey(track.album ?? "");
  const combined = `${artist} ${title} ${album}`;
  const qNorm = nameKey(query || tokens.join(" "));

  let score = 0;

  // 1. Native search position preservation (preserves YouTube Music's native rank)
  score += Math.max(0, 60 - originalIndex * 2.5);

  // 2. Provider / source boost (trust verified YouTube Music and Apple Music over noisy sources)
  if (track.source === "youtube" || track.source === "apple") {
    score += 35;
  } else if (track.source === "deezer") {
    score += 20;
  } else if (
    track.source === "audius" ||
    track.source === "jamendo" ||
    track.source === "archive"
  ) {
    score -= 30;
  }

  // 3. Exact and prefix title/artist matches
  if (titleBase === qNorm || title === qNorm) {
    score += 120;
  } else if (titleBase.startsWith(qNorm) || title.startsWith(qNorm)) {
    score += 60;
  } else if (titleBase.includes(qNorm) || title.includes(qNorm)) {
    score += 35;
  }

  if (artist === qNorm || primaryArtist === qNorm) {
    score += 90;
  } else if (artist.startsWith(qNorm) || primaryArtist.startsWith(qNorm)) {
    score += 45;
  }

  // Exact combo match ("Title Artist" or "Artist Title")
  if (
    `${artist} ${titleBase}` === qNorm ||
    `${titleBase} ${artist}` === qNorm ||
    `${primaryArtist} ${titleBase}` === qNorm ||
    `${titleBase} ${primaryArtist}` === qNorm
  ) {
    score += 110;
  }

  // 4. Token-level matching
  const titleWords = title.split(" ");
  const artistWords = artist.split(" ");
  const albumWords = album.split(" ");
  let matched = 0;

  for (const token of tokens) {
    if (titleWords.includes(token)) {
      score += 18;
      matched += 1;
    } else if (artistWords.includes(token)) {
      score += 14;
      matched += 1;
    } else if (albumWords.includes(token)) {
      score += 4;
      matched += 1;
    }
  }

  if (matched === tokens.length) score += 35;
  if (combined.includes(tokens.join(" "))) score += 25;

  // 5. Official release boost
  if (track.official) score += 20;

  // 6. Verified play counts / views
  const views = track.views ?? 0;
  if (views > 0) {
    score += Math.min(25, Math.log10(views + 1) * 2.5);
  }

  // 7. Seed title match (editorial vibe canonical hits)
  if (seedTitles != null && matchesSeedTitle(track.title, seedTitles)) {
    score += 250;
  }

  // 8. Legitimate variant adjustment (canonical release ranks above remix unless remix was queried)
  if (hasVariantWord(track, tokens)) {
    score -= 15;
  }

  // 9. True junk version penalty
  if (hasJunkVersion(track, tokens)) {
    score -= 200;
  }

  // 10. Personal listening history boost
  score += Math.max(-8, Math.min(15, personalBoost));

  return score;
}

export function coverage(track: Track, tokens: string[]) {
  if (tokens.length === 0) return 0;
  const haystack = nameKey(`${track.title} ${track.artist}`);
  const words = new Set(haystack.split(" "));
  return tokens.filter((token) => words.has(token)).length / tokens.length;
}

export function artistWordSet(name: string) {
  return new Set(nameKey(name).split(" ").filter(Boolean));
}

function findAnchorArtist(
  ranked: { track: Track; originalIndex: number }[],
  tokens: string[],
  titleBase: string,
) {
  const titleWords = new Set(titleBase.split(" ").filter(Boolean));
  const groups = new Map<
    string,
    { hits: string[]; count: number; index: number }
  >();
  ranked.forEach(({ track }, index) => {
    const words = artistWordSet(track.artist);
    let hits = tokens.filter(
      (token) => words.has(token) && !titleWords.has(token),
    );
    if (hits.length === 1 && baseTitleKey(track).includes(hits[0])) hits = [];
    if (hits.length === 0) return;
    const key = nameKey(track.artist);
    const entry = groups.get(key) ?? { hits, count: 0, index };
    entry.count += 1;
    groups.set(key, entry);
  });
  let best: { hits: string[]; count: number; index: number } | null = null;
  for (const entry of groups.values()) {
    if (entry.hits.length < 2 && entry.count < 2) continue;
    if (
      !best ||
      entry.hits.length > best.hits.length ||
      (entry.hits.length === best.hits.length && entry.count > best.count) ||
      (entry.hits.length === best.hits.length &&
        entry.count === best.count &&
        entry.index < best.index)
    ) {
      best = entry;
    }
  }
  return best?.hits ?? [];
}

export interface FieldFilters {
  artist?: string;
  album?: string;
  rest: string;
}

/** Split `artist:`, `album:` (and `song:`/`title:`) filters from free text. */
export function parseFieldFilters(query: string): FieldFilters {
  const out: FieldFilters = { rest: query };
  const patterns: Array<[RegExp, "artist" | "album"]> = [
    [/\bartist:\s*"([^"]+)"/i, "artist"],
    [/\balbum:\s*"([^"]+)"/i, "album"],
    [/\bartist:\s*(\S+)/i, "artist"],
    [/\balbum:\s*(\S+)/i, "album"],
  ];
  let rest = query;
  for (const [re, key] of patterns) {
    const m = rest.match(re);
    if (m && !out[key]) {
      out[key] = m[1].trim();
      rest = rest.replace(m[0], " ");
    }
  }
  // `song:`/`title:` add nothing beyond free text — drop the prefix only.
  rest = rest.replace(/\b(?:song|title):/gi, " ");
  out.rest = rest.replace(/\s+/g, " ").trim();
  return out;
}

export function matchesFieldFilters(track: Track, filters: FieldFilters) {
  if (filters.artist) {
    const words = artistWordSet(track.artist);
    const need = nameKey(filters.artist).split(" ").filter(Boolean);
    if (need.length > 0 && !need.every((w) => words.has(w))) return false;
  }
  if (filters.album) {
    const hay = nameKey(track.album ?? "");
    const hayWords = new Set(hay.split(" ").filter(Boolean));
    const need = nameKey(filters.album).split(" ").filter(Boolean);
    if (need.length > 0 && !need.every((w) => hayWords.has(w))) return false;
  }
  return true;
}

/** Clean title string for deduplication (strips audio/video/format decoration). */
function cleanTitleForDedup(title: string): string {
  return nameKey(title)
    .replace(
      /\b(?:official|audio|video|lyric|lyrics|hd|4k|remaster|remastered)\b/g,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
}

/** Unique deduplication key: (normTitle, normPrimaryArtist). */
function dedupKey(t: Track): string {
  const normTitle = cleanTitleForDedup(t.title);
  const primaryArtist = nameKey(t.artist).split(/[,&/]|feat|ft\b/)[0].trim();
  return `${normTitle}|${primaryArtist}`;
}

/** Score a track's metadata and stream completeness to pick the highest quality copy during deduplication. */
function getTrackQuality(t: Track): number {
  let q = 0;
  if (t.coverUrl && t.coverUrl.trim().length > 0) q += 20;
  if (t.durationMs > 0) q += 15;
  if (t.album && t.album.trim().length > 0) q += 10;
  if (t.official) q += 25;
  if (t.source === "youtube" || t.source === "apple") q += 30;
  else if (t.source === "deezer") q += 20;
  if (t.streamUrl && t.streamUrl.trim().length > 0) q += 15;
  if (t.views && t.views > 0) q += Math.min(25, Math.log10(t.views + 1) * 2.5);
  return q;
}

export function rankSongs(
  songs: Track[],
  query: string,
  personal?: Map<string, number>,
  seedTitles?: Set<string>,
  maxResults = MAX_RANKED_SONGS,
): Track[] {
  const filters = parseFieldFilters(query);
  const cleanQuery = filters.rest || query;
  const tokens = searchTokens(cleanQuery);
  if (tokens.length === 0) return songs;

  // 1. Filter out true junk spam and field filter mismatches
  const candidates = songs
    .filter((track) => !hasJunkVersion(track, tokens))
    .filter((track) => matchesFieldFilters(track, filters));

  if (candidates.length === 0) return [];

  // 2. Score candidates with Neural + Lexical Ranker
  const scored = candidates
    .map((track, originalIndex) => {
      const isSeed =
        seedTitles != null && matchesSeedTitle(track.title, seedTitles);
      const score = scoreSearchTrack(
        track,
        tokens,
        personal?.get(track.id) ?? 0,
        originalIndex,
        cleanQuery,
        seedTitles,
      );

      return {
        track,
        originalIndex,
        score,
        isSeed,
      };
    })
    .sort((a, b) => {
      // Editorial vibe seeds outrank generic spam: highest views first among seeds
      if (a.isSeed !== b.isSeed) return a.isSeed ? -1 : 1;
      if (a.isSeed && b.isSeed) {
        return (
          (b.track.views ?? 0) - (a.track.views ?? 0) ||
          a.originalIndex - b.originalIndex
        );
      }
      return b.score - a.score || a.originalIndex - b.originalIndex;
    });

  // 3. Artist search detection (e.g. "Taylor Swift")
  const provisional =
    scored.find(({ track }) => !hasVariantWord(track, tokens))?.track ??
    scored[0].track;
  const anchorArtist = findAnchorArtist(
    scored,
    tokens,
    baseTitleKey(provisional),
  );

  // If query is an artist search (all tokens match the anchor artist), return that artist's catalog in popularity order
  if (
    anchorArtist.length > 0 &&
    tokens.every((token) => anchorArtist.includes(token))
  ) {
    return scored
      .filter(({ track, isSeed }) => {
        if (isSeed) return true;
        const words = artistWordSet(track.artist);
        return anchorArtist.every((word) => words.has(word));
      })
      .sort((a, b) => {
        if (a.isSeed !== b.isSeed) return a.isSeed ? -1 : 1;
        return (
          (b.track.views ?? 0) - (a.track.views ?? 0) ||
          a.originalIndex - b.originalIndex
        );
      })
      .slice(0, MAX_RANKED_SONGS)
      .map(({ track }) => track);
  }

  // 4. Deduplicate cleanly by (normTitle, normPrimaryArtist) keeping the highest-quality entry
  const deduped: Array<{
    track: Track;
    originalIndex: number;
    score: number;
    isSeed: boolean;
  }> = [];

  for (const item of scored) {
    const itemKey = dedupKey(item.track);
    const existingIndex = deduped.findIndex((d) => {
      // 1. Same normalized title and primary artist
      if (dedupKey(d.track) === itemKey) return true;

      // 2. Audio master duplicate: same base title and duration within 2 seconds
      if (
        d.track.durationMs > 0 &&
        item.track.durationMs > 0 &&
        Math.abs(d.track.durationMs - item.track.durationMs) <= 2000 &&
        baseTitleKey(d.track) === baseTitleKey(item.track) &&
        !hasVariantWord(d.track, tokens) &&
        !hasVariantWord(item.track, tokens)
      ) {
        return true;
      }
      return false;
    });

    if (existingIndex === -1) {
      deduped.push({ ...item, track: { ...item.track } });
    } else {
      const existing = deduped[existingIndex];
      // Keep whichever entry has higher quality (artwork, metadata, stream quality)
      if (getTrackQuality(item.track) > getTrackQuality(existing.track)) {
        const merged = { ...item.track };
        if (!merged.album && existing.track.album) merged.album = existing.track.album;
        if (!merged.coverUrl && existing.track.coverUrl) merged.coverUrl = existing.track.coverUrl;
        if (!merged.durationMs && existing.track.durationMs) merged.durationMs = existing.track.durationMs;
        deduped[existingIndex] = { ...item, track: merged };
      } else {
        if (!existing.track.album && item.track.album) existing.track.album = item.track.album;
        if (!existing.track.coverUrl && item.track.coverUrl) existing.track.coverUrl = item.track.coverUrl;
        if (!existing.track.durationMs && item.track.durationMs) existing.track.durationMs = item.track.durationMs;
      }
    }
  }

  // 5. Clean capping and flood protection:
  // - Seed items bypass all caps (they are the answer)
  // - Plain re-uploads cap at 4 per recording
  // - When anchored on a specific song: cap variants at 16, other artist songs at 24, third-party covers at 10, stranger same-titles at 4
  // - Unrelated tracks with zero coverage excluded when anchored
  // - MAX_RANKED_SONGS (80) caps the final list — deep YouTube Music-style result counts
  const plainTitleCounts = new Map<string, number>();
  const anchorTrack =
    deduped.find(
      ({ track }) =>
        !hasVariantWord(track, tokens) &&
        (anchorArtist.length === 0 ||
          anchorArtist.every((word) => artistWordSet(track.artist).has(word))),
    )?.track ?? deduped[0].track;
  const anchorTitle = baseTitleKey(anchorTrack);

  const hasAnchorArtist = (track: Track) => {
    if (anchorArtist.length === 0) return false;
    const words = artistWordSet(track.artist);
    return anchorArtist.every((word) => words.has(word));
  };
  const sameAnchorTitle = (track: Track) =>
    Boolean(anchorTitle) && baseTitleKey(track) === anchorTitle;

  let secondaryArtistCount = 0;
  let variantArtistCount = 0;
  let variantOtherCount = 0;
  let otherPlainTitleCount = 0;
  let partialTitleCount = 0;
  const out: Track[] = [];

  for (const item of deduped) {
    if (item.isSeed) {
      out.push(item.track);
      if (out.length >= MAX_RANKED_SONGS) break;
      continue;
    }

    const itemBase = baseTitleKey(item.track);
    const isVariant = hasVariantWord(item.track, tokens);
    const isArtist = hasAnchorArtist(item.track);
    const isTitle = sameAnchorTitle(item.track);

    // If anchored on a specific song, protect against category floods
    if (anchorArtist.length > 0) {
      // Completely unrelated: no title match, no artist match
      if (!isArtist && !isTitle) {
        continue;
      }
      if (isArtist && !isTitle) {
        if (secondaryArtistCount >= 8) continue;
        secondaryArtistCount += 1;
      } else if (isTitle && isVariant) {
        if (isArtist) {
          if (variantArtistCount >= 16) continue;
          variantArtistCount += 1;
        } else {
          if (variantOtherCount >= 2) continue;
          variantOtherCount += 1;
        }
      } else if (isTitle && !isArtist && !isVariant) {
        if (otherPlainTitleCount >= 1) continue;
        otherPlainTitleCount += 1;
      }
    }

    // Generic search: cap partial title stranger matches (e.g. "Midnight Rambles" for "Midnight")
    if (
      anchorArtist.length === 0 &&
      anchorTitle.length > 0 &&
      itemBase.startsWith(anchorTitle) &&
      itemBase !== anchorTitle &&
      !isArtist
    ) {
      if (partialTitleCount >= 2) continue;
      partialTitleCount += 1;
    }

    // Plain re-uploads cap: At most 2 copies of the same plain title recording
    const plainKey = !isVariant ? itemBase : null;
    if (plainKey) {
      const seen = plainTitleCounts.get(plainKey) ?? 0;
      if (seen >= 2) continue;
      plainTitleCounts.set(plainKey, seen + 1);
    }

    out.push(item.track);
    if (out.length >= maxResults) break;
  }

  return out;
}

export function preferVideos(query: string, songs: Track[], videos: Track[]) {
  if (videos.length === 0) return false;
  if (songs.length === 0) return true;
  const normalized = nameKey(query);
  const generalIntent =
    /\b(how to|tutorial|review|highlights?|explained|documentary|news|recipe|gameplay|trailer|interview|unboxing|comparison)\b/.test(
      normalized,
    );
  if (generalIntent) return true;

  const tokens = searchTokens(query);
  const bestSong = Math.max(...songs.slice(0, 8).map((t) => coverage(t, tokens)));
  const bestVideo = Math.max(
    ...videos.slice(0, 8).map((t) => coverage(t, tokens)),
  );
  return bestVideo >= 0.75 && bestSong + 0.25 <= bestVideo;
}

export function mergeCatalog(base: Track[], add: Track[]): Track[] {
  const seen = new Set(base.map((t) => t.id));
  return [...base, ...add.filter((t) => !seen.has(t.id))];
}
