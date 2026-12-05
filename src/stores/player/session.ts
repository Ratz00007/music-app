import type { RepeatMode, Track } from "./types";

const SESSION_KEY = "dholak-session-v1";
const SESSION_QUEUE_CAP = 200;

export interface PlayerSession {
  queue: Track[];
  queueIndex: number;
  volume: number;
  repeat: RepeatMode;
  shuffle: boolean;
}

type SessionInput = Pick<
  PlayerSession,
  "queue" | "queueIndex" | "volume" | "repeat" | "shuffle"
>;

function cleanTrack(track: Track): Track {
  if (
    track.source === "youtube" ||
    track.source === "apple" ||
    track.source === "deezer"
  ) {
    return { ...track, streamUrl: undefined };
  }
  return track;
}

function isTrack(value: unknown): value is Track {
  if (!value || typeof value !== "object") return false;
  const track = value as Partial<Track>;
  return (
    typeof track.id === "string" &&
    typeof track.title === "string" &&
    typeof track.artist === "string" &&
    typeof track.durationMs === "number" &&
    typeof track.source === "string"
  );
}

export function saveSession(state: SessionInput): void {
  try {
    if (state.queue.length === 0) {
      localStorage.removeItem(SESSION_KEY);
      return;
    }
    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        queue: state.queue.slice(0, SESSION_QUEUE_CAP).map(cleanTrack),
        queueIndex: state.queueIndex,
        volume: state.volume,
        repeat: state.repeat,
        shuffle: state.shuffle,
      }),
    );
  } catch {
    // Storage can be unavailable; playback should continue normally.
  }
}

export function restoreSession(): PlayerSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<PlayerSession>;
    if (!Array.isArray(data.queue)) return null;
    const queue = data.queue.filter(isTrack).slice(0, SESSION_QUEUE_CAP);
    if (queue.length === 0) return null;

    const requestedIndex =
      typeof data.queueIndex === "number" && Number.isFinite(data.queueIndex)
        ? Math.trunc(data.queueIndex)
        : 0;
    return {
      queue,
      queueIndex: Math.min(Math.max(0, requestedIndex), queue.length - 1),
      volume:
        typeof data.volume === "number" && Number.isFinite(data.volume)
          ? Math.min(1, Math.max(0, data.volume))
          : 0.85,
      repeat:
        data.repeat === "all" || data.repeat === "one" ? data.repeat : "off",
      shuffle: data.shuffle === true,
    };
  } catch {
    // A corrupt or inaccessible snapshot should start a clean session.
    return null;
  }
}
