import type { Track } from "../stores/player";

/**
 * Pure radio append policy used by the player at the queue boundary.
 *
 * Radio results keep their native order. Appending never replaces the user's
 * queue; duplicates from the recent window and more than two tracks by the
 * same artist in any ten-track window are skipped.
 */
export interface RadioAppendOptions {
  /** Hard cap on the total queue length. */
  maxTotal?: number;
  /** Maximum number of tracks to append in this extension. */
  maxAdd?: number;
}

export interface RadioAppendResult {
  queue: Track[];
  added: number;
  /** Index in `queue` where the first appended track lives. */
  startIndex: number;
}

export interface QueueEndTarget {
  index: number;
  track: Track;
}

/** The queue-end handler uses this so a zero append cannot be reported as playing. */
export function nextTrackAfterRadioAppend(
  queue: Track[],
  queueIndex: number,
  added: number,
): QueueEndTarget | null {
  if (added <= 0) return null;
  const index = queueIndex + 1;
  const track = queue[index];
  return track ? { index, track } : null;
}

export function artistKey(artist: string): string {
  return artist.trim().toLowerCase();
}

export function appendRadioTracks(
  existingQueue: Track[],
  radioTracks: Track[],
  options: RadioAppendOptions = {},
): RadioAppendResult {
  const maxTotal = Math.max(0, options.maxTotal ?? 200);
  const maxAdd = Math.max(0, options.maxAdd ?? 20);

  const queue = [...existingQueue];
  const startIndex = queue.length;
  const recentIds = new Set(queue.slice(-100).map((t) => t.id));
  const artistWindow = queue.slice(-10).map((t) => artistKey(t.artist));
  const radio = [...radioTracks];

  let cursor = 0;
  let added = 0;

  while (queue.length < maxTotal && added < maxAdd) {
    let picked = false;
    while (cursor < radio.length) {
      const track = radio[cursor++];
      if (recentIds.has(track.id)) continue;

      const key = artistKey(track.artist);
      if (artistWindow.filter((a) => a === key).length >= 2) continue;

      queue.push(track);
      recentIds.add(track.id);
      artistWindow.push(key);
      if (artistWindow.length > 10) artistWindow.shift();
      added += 1;
      picked = true;
      break;
    }
    if (!picked) break;
  }

  return { queue, added, startIndex };
}
