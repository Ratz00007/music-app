import assert from "node:assert/strict";
import test from "node:test";

import {
  matchesFieldFilters,
  nameKey,
  parseFieldFilters,
  rankSongs,
  transliterateIndic,
} from "../src/lib/ranking.ts";
import { allVibePacks, detectVibe, normalizeVibeQuery } from "../src/lib/vibes.ts";
import type { Track } from "../src/stores/player.ts";

function song(
  partial: Partial<Track> & { id: string; title: string; artist: string },
): Track {
  return {
    durationMs: 200_000,
    source: "youtube",
    kind: "song",
    ...partial,
  };
}

const M = 1_000_000;

test("Kesariya: canonical first, dance mix kept, karaoke dropped", () => {
  const rows = [
    song({
      id: "apna",
      title: 'Apna Bana Le (From "Bhediya")',
      artist: "Sachin-Jigar, Arijit Singh",
      durationMs: 262_000,
      views: 900 * M,
    }),
    song({
      id: "canonical",
      title: 'Kesariya (From "Brahmastra")',
      artist: "Pritam, Arijit Singh",
      album: "Brahmastra",
      official: true,
      durationMs: 268_000,
      views: 800 * M,
    }),
    song({
      id: "dance",
      title: "Kesariya (Dance Mix)",
      artist: "Pritam",
      durationMs: 197_000,
      views: 50 * M,
    }),
    song({
      id: "karaoke",
      title: "Kesariya Karaoke",
      artist: "Sing Along",
      durationMs: 268_000,
      views: 10 * M,
    }),
  ];

  const ranked = rankSongs(rows, "Kesariya Arijit Singh");
  const ids = ranked.map((t) => t.id);
  assert.equal(ids[0], "canonical", `canonical first, got ${ids}`);
  assert.ok(ids.includes("dance"), `dance mix kept, got ${ids}`);
  assert.ok(!ids.includes("karaoke"), `karaoke dropped, got ${ids}`);
});

test("artist-only queries return that artist, popularity ordered", () => {
  const rows = [
    song({
      id: "impostor",
      title: "Taylor",
      artist: "Taylor Acorn",
      views: 900 * M,
    }),
    song({ id: "cs", title: "Cruel Summer", artist: "Taylor Swift", views: 300 * M }),
    song({ id: "ah", title: "Anti-Hero", artist: "Taylor Swift", views: 500 * M }),
  ];

  const ranked = rankSongs(rows, "Taylor Swift");
  const ids = ranked.map((t) => t.id);
  assert.deepEqual(ids, ["ah", "cs"]);
});

test("field filters parse and filter", () => {
  const parsed = parseFieldFilters('artist:"Arijit Singh" Kesariya');
  assert.equal(parsed.artist, "Arijit Singh");
  assert.equal(parsed.rest, "Kesariya");

  const byAlbum = parseFieldFilters("album:Brahmastra Kesariya");
  assert.equal(byAlbum.album, "Brahmastra");

  const songOnly = parseFieldFilters("song:Kesariya");
  assert.equal(songOnly.rest, "Kesariya");

  const pritam = song({ id: "p", title: "Kesariya", artist: "Pritam" });
  assert.equal(
    matchesFieldFilters(pritam, { artist: "Arijit Singh", rest: "Kesariya" }),
    false,
  );
  assert.equal(
    matchesFieldFilters(pritam, { artist: "Pritam", rest: "Kesariya" }),
    true,
  );
});

test("listening history reorders ambiguity without overriding the query", () => {
  const a = song({
    id: "a1",
    title: "Same Song",
    artist: "Same Artist",
    official: true,
    views: 100 * M,
  });
  const b = song({
    id: "a2",
    title: "Same Song",
    artist: "Same Artist",
    official: true,
    views: 100 * M,
  });

  const plain = rankSongs([a, b], "Same Song");
  assert.equal(plain[0].id, "a1");

  const boosted = rankSongs([a, b], "Same Song", new Map([["a2", 9]]));
  assert.equal(boosted[0].id, "a2");

  // Junk still loses even with history behind it.
  const junk = song({
    id: "j",
    title: "Same Song (Piano Karaoke)",
    artist: "Same Artist",
    views: 5 * M,
  });
  const withJunkBoost = rankSongs([a, junk], "Same Song", new Map([["j", 12]]));
  assert.ok(!withJunkBoost.some((t) => t.id === "j"));
});

test("legitimate variants stay, junk versions go", () => {
  const rows = [
    song({ id: "base", title: "Midnight", artist: "Example", official: true, durationMs: 240_000 }),
    song({
      id: "ac",
      title: "Midnight (Acoustic Version)",
      artist: "Example",
      durationMs: 215_000,
    }),
    song({ id: "piano", title: "Midnight (Piano Tribute)", artist: "Covers" }),
  ];
  const ids = rankSongs(rows, "Midnight Example").map((t) => t.id);
  assert.equal(ids[0], "base");
  assert.ok(ids.includes("ac"));
  assert.ok(!ids.includes("piano"));
});

test("more options: artist rows expand, same-title options kept, junk out", () => {
  const rows = [
    song({ id: "canonical", title: 'Kesariya (From "Brahmastra")', artist: "Pritam, Arijit Singh", official: true, durationMs: 268_000, views: 800 * M }),
    ...Array.from({ length: 10 }, (_, i) => song({ id: "other" + i, title: "Other Song " + i, artist: "Arijit Singh", durationMs: 200_000 + i * 10_000, views: (100 - i) * M })),
    ...Array.from({ length: 6 }, (_, i) => song({ id: "u" + i, title: "Kesariya", artist: "Unknown Singer " + i, durationMs: 400_000 + i * 10_000, views: 5 * M })),
    song({ id: "karaoke", title: "Kesariya Karaoke", artist: "Sing Along", durationMs: 268_000, views: 50 * M }),
  ];
  const ranked = rankSongs(rows, "Kesariya Arijit Singh");
  const ids = ranked.map((x) => x.id);
  assert.equal(ids[0], "canonical");
  assert.ok(!ids.includes("karaoke"));
  assert.equal(ids.filter((id) => id.startsWith("other")).length, 8);
  assert.equal(ids.filter((id) => id.startsWith("u")).length, 1);
});

test("mixed tiers fill a 23-row list, unrelated kept out when anchored", () => {
  const rows = [
    song({ id: "canonical", title: 'Kesariya (From "Brahmastra")', artist: "Pritam, Arijit Singh", official: true, durationMs: 268_000, views: 800 * M }),
    ...Array.from({ length: 8 }, (_, i) => song({ id: "t1" + i, title: "Kesariya (Dance Mix " + i + ")", artist: "Pritam, Arijit Singh", durationMs: 180_000 + i * 10_000, views: 60 * M })),
    ...Array.from({ length: 12 }, (_, i) => song({ id: "t2" + i, title: "Other Song " + i, artist: "Arijit Singh", durationMs: 210_000 + i * 10_000, views: (100 - i) * M })),
    ...Array.from({ length: 6 }, (_, i) => song({ id: "t3" + i, title: "Kesariya (Club Mix " + i + ")", artist: "DJ Nobody", durationMs: 185_000 + i * 10_000, views: 20 * M })),
    ...Array.from({ length: 6 }, (_, i) => song({ id: "t4" + i, title: "Kesariya", artist: "Unknown Singer", durationMs: 400_000 + i * 10_000, views: 15 * M })),
    ...Array.from({ length: 6 }, (_, i) => song({ id: "t5" + i, title: "Unrelated " + i, artist: "Nobody", durationMs: 150_000 + i * 10_000, views: 5 * M })),
  ];
  const ranked = rankSongs(rows, "Kesariya Arijit Singh");
  const ids = ranked.map((x) => x.id);
  assert.equal(ranked.length, 20);
  assert.equal(ids[0], "canonical");
  assert.equal(ids.filter((id) => id.startsWith("t4")).length, 1);
  assert.ok(!ids.some((id) => id.startsWith("t5")));
});

test("no anchor: unrelated same-name songs capped at 2", () => {
  const rows = [
    song({ id: "base", title: "Midnight", artist: "Example", official: true, durationMs: 240_000 }),
    ...Array.from({ length: 3 }, (_, i) => song({ id: "v" + i, title: "Midnight (Club Mix " + i + ")", artist: "DJ X", durationMs: 200_000 + i * 10_000 })),
    ...Array.from({ length: 6 }, (_, i) => song({ id: "w" + i, title: "Midnight Rambles " + i, artist: "Strangers", durationMs: 150_000 + i * 11_000 })),
  ];
  const ranked = rankSongs(rows, "Midnight");
  const ids = ranked.map((x) => x.id);
  assert.equal(ids[0], "base");
  assert.equal(ranked.length, 6);
  assert.equal(ids.filter((id) => id.startsWith("w")).length, 2);
});
test("vibe query: seeded genre hits outrank higher-view spam", () => {
  const rows = [
    song({ id: "spam", title: "Sufi Meditation Mix", artist: "Sufi Songs", durationMs: 3_600_000, views: 500 * M }),
    song({ id: "kun", title: "Kun Faya Kun", artist: "A.R. Rahman, Javed Ali, Mohit Chauhan", official: true, durationMs: 457_000, views: 200 * M }),
    song({ id: "bulleya", title: "Bulleya", artist: "Pritam, Amit Mishra, Shilpa Rao", official: true, durationMs: 337_000, views: 300 * M }),
  ];
  const seeded = rankSongs(rows, "sufi songs", undefined, new Set(["kun faya kun", "bulleya"]));
  const ids = seeded.map((x) => x.id);
  assert.equal(ids[0], "bulleya");
  assert.equal(ids[1], "kun");
  const plain = rankSongs(rows, "sufi songs");
  assert.ok(!plain.includes(rows[1]) || plain[0].id === "spam");
});

test("seeds bypass tier caps but respect the 24-row cap", () => {
  const rows = [
    ...Array.from({ length: 6 }, (_, i) => song({ id: "w" + i, title: "Unrelated " + i, artist: "Nobody", durationMs: 150_000 + i * 10_000, views: 5 * M })),
    ...Array.from({ length: 30 }, (_, i) => song({ id: "seed" + i, title: "Seed Song " + i, artist: "Famous Artist", durationMs: 200_000 + i * 10_000, views: (100 - i) * M })),
  ];
  const seeds = new Set(rows.filter((x) => x.id.startsWith("seed")).map((x) => x.title.toLowerCase()));
  const ranked = rankSongs(rows, "sufi songs", undefined, seeds);
  assert.equal(ranked.length, 24);
  assert.ok(ranked.every((x, i) => i >= 24 - 2 || x.id.startsWith("seed")));
});
test("plain re-uploads capped at two, named versions exempt", () => {
  const rows = [
    song({ id: "canon", title: "Midnight", artist: "Example", official: true, durationMs: 240_000, views: 500 * M }),
    ...Array.from({ length: 4 }, (_, i) => song({ id: "up" + i, title: "Midnight", artist: "Uploader " + i, durationMs: 300_000 + i * 10_000, views: (100 - i) * M })),
    song({ id: "dance", title: "Midnight (Dance Mix)", artist: "Example", durationMs: 200_000, views: 90 * M }),
    song({ id: "ac", title: "Midnight (Acoustic)", artist: "Example", durationMs: 260_000, views: 80 * M }),
  ];
  const ids = rankSongs(rows, "Midnight").map((x) => x.id);
  assert.equal(ids[0], "canon");
  assert.ok(ids.includes("dance"));
  assert.ok(ids.includes("ac"));
  assert.equal(ids.filter((id) => id === "canon" || id.startsWith("up")).length, 2);
});
test("indian vibe: decorated seed titles still match loosely", () => {
  const rows = [
    song({ id: "spam", title: "Shavasana", artist: "Yogi", durationMs: 300_000, views: 400 * M }),
    song({ id: "tum", title: "Tum Hi Ho (Lyrical Video)", artist: "Arijit Singh", official: true, durationMs: 262_000, views: 150 * M }),
    song({ id: "naatu", title: "Naatu Naatu", artist: "Rahul Sipligunj", official: true, durationMs: 226_000, views: 250 * M }),
  ];
  const ids = rankSongs(rows, "indian music", undefined, new Set(["tum hi ho", "naatu naatu"])).map((x) => x.id);
  assert.equal(ids[0], "naatu");
  assert.equal(ids[1], "tum");
  assert.equal(ids[2], "spam");
});

test("vibe coverage: moods, occasions, decades resolve to packs", () => {
  const cases: Array<[string, string]> = [
    ["workout music", "workout"],
    ["songs for workout", "workout"],
    ["gym songs", "workout"],
    ["punjabi party", "punjabi"],
    ["bhangra", "punjabi"],
    ["90s hindi songs", "90s"],
    ["best of 90s", "90s"],
    ["2000s hits", "2000s"],
    ["sad songs", "sad"],
    ["breakup", "sad"],
    ["romantic songs", "romance"],
    ["love songs", "romance"],
    ["rainy day songs", "rain"],
    ["monsoon", "rain"],
    ["wedding songs", "wedding"],
    ["shaadi", "wedding"],
    ["bhajan", "devotional"],
    ["hanuman chalisa", "devotional"],
    ["garba", "garba"],
    ["navratri", "garba"],
    ["road trip", "drive"],
    ["driving music", "drive"],
    ["chill lofi", "chill"],
    ["sleep music", "chill"],
    ["old hindi songs", "oldies"],
    ["kishore kumar", "oldies"],
    ["dance party", "party"],
  ];
  for (const [q, key] of cases) {
    assert.equal(detectVibe(q)?.key, key, `query "${q}"`);
  }
  assert.equal(detectVibe("kesariya"), null);
  assert.equal(detectVibe("the weeknd"), null);
});

test("vibe packs stay within the throttling budget", () => {
  const packs = allVibePacks();
  assert.ok(packs.length >= 10, `want broad coverage, got ${packs.length}`);
  for (const p of packs) {
    assert.ok(p.seeds.length <= 6, `${p.key}: ${p.seeds.length} seeds`);
    assert.equal(p.seeds.length, p.titles.length, `${p.key}: seeds/titles match`);
    assert.ok(p.label.length > 0, `${p.key}: label`);
  }
});

test("transliteration: devanagari and gurmukhi fold to roman", () => {
  assert.equal(transliterateIndic("तुम ही हो"), "tum hi ho");
  assert.equal(transliterateIndic("दिलजीत"), "diljit");
  assert.equal(transliterateIndic("शिव"), "shiv");
  assert.equal(transliterateIndic("कृष्णा"), "krishna");
  assert.equal(nameKey("तुम ही हो"), "tum hi ho");
  assert.equal(normalizeVibeQuery("Songs for Workout!"), "workout");
  assert.equal(normalizeVibeQuery("Best of 90s"), "90s");
});
