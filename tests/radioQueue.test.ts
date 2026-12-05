import assert from "node:assert/strict";
import test from "node:test";

import {
  appendRadioTracks,
  nextTrackAfterRadioAppend,
} from "../src/lib/radioQueue.ts";

function track(id: string, artist: string, title: string, kind = "song") {
  return {
    id,
    title,
    artist,
    album: undefined,
    durationMs: 200_000,
    coverUrl: undefined,
    streamUrl: undefined,
    source: "youtube",
    videoId: id,
    official: true,
    kind,
    views: undefined,
  };
}

test("queue end appends radio and exposes a next track", () => {
  const queue = [track("seed", "Seed Artist", "Seed Song")];
  const radio = [
    track("r1", "Radio One", "First"),
    track("r2", "Radio Two", "Second"),
  ];

  const result = appendRadioTracks(queue, radio);

  assert.equal(result.startIndex, 1);
  assert.equal(result.added, 2);
  assert.equal(result.queue.length, 3);
  assert.equal(result.queue[result.startIndex].id, "r1");
  assert.equal(result.queue[result.startIndex + 1].id, "r2");

  const next = nextTrackAfterRadioAppend(result.queue, 0, result.added);
  assert.ok(next);
  assert.equal(next.index, 1);
  assert.equal(next.track.id, "r1");
  assert.equal(nextTrackAfterRadioAppend(result.queue, 0, 0), null);
});

test("radio order is preserved except for skipped rows", () => {
  const radio = [
    track("r1", "Artist One", "First"),
    track("r1", "Artist One", "Duplicate"),
    track("r2", "Artist Two", "Second"),
  ];

  const result = appendRadioTracks([], radio);

  assert.deepEqual(
    result.queue.map((t) => t.id),
    ["r1", "r2"],
  );
});

test("queue append skips duplicates and caps one artist at two per ten", () => {
  const queue = [
    track("seed", "Seed Artist", "Seed Song"),
    track("same", "Artist A", "Already Here"),
  ];
  const radio = [
    track("same", "Artist A", "Already Here"),
    track("a1", "Artist A", "A One"),
    track("a2", "Artist A", "A Two"),
    track("a3", "Artist A", "A Three"),
    track("b1", "Artist B", "B One"),
  ];

  const result = appendRadioTracks(queue, radio);

  assert.equal(result.queue.filter((t) => t.id === "same").length, 1);
  assert.equal(result.queue.filter((t) => t.artist === "Artist A").length, 2);
  assert.equal(result.added, 2);
  assert.equal(result.queue[result.queue.length - 1].id, "b1");
});
