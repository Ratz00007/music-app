import { create } from "zustand";
import type Hls from "hls.js";
import { relatedMusic } from "../lib/api";
import { DEFAULT_ACTIVE_SOURCES } from "../services/sources";
import {
  appendRadioTracks,
  nextTrackAfterRadioAppend,
} from "../lib/radioQueue";
import { syncThemeFromCover } from "../lib/theme";
import { createEqController } from "../lib/eq";
import { useHistory } from "./history";
import { useSettings } from "./settings";
import { useToast } from "./toast";
import {
  canPreload,
  codecOf,
  invalidateResolvedStream,
  resolveTrackStreamMeta,
} from "./player/streams";
import { restoreSession, saveSession } from "./player/session";
import type { RepeatMode, Track } from "./player/types";

export type { RepeatMode, SourceId, Track } from "./player/types";
export {
  canResolveOrPlay,
  codecOf,
  invalidateResolvedStream,
  resolveTrackStream,
  resolveTrackStreamMeta,
} from "./player/streams";
export type { StreamMeta } from "./player/streams";

interface PlayerState {
  queue: Track[];
  queueIndex: number;
  current: Track | null;
  isPlaying: boolean;
  resolving: boolean;
  /** True while autoplay is fetching the next radio batch at queue end. */
  queueLoading: boolean;
  /** Which resolver provided the active stream ("yt-dlp", "piped", "direct", "preview", "preloaded"). */
  streamSource: string | null;
  /** Short codec name of the active stream ("AAC", "Opus", …) — shown, never guessed. */
  streamCodec: string | null;
  /** Upstream bitrate in bits per second, when the resolver reported it. */
  streamBitrate: number | null;
  /** Visible playback failure (resolution failure, repeated stream error). */
  playbackError: string | null;
  progressMs: number;
  /** Real audio duration once loaded (more reliable than track metadata). */
  audioDuration: number;
  /** Seek requested before audio metadata loaded — applied on loadedmetadata. */
  pendingSeek: number | null;
  volume: number;
  /** Level restored when the user unmutes. */
  preMuteVolume: number;
  shuffle: boolean;
  repeat: RepeatMode;
  sleepUntil: number | null;
  /** True when playback is being auto-continued (radio mode). */
  radio: boolean;
  /** Set when radio returns nothing; prevents retry loops at queue end. */
  radioExhausted: boolean;
  /** Whether the fullscreen Now Playing + Synced Lyrics drawer is open. */
  nowPlayingOpen: boolean;
  /** When true, the stage hands the current song to its YouTube video. */
  videoMode: boolean;

  playTrack: (track: Track, queue?: Track[]) => void;
  playLocal: (track: Track, queue?: Track[]) => void;
  playNext: (track: Track) => void;
  playAt: (index: number) => void;
  removeAt: (index: number) => void;
  moveInQueue: (from: number, to: number) => void;
  clearQueue: () => void;
  togglePlay: () => void;
  next: () => void;
  previous: () => void;
  seek: (ms: number) => void;
  seekBy: (deltaMs: number) => void;
  setVolume: (v: number) => void;
  setProgress: (ms: number) => void;
  setRepeat: (m: RepeatMode) => void;
  toggleShuffle: () => void;
  setSleepTimer: (minutes: number | null) => void;
  startRadio: (track: Track) => Promise<void>;
  retryStream: () => void;
  setNowPlayingOpen: (open: boolean) => void;
  toggleNowPlaying: () => void;
  setVideoMode: (on: boolean) => void;
}

// ---------------------------------------------------------------------------
// Audio engine
// ---------------------------------------------------------------------------

/**
 * Two decks: the active one plays, the idle one buffers the next track.
 * Audio element listeners are attached once at module scope — React StrictMode
 * remounts must never double-bind `ended`/`timeupdate`.
 */
const audioDecks: HTMLAudioElement[] = [new Audio(), new Audio()];
for (const deck of audioDecks) {
  deck.preload = "auto";
}
// Real 5-band EQ + loudness trim. attach() is defensive: if the Web Audio graph
// cannot be built it fails cleanly and the decks keep playing directly.
// Attached lazily on the first play (a user gesture) so the AudioContext starts
// running immediately instead of suspended — a suspended context is silent.
const eq = createEqController();
let activeDeck = 0;
let audioEl: HTMLAudioElement = audioDecks[activeDeck];
let loadedSrc: string | null = null;
let activeHls: Hls | null = null;
let hlsSource: string | null = null;

/** Active track ID being resolved so stale async completions never hijack playback. */
let activePlayToken = 0;

/** Idle deck preload state, including where the buffered bytes came from. */
let preloaded: {
  id: string;
  url: string;
  via: string;
  mimeType?: string;
  bitrate?: number | null;
} | null = null;
let preloadToken = 0;

/** The next track is faded in before the active one ends, so there is no hole
 * between songs. `seamlessSwitchId` lets the state listener skip a second load
 * when the already-playing deck becomes current. */
const CROSSFADE_MS = 850;
let endFade: {
  track: Track;
  nextIndex: number;
  deck: HTMLAudioElement;
  startedAt: number;
  raf: number | null;
} | null = null;
let seamlessSwitchId: string | null = null;
/** Consecutive tracks that failed to play; stops an endless skip loop. */
let playbackFailureStreak = 0;
/** Monotonic skip token: user navigation invalidates a pending auto-skip. */
let skipToken = 0;

/** One automatic recovery per track; the UI's Retry clears this. */
const recoveryAttempts = new Map<string, number>();
/** Preloads that already used their one forced retry this session. */
const preloadRecoveries = new Set<string>();
let stallTimer: number | null = null;
let prefetchTimer: number | null = null;
let prefetchedTailFor: string | null = null;

/** Shuffle history so a session never repeats a track until it is exhausted. */
const shuffledIds = new Set<string>();

/** Per-source loudness trim, applied through the EQ chain when it is active. */
function sourceTrim() {
  const { normalizer } = useSettings.getState();
  const current = usePlayer.getState().current;
  if (!normalizer || !current) return 1;
  if (current.source === "archive") return 1.12;
  if (current.source === "youtube") return 0.94;
  return 1;
}

function effectiveGain() {
  const { volume } = usePlayer.getState();
  // When the EQ graph is live the trim is applied by its gain node; otherwise
  // fall back to the element volume so the loudness profile still works.
  const trim = eq.active ? 1 : sourceTrim();
  return Math.min(1, Math.max(0, volume * trim));
}

function applyEffectiveVolume() {
  const gain = effectiveGain();
  for (const deck of audioDecks) deck.volume = gain;
}

function clearStallTimer() {
  if (stallTimer != null) {
    window.clearTimeout(stallTimer);
    stallTimer = null;
  }
}

function startStallTimer() {
  clearStallTimer();
  if (!usePlayer.getState().isPlaying) return;
  const startedAt = audioEl.currentTime;
  stallTimer = window.setTimeout(() => {
    stallTimer = null;
    const st = usePlayer.getState();
    if (!st.current || !st.isPlaying || st.resolving) return;
    // The playhead moved since the timer started, so playback is progressing.
    if (audioEl.currentTime > startedAt) return;
    if (audioEl.readyState < 3 && !audioEl.ended) {
      recoverPlayback();
    }
  }, 10_000);
}

function destroyHls() {
  if (activeHls) {
    activeHls.destroy();
    activeHls = null;
  }
  hlsSource = null;
}

async function attachHlsSource(url: string, token: number): Promise<boolean> {
  destroyHls();
  const { default: HlsPlayer } = await import("hls.js");
  if (token !== activePlayToken) return false;
  if (!HlsPlayer.isSupported()) {
    usePlayer.setState({
      isPlaying: false,
      playbackError: "This station uses HLS, which this WebView cannot play.",
    });
    return false;
  }

  audioEl.removeAttribute("src");
  audioEl.load();
  const instance = new HlsPlayer({
    enableWorker: true,
    lowLatencyMode: true,
    backBufferLength: 30,
  });
  activeHls = instance;
  hlsSource = url;

  instance.on(HlsPlayer.Events.MANIFEST_PARSED, () => {
    if (token !== activePlayToken || activeHls !== instance) return;
    if (usePlayer.getState().isPlaying) {
      audioEl.play().catch(() => {
        if (token === activePlayToken) {
          usePlayer.setState({
            isPlaying: false,
            playbackError: "Playback was blocked — press play to retry.",
          });
        }
      });
    }
  });

  let networkRetries = 0;
  let mediaRetries = 0;
  instance.on(HlsPlayer.Events.ERROR, (_event, data) => {
    if (!data.fatal || token !== activePlayToken || activeHls !== instance) return;
    if (data.type === HlsPlayer.ErrorTypes.NETWORK_ERROR && networkRetries < 2) {
      networkRetries += 1;
      instance.startLoad();
      return;
    }
    if (data.type === HlsPlayer.ErrorTypes.MEDIA_ERROR && mediaRetries < 1) {
      mediaRetries += 1;
      instance.recoverMediaError();
      return;
    }
    usePlayer.setState({
      isPlaying: false,
      playbackError:
        "This live station could not be played — try another station.",
    });
  });

  instance.loadSource(url);
  instance.attachMedia(audioEl);
  return true;
}

function clearIdleDeck() {
  if (endFade) cancelEndFade();
  const idle = audioDecks[1 - activeDeck];
  idle.pause();
  idle.removeAttribute("src");
  idle.load();
  preloaded = null;
  preloadToken += 1;
}

/** Buffer the next track into the idle deck so the transition is near-instant. */
async function preloadDeck(track: Track, force = false) {
  if (!canPreload(track)) return;
  if (preloaded?.id === track.id) return;
  const token = ++preloadToken;
  const res = await resolveTrackStreamMeta(track, force).catch(() => undefined);
  if (token !== preloadToken || !res?.url) return;

  const st = usePlayer.getState();
  if (st.current?.id === track.id) return;
  if (st.queue[st.queueIndex + 1]?.id !== track.id) return;

  const idle = audioDecks[1 - activeDeck];
  preloaded = {
    id: track.id,
    url: res.url,
    via: res.via,
    mimeType: res.mimeType,
    bitrate: res.bitrate,
  };
  preloadRecoveries.delete(track.id);
  idle.src = res.url;
  idle.load();
}

/** Stop a fade that has not reached the actual track boundary yet. */
function cancelEndFade() {
  const fade = endFade;
  if (!fade) return;
  endFade = null;
  if (fade.raf != null) cancelAnimationFrame(fade.raf);
  fade.deck.pause();
  fade.deck.removeAttribute("src");
  fade.deck.load();
  preloaded = null;
  preloadToken += 1;
  applyEffectiveVolume();
}

/** Start the next deck softly before the current song ends. */
function startEndFade(deck: HTMLAudioElement) {
  if (endFade) return;
  const st = usePlayer.getState();
  if (!st.isPlaying || st.resolving || st.videoMode || st.repeat === "one") return;
  if (!st.current || st.current.hls || st.current.source === "radio") return;
  const next = st.queue[st.queueIndex + 1];
  if (!next || next.hls || next.source === "radio") return;

  const idle = audioDecks[1 - activeDeck];
  if (preloaded?.id !== next.id || !preloaded?.url || idle.readyState < 2) return;
  const remaining = deck.duration - deck.currentTime;
  if (
    !Number.isFinite(remaining) ||
    remaining <= 0 ||
    remaining > (CROSSFADE_MS + 250) / 1000
  ) {
    return;
  }

  const fade = {
    track: next,
    nextIndex: st.queueIndex + 1,
    deck: idle,
    startedAt: 0,
    raf: null as number | null,
  };
  endFade = fade;
  idle.currentTime = 0;
  idle.volume = 0;
  idle
    .play()
    .then(() => {
      if (endFade !== fade) return;
      fade.startedAt = performance.now();
      const tick = () => {
        if (endFade !== fade) return;
        const progress = Math.min(
          1,
          (performance.now() - fade.startedAt) / CROSSFADE_MS,
        );
        const gain = effectiveGain();
        if (audioEl === deck) deck.volume = gain * (1 - progress);
        idle.volume = gain * progress;
        if (progress < 1) {
          fade.raf = requestAnimationFrame(tick);
        }
      };
      tick();
    })
    .catch(() => cancelEndFade());
}

/** Promote the already-playing faded deck at the track boundary. */
function finishEndFade(): boolean {
  const fade = endFade;
  if (!fade) return false;
  endFade = null;
  if (fade.raf != null) cancelAnimationFrame(fade.raf);

  const st = usePlayer.getState();
  if (
    st.queue[fade.nextIndex]?.id !== fade.track.id ||
    preloaded?.id !== fade.track.id ||
    !preloaded?.url
  ) {
    fade.deck.pause();
    fade.deck.removeAttribute("src");
    fade.deck.load();
    preloaded = null;
    preloadToken += 1;
    applyEffectiveVolume();
    return false;
  }

  const old = audioEl;
  const nextDeck = fade.deck;
  old.pause();
  old.removeAttribute("src");
  old.load();

  activeDeck = 1 - activeDeck;
  audioEl = nextDeck;
  const readyMeta = preloaded;
  loadedSrc = readyMeta?.url ?? null;
  preloaded = null;
  preloadToken += 1;

  applyEffectiveVolume();
  seamlessSwitchId = fade.track.id;
  playbackFailureStreak = 0;
  recoveryAttempts.delete(fade.track.id);
  useHistory.getState().recordPlay(fade.track);
  usePlayer.setState({
    queueIndex: fade.nextIndex,
    current: fade.track,
    isPlaying: true,
    resolving: false,
    streamSource: readyMeta?.via ?? "preloaded",
    streamCodec: readyMeta?.mimeType ? codecOf(readyMeta.mimeType) : null,
    streamBitrate: readyMeta?.bitrate ?? null,
    playbackError: null,
    progressMs: audioEl.currentTime * 1000,
    audioDuration:
      Number.isFinite(audioEl.duration) && audioEl.duration > 0
        ? audioEl.duration * 1000
        : fade.track.durationMs,
    pendingSeek: null,
    radioExhausted: false,
  });
  if (audioEl.paused) {
    audioEl.play().catch(() => {
      handleUnplayable(fade.track, "The next stream could not start.");
    });
  }
  return true;
}

/** Swap to the buffered deck when the next track is ready. */
function swapToPreloaded(track: Track, isPlaying: boolean): boolean {
  // A stale fade must never promote a deck whose preload was already cleared.
  if (endFade) cancelEndFade();
  const idle = audioDecks[1 - activeDeck];
  const ready = preloaded;
  if (!ready || ready.id !== track.id || !ready.url || idle.readyState < 2) {
    return false;
  }

  destroyHls();
  const old = audioEl;
  old.pause();
  activeDeck = 1 - activeDeck;
  audioEl = audioDecks[activeDeck];
  loadedSrc = ready.url;
  preloaded = null;
  preloadToken += 1;

  audioEl.currentTime = 0;
  applyEffectiveVolume();
  usePlayer.setState({
    resolving: false,
    streamSource: ready.via,
    streamCodec: ready.mimeType ? codecOf(ready.mimeType) : null,
    streamBitrate: ready.bitrate ?? null,
    playbackError: null,
    progressMs: 0,
    audioDuration: 0,
    pendingSeek: null,
  });
  if (isPlaying) {
    audioEl.play().catch(() => {
      usePlayer.setState({
        isPlaying: false,
        playbackError: "Playback failed — retry or pick another track.",
      });
    });
  }

  // Reuse the old deck for the following track.
  old.removeAttribute("src");
  old.load();
  schedulePrefetchNext(track);
  maybeExtendQueue();
  return true;
}

function clearPrefetchTimer() {
  if (prefetchTimer != null) {
    window.clearTimeout(prefetchTimer);
    prefetchTimer = null;
  }
}

/** Resolve the next track after playback settles, so a fresh click is never
 * queued behind a background extraction. */
function schedulePrefetchNext(track: Track) {
  clearPrefetchTimer();
  prefetchedTailFor = null;
  const duration = track.durationMs > 0 ? track.durationMs : 180_000;
  const delay = Math.min(30_000, Math.max(1_500, duration * 0.2));
  prefetchTimer = window.setTimeout(() => {
    prefetchTimer = null;
    prefetchNext();
  }, delay);
}

function prefetchNext(count = 1) {
  const { queue, queueIndex } = usePlayer.getState();
  for (let i = 1; i <= count; i++) {
    const t = queue[queueIndex + i];
    if (!t) break;
    if (canPreload(t)) {
      void resolveTrackStreamMeta(t).catch(() => undefined);
    }
  }
  const next = queue[queueIndex + 1];
  if (next) void preloadDeck(next);
}

function handleUnplayable(track: Track, detail: string) {
  const st = usePlayer.getState();
  if (st.current?.id !== track.id) return;
  // The resolved stream failed to play (expired token, 404) — drop it so the
  // next attempt re-resolves instead of replaying a dead URL.
  invalidateResolvedStream(track.id);
  if (endFade) cancelEndFade();
  playbackFailureStreak += 1;

  const hasNext = st.queueIndex >= 0 && st.queueIndex < st.queue.length - 1;
  if (track.source !== "radio" && hasNext && playbackFailureStreak <= 3) {
    usePlayer.setState({
      resolving: false,
      isPlaying: false,
      playbackError: null,
    });
    useToast
      .getState()
      .showToast(`Skipped “${track.title}” — finding the next playable track`);
    const token = ++skipToken;
    window.setTimeout(() => {
      // A newer navigation (user or auto) already moved playback on.
      if (token !== skipToken) return;
      const latest = usePlayer.getState();
      if (latest.current?.id === track.id) latest.next();
    }, 120);
    return;
  }

  playbackFailureStreak = 0;
  const message = `Couldn't play “${track.title}”. ${detail}`;
  usePlayer.setState({
    resolving: false,
    isPlaying: false,
    playbackError: message,
  });
  useToast.getState().showToast(`Couldn't play “${track.title}”`);
}

async function loadCurrent(track: Track, token: number, force = false) {
  clearPrefetchTimer();
  try {
    const res = await resolveTrackStreamMeta(track, force);
    if (token !== activePlayToken) return;
    if (!res?.url) {
      handleUnplayable(track, "No playable audio was found.");
      return;
    }

    usePlayer.setState({
      resolving: false,
      streamSource: res.via,
      streamCodec: res.mimeType ? codecOf(res.mimeType) : null,
      streamBitrate: res.bitrate ?? null,
      playbackError: null,
    });
    applyEffectiveVolume();

    if (track.hls) {
      if (hlsSource !== res.url) {
        loadedSrc = res.url;
        const attached = await attachHlsSource(res.url, token);
        if (!attached) {
          loadedSrc = null;
          return;
        }
      }
    } else {
      destroyHls();
      if (loadedSrc !== res.url) {
        loadedSrc = res.url;
        audioEl.src = res.url;
        audioEl.load();
      }

      if (usePlayer.getState().isPlaying) {
        audioEl.play().catch(() => {
          if (token === activePlayToken) {
            usePlayer.setState({
              isPlaying: false,
              playbackError: "Playback was blocked — press play to retry.",
            });
          }
        });
      }
    }

    recoveryAttempts.delete(track.id);
    schedulePrefetchNext(track);
    maybeExtendQueue();
  } catch (e) {
    if (token !== activePlayToken) return;
    handleUnplayable(track, `The audio service did not return a stream. ${String(e)}`);
  }
}

function retryCurrent(force: boolean, resumeAt?: number) {
  const st = usePlayer.getState();
  const track = st.current;
  if (!track) return;

  if (endFade) cancelEndFade();
  activePlayToken += 1;
  invalidateResolvedStream(track.id);
  loadedSrc = null;
  destroyHls();
  audioEl.pause();
  audioEl.removeAttribute("src");
  audioEl.load();
  clearStallTimer();

  usePlayer.setState({
    resolving: true,
    playbackError: null,
    isPlaying: true,
    pendingSeek: resumeAt != null && resumeAt > 0 ? resumeAt * 1000 : null,
  });
  void loadCurrent(track, activePlayToken, force);
}

function recoverPlayback() {
  const st = usePlayer.getState();
  const track = st.current;
  if (!track || st.resolving) return;
  if (endFade) cancelEndFade();
  const attempts = recoveryAttempts.get(track.id) ?? 0;
  if (attempts >= 1) {
    handleUnplayable(track, "The stream failed repeatedly.");
    return;
  }
  recoveryAttempts.set(track.id, attempts + 1);
  retryCurrent(true, audioEl.currentTime);
}

// Bind deck listeners exactly once for the lifetime of the app.
for (const deck of audioDecks) {
  deck.addEventListener("timeupdate", () => {
    if (deck !== audioEl) return;
    clearStallTimer();
    usePlayer.setState({ progressMs: deck.currentTime * 1000 });
    startEndFade(deck);
  });

  deck.addEventListener("loadedmetadata", () => {
    if (deck !== audioEl) return;
    if (Number.isFinite(deck.duration) && deck.duration > 0) {
      usePlayer.setState({ audioDuration: deck.duration * 1000 });
    }
    const pending = usePlayer.getState().pendingSeek;
    if (pending != null) {
      const max = deck.duration * 1000;
      deck.currentTime = Math.min(pending, max > 0 ? max : pending) / 1000;
      usePlayer.setState({ pendingSeek: null, progressMs: pending });
    }
  });

  deck.addEventListener("play", () => {
    if (deck !== audioEl) return;
    if (!usePlayer.getState().isPlaying) {
      usePlayer.setState({ isPlaying: true });
    }
  });

  deck.addEventListener("pause", () => {
    if (deck !== audioEl || deck.ended) return;
    // Pausing while buffering must not leave a stall timer armed — it would
    // silently resume playback via recoverPlayback -> retryCurrent.
    clearStallTimer();
    if (usePlayer.getState().isPlaying && !usePlayer.getState().resolving) {
      usePlayer.setState({ isPlaying: false });
    }
  });

  deck.addEventListener("ended", () => {
    if (deck !== audioEl) return;
    clearStallTimer();
    if (endFade && finishEndFade()) return;
    if (usePlayer.getState().repeat === "one") {
      deck.currentTime = 0;
      deck.play().catch(() => undefined);
      return;
    }
    usePlayer.getState().next();
  });

  deck.addEventListener("error", () => {
    console.warn("[audio deck error]", deck.error?.code, deck.error?.message, deck.src);
    if (deck !== audioEl) {
      if (endFade?.deck === deck) {
        cancelEndFade();
        return;
      }
      if (deck !== audioDecks[1 - activeDeck] || !preloaded) return;
      const failedId = preloaded.id;
      preloaded = null;
      preloadToken += 1;
      deck.removeAttribute("src");
      deck.load();
      invalidateResolvedStream(failedId);
      const latest = usePlayer.getState();
      const next = latest.queue[latest.queueIndex + 1];
      if (
        next?.id === failedId &&
        latest.isPlaying &&
        !preloadRecoveries.has(failedId)
      ) {
        preloadRecoveries.add(failedId);
        window.setTimeout(() => {
          const now = usePlayer.getState();
          if (
            now.current?.id !== failedId &&
            now.queue[now.queueIndex + 1]?.id === failedId
          ) {
            void preloadDeck(next, true);
          }
        }, 80);
      }
      return;
    }
    if (activeHls) return;
    recoverPlayback();
  });

  deck.addEventListener("waiting", () => {
    if (deck !== audioEl) return;
    startStallTimer();
  });

  // Seeking near the end must still preload the next track promptly.
  deck.addEventListener("timeupdate", () => {
    if (deck !== audioEl) return;
    const st = usePlayer.getState();
    const next = st.queue[st.queueIndex + 1];
    if (!next || !Number.isFinite(deck.duration) || deck.duration <= 0) return;
    if (deck.duration - deck.currentTime > 35) return;
    if (prefetchedTailFor === next.id) return;
    prefetchedTailFor = next.id;
    clearPrefetchTimer();
    prefetchNext();
  });

  deck.addEventListener("playing", () => {
    if (deck !== audioEl) return;
    clearStallTimer();
    playbackFailureStreak = 0;
  });
}

function updateMediaSession(track: Track | null, isPlaying: boolean) {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
  try {
    if (!track) {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = "none";
      return;
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album || (track.source === "radio" ? "Dholak Radio" : "Dholak"),
      artwork: track.coverUrl
        ? [{ src: track.coverUrl, sizes: "512x512", type: "image/jpeg" }]
        : [],
    });
    navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
  } catch {
    // Ignore unsupported mediaSession browsers
  }
}

let autoplayInflight: Promise<number> | null = null;
let lastRadioAttempt = 0;

/**
 * Fetch YouTube radio for the current seed and append it to the queue.
 * Returns the number of tracks added. Never replaces the user's queue.
 */
function extendQueueWithRelated(): Promise<number> {
  if (autoplayInflight) return autoplayInflight;
  lastRadioAttempt = Date.now();
  autoplayInflight = (async () => {
    const st = usePlayer.getState();
    const seed = st.current;
    if (!seed) return 0;
    try {
      const keys = useSettings.getState().getApiKeys();
      const region = useSettings.getState().region || "IE";
      const got = await relatedMusic(
        {
          id: seed.id,
          title: seed.title,
          artist: seed.artist,
          source: seed.source,
          durationMs: seed.durationMs,
        },
        DEFAULT_ACTIVE_SOURCES,
        keys,
        region,
      );

      // Re-read state after the await: the user may have queued something while
      // radio was loading, and that queue must not be overwritten.
      const latest = usePlayer.getState();
      if (latest.current?.id !== seed.id) return 0;
      const candidates: Track[] = got.map((dto) => ({
        ...dto,
        source: dto.source as Track["source"],
      }));
      const mixed = appendRadioTracks(latest.queue, candidates);

      if (mixed.added > 0) {
        usePlayer.setState({
          queue: mixed.queue,
          radio: true,
          radioExhausted: false,
        });
        // Buffer the first appended track immediately so the radio boundary
        // does not inherit the cold-start gap of the last user track.
        prefetchNext();
      }
      return mixed.added;
    } catch {
      return 0;
    } finally {
      autoplayInflight = null;
    }
  })();
  return autoplayInflight;
}

function maybeExtendQueue() {
  const { current, queue, queueIndex, queueLoading, radioExhausted } =
    usePlayer.getState();
  // A live station queue must never be replaced with song recommendations.
  if (!current || current.source === "radio" || queueLoading || radioExhausted)
    return;
  if (queue.length - queueIndex - 1 > 5) return;
  if (Date.now() - lastRadioAttempt < 30_000) return;
  void extendQueueWithRelated();
}

async function handleQueueEnd() {
  const st = usePlayer.getState();
  if (st.queueLoading) return;

  usePlayer.setState({
    queueLoading: true,
    radio: true,
    playbackError: null,
  });
  const added = await extendQueueWithRelated();
  const now = usePlayer.getState();

  const next = nextTrackAfterRadioAppend(now.queue, now.queueIndex, added);
  if (next) {
    useHistory.getState().recordPlay(next.track);
    usePlayer.setState({
      queueIndex: next.index,
      current: next.track,
      isPlaying: true,
      progressMs: 0,
      audioDuration: 0,
      queueLoading: false,
      radioExhausted: false,
    });
    return;
  }

  usePlayer.setState({
    queueLoading: false,
    isPlaying: false,
    radioExhausted: true,
    playbackError: "Couldn't find more songs to play. Retry or pick a track.",
  });
  useToast
    .getState()
    .showToast("Couldn't find more songs — retry or pick a track");
}

function pickShuffleIndex(queue: Track[], currentId: string | undefined): number {
  let candidates = queue
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => t.id !== currentId && !shuffledIds.has(t.id));

  if (candidates.length === 0) {
    shuffledIds.clear();
    candidates = queue
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => t.id !== currentId);
  }
  if (candidates.length === 0) {
    return Math.max(0, queue.findIndex((t) => t.id === currentId));
  }
  const chosen = candidates[Math.floor(Math.random() * candidates.length)];
  shuffledIds.add(chosen.t.id);
  return chosen.i;
}

async function advance(direction: 1 | -1) {
  // Any navigation supersedes a pending auto-skip from a failed track.
  skipToken += 1;
  const st = usePlayer.getState();
  const {
    queue,
    queueIndex,
    repeat,
    shuffle,
    current,
    progressMs,
  } = st;
  if (queue.length === 0) return;

  if (direction > 0 && current && progressMs > 1500 && progressMs < 15000) {
    useHistory.getState().recordSkip(current);
  }

  let idx: number;
  if (shuffle) {
    idx = pickShuffleIndex(queue, current?.id);
  } else {
    idx = queueIndex + direction;
  }

  if (direction > 0 && idx >= queue.length) {
    if (repeat === "all") {
      idx = 0;
    } else if (current?.source === "radio") {
      usePlayer.setState({ isPlaying: false, progressMs: 0 });
      return;
    } else {
      await handleQueueEnd();
      return;
    }
  }

  if (direction < 0 && idx < 0) {
    if (repeat === "all") {
      idx = queue.length - 1;
    } else {
      st.seek(0);
      return;
    }
  }

  const nextTrack = queue[idx];
  if (nextTrack) {
    useHistory.getState().recordPlay(nextTrack);
    usePlayer.setState({
      queueIndex: idx,
      current: nextTrack,
      isPlaying: true,
      progressMs: 0,
      audioDuration: 0,
      playbackError: null,
      radioExhausted: false,
    });
  }
}

export const usePlayer = create<PlayerState>((set, get) => ({
  queue: [],
  queueIndex: -1,
  current: null,
  isPlaying: false,
  resolving: false,
  queueLoading: false,
  streamSource: null,
  streamCodec: null,
  streamBitrate: null,
  playbackError: null,
  progressMs: 0,
  audioDuration: 0,
  pendingSeek: null,
  volume: 0.85,
  preMuteVolume: 0.85,
  shuffle: false,
  repeat: "off",
  sleepUntil: null,
  radio: false,
  radioExhausted: false,
  nowPlayingOpen: false,
  videoMode: false,

  playTrack: (track, queue) => {
    if (useSettings.getState().eqPreset !== "flat") {
      for (const d of audioDecks) d.crossOrigin = "anonymous";
      eq.attach(audioDecks);
      eq.resume();
    }
    useHistory.getState().recordPlay(track);
    shuffledIds.clear();
    const base = {
      isPlaying: true,
      progressMs: 0,
      audioDuration: 0,
      playbackError: null,
      queueLoading: false,
      radio: false,
      radioExhausted: false,
    };

    if (queue && queue.length > 0) {
      const idx = queue.findIndex((t) => t.id === track.id);
      const nextIndex = idx >= 0 ? idx : 0;
      const nextQueue = idx >= 0 ? queue : [track, ...queue];
      set({
        ...base,
        queue: nextQueue,
        queueIndex: nextIndex,
        current: nextQueue[nextIndex],
      });
    } else {
      const existing = get().queue;
      const idx = existing.findIndex((t) => t.id === track.id);
      if (idx >= 0) {
        set({
          ...base,
          queueIndex: idx,
          current: existing[idx],
        });
      } else {
        const nextQueue = [...existing, track];
        set({
          ...base,
          queue: nextQueue,
          queueIndex: nextQueue.length - 1,
          current: track,
        });
      }
    }
  },

  /** Insert right after the current track without interrupting playback. */
  playNext: (track) => {
    const { queue, queueIndex } = get();
    if (queueIndex < 0 || queue.length === 0) {
      get().playTrack(track, [track]);
      return;
    }
    const q = [...queue];
    const existingIdx = q.findIndex((t) => t.id === track.id);
    if (existingIdx >= 0 && existingIdx !== queueIndex) {
      q.splice(existingIdx, 1);
    }
    const at = Math.min(queueIndex + 1, q.length);
    q.splice(at, 0, track);
    set({ queue: q });
  },

  playLocal: (track, queue) => {
    get().playTrack(track, queue ?? [track]);
  },

  togglePlay: () => {
    if (useSettings.getState().eqPreset !== "flat") {
      for (const d of audioDecks) d.crossOrigin = "anonymous";
      eq.attach(audioDecks);
      eq.resume();
    }
    const st = get();
    if (!st.current) {
      if (st.queue.length > 0) {
        st.playAt(st.queueIndex >= 0 ? st.queueIndex : 0);
      }
      return;
    }

    if (st.videoMode) {
      // The YouTube stage owns playback while open. Starting the deck from the
      // bar/title controls returns to audio instead of layering two streams.
      set({ videoMode: false, playbackError: null });
      window.setTimeout(() => {
        const latest = get();
        if (!latest.isPlaying) latest.togglePlay();
      }, 90);
      return;
    }

    if (st.isPlaying) {
      set({ isPlaying: false });
      return;
    }

    set({ isPlaying: true, playbackError: null });
    if (!loadedSrc && !st.resolving) {
      activePlayToken += 1;
      set({ resolving: true });
      void loadCurrent(st.current, activePlayToken, false);
    } else if (loadedSrc && !st.resolving) {
      audioEl.play().catch(() => {
        set({
          isPlaying: false,
          playbackError: "Playback was blocked — press play to retry.",
        });
      });
    }
  },

  next: () => {
    void advance(1);
  },

  previous: () => {
    const { progressMs } = get();
    // Restart the track regardless of shuffle; shuffle only decides which
    // track "previous" picks once playback is near the start.
    if (progressMs > 3000) {
      get().seek(0);
      return;
    }
    void advance(-1);
  },

  playAt: (index) => {
    const { queue } = get();
    if (index < 0 || index >= queue.length) return;
    useHistory.getState().recordPlay(queue[index]);
    set({
      queueIndex: index,
      current: queue[index],
      isPlaying: true,
      progressMs: 0,
      audioDuration: 0,
      playbackError: null,
      radioExhausted: false,
    });
  },

  removeAt: (index) => {
    const { queue, queueIndex } = get();
    if (index < 0 || index >= queue.length) return;
    if (queue.length === 1) {
      set({
        queue: [],
        queueIndex: -1,
        current: null,
        isPlaying: false,
        radio: false,
        radioExhausted: false,
        playbackError: null,
      });
      return;
    }
    if (index === queueIndex) {
      const q = queue.filter((_, i) => i !== index);
      const nextIdx = Math.min(index, q.length - 1);
      set({
        queue: q,
        queueIndex: nextIdx,
        current: q[nextIdx],
        isPlaying: true,
        playbackError: null,
      });
      return;
    }
    const q = queue.filter((_, i) => i !== index);
    set({
      queue: q,
      queueIndex: index < queueIndex ? queueIndex - 1 : queueIndex,
    });
  },

  moveInQueue: (from, to) => {
    const { queue, queueIndex } = get();
    if (
      from === to ||
      from < 0 ||
      from >= queue.length ||
      to < 0 ||
      to >= queue.length
    )
      return;
    const q = [...queue];
    const [moved] = q.splice(from, 1);
    q.splice(to, 0, moved);
    let qi = queueIndex;
    if (from === queueIndex) qi = to;
    else if (from < queueIndex && to >= queueIndex) qi = queueIndex - 1;
    else if (from > queueIndex && to <= queueIndex) qi = queueIndex + 1;
    set({ queue: q, queueIndex: qi });
  },

  clearQueue: () => {
    const { current } = get();
    set({ queue: current ? [current] : [], queueIndex: current ? 0 : -1 });
  },

  seek: (ms) => {
    if (endFade) cancelEndFade();
    const clamped = Math.max(0, ms);
    set({ pendingSeek: clamped });
    if (audioEl.readyState >= 1) {
      const max = audioEl.duration * 1000;
      audioEl.currentTime = Math.min(clamped, max > 0 ? max : clamped) / 1000;
      set({ progressMs: clamped, pendingSeek: null });
    }
  },

  seekBy: (deltaMs) => {
    const { progressMs } = get();
    get().seek(progressMs + deltaMs);
  },

  setVolume: (v) =>
    set((s) => {
      const next = Math.min(1, Math.max(0, v));
      // Muting remembers the current level so unmuting restores it.
      if (next === 0 && s.volume > 0) {
        return { volume: next, preMuteVolume: s.volume };
      }
      return { volume: next };
    }),

  setProgress: (ms) => set({ progressMs: ms }),

  setRepeat: (m) => set({ repeat: m }),

  toggleShuffle: () =>
    set((s) => {
      if (!s.shuffle) shuffledIds.clear();
      return { shuffle: !s.shuffle };
    }),

  setSleepTimer: (minutes) =>
    set({
      sleepUntil: minutes == null ? null : Date.now() + minutes * 60_000,
    }),

  startRadio: async (track) => {
    const keys = useSettings.getState().getApiKeys();
    const region = useSettings.getState().region || "IE";
    let related: Track[] = [];
    try {
      const got = await relatedMusic(
        {
          id: track.id,
          title: track.title,
          artist: track.artist,
          source: track.source,
          durationMs: track.durationMs,
        },
        DEFAULT_ACTIVE_SOURCES,
        keys,
        region,
      );
      related = got.map((d) => ({
        ...d,
        source: d.source as Track["source"],
      }));
    } catch {
      related = [];
    }
    get().playTrack(track, [track, ...related]);
    set({ radio: true, radioExhausted: related.length === 0 });
    if (related.length === 0) {
      useToast.getState().showToast("No radio tracks found for this song");
    }
  },

  retryStream: () => {
    const st = get();
    if (!st.current) return;
    // Live stations are a direct reconnect, never the song-radio extension.
    if (st.current.source === "radio") {
      recoveryAttempts.delete(st.current.id);
      retryCurrent(true);
      return;
    }
    // At the end of the queue the failure is "no more songs", not a broken
    // stream — retry radio instead of replaying the track that just ended.
    if (st.queueIndex >= st.queue.length - 1) {
      set({ radioExhausted: false, playbackError: null, isPlaying: true });
      void handleQueueEnd();
      return;
    }
    recoveryAttempts.delete(st.current.id);
    retryCurrent(true, audioEl.currentTime);
  },

  setNowPlayingOpen: (open) => set({ nowPlayingOpen: open }),
  toggleNowPlaying: () => set((s) => ({ nowPlayingOpen: !s.nowPlayingOpen })),
  setVideoMode: (on) =>
    set((s) => ({
      videoMode: on && Boolean(s.current) && s.current?.source !== "radio",
    })),
}));

/** Call once from App on mount. Returns a cleanup fn. */
export function initAudioController() {
  const restored = restoreSession();
  if (restored) {
    usePlayer.setState({
      ...restored,
      current: restored.queue[restored.queueIndex] ?? null,
      isPlaying: false,
      resolving: false,
      streamSource: null,
      streamCodec: null,
      streamBitrate: null,
      playbackError: null,
      progressMs: 0,
      audioDuration: 0,
    });
  }
  // Wire OS hardware media keys (Windows 11 flyout, keyboard buttons, headsets)
  if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
    try {
      navigator.mediaSession.setActionHandler("play", () => {
        if (!usePlayer.getState().isPlaying) usePlayer.getState().togglePlay();
      });
      navigator.mediaSession.setActionHandler("pause", () => {
        if (usePlayer.getState().isPlaying) usePlayer.getState().togglePlay();
      });
      navigator.mediaSession.setActionHandler("previoustrack", () =>
        usePlayer.getState().previous(),
      );
      navigator.mediaSession.setActionHandler("nexttrack", () =>
        usePlayer.getState().next(),
      );
      navigator.mediaSession.setActionHandler("seekbackward", () =>
        usePlayer.getState().seekBy(-10_000),
      );
      navigator.mediaSession.setActionHandler("seekforward", () =>
        usePlayer.getState().seekBy(10_000),
      );
      navigator.mediaSession.setActionHandler("seekto", (details) => {
        if (details.seekTime != null) {
          usePlayer.getState().seek(details.seekTime * 1000);
        }
      });
    } catch {
      // Ignore unsupported handlers
    }
  }

  const unsubSettings = useSettings.subscribe((s, prev) => {
    if (s.adaptiveTheme !== prev.adaptiveTheme) {
      syncThemeFromCover(
        usePlayer.getState().current?.coverUrl,
        s.adaptiveTheme,
      );
    }
    if (s.normalizer !== prev.normalizer || s.eqPreset !== prev.eqPreset) {
      if (s.eqPreset !== "flat") {
        for (const d of audioDecks) d.crossOrigin = "anonymous";
        eq.attach(audioDecks);
        eq.resume();
      }
      eq.setPreset(s.eqPreset);
      eq.setSourceTrim(sourceTrim());
      applyEffectiveVolume();
    }
  });

  const unsub = usePlayer.subscribe((s, prev) => {
    if (s.current !== prev.current) {
      if (s.videoMode) usePlayer.setState({ videoMode: false });
      syncThemeFromCover(
        s.current?.coverUrl,
        useSettings.getState().adaptiveTheme,
      );
      updateMediaSession(s.current, s.isPlaying);
      clearStallTimer();

      if (seamlessSwitchId && s.current?.id === seamlessSwitchId) {
        seamlessSwitchId = null;
        // Never let a stale fade block the next crossfade from starting.
        if (endFade) cancelEndFade();
        if (s.current) schedulePrefetchNext(s.current);
        maybeExtendQueue();
        return;
      }

      if (endFade) cancelEndFade();

      if (!s.current) {
        activePlayToken += 1;
        destroyHls();
        for (const deck of audioDecks) {
          deck.pause();
          deck.removeAttribute("src");
          deck.load();
        }
        loadedSrc = null;
        clearIdleDeck();
        usePlayer.setState({
          audioDuration: 0,
          pendingSeek: null,
          resolving: false,
          streamSource: null,
          streamCodec: null,
          streamBitrate: null,
          queueLoading: false,
        });
        return;
      }

      const token = ++activePlayToken;
      destroyHls();
      usePlayer.setState({
        resolving: true,
        streamSource: null,
        streamCodec: null,
        streamBitrate: null,
        playbackError: null,
        progressMs: 0,
        audioDuration: 0,
      });

      if (swapToPreloaded(s.current, s.isPlaying)) return;

      clearIdleDeck();
      audioEl.pause();
      loadedSrc = null;
      audioEl.removeAttribute("src");
      audioEl.load();
      void loadCurrent(s.current, token, false);
      return;
    }

    if (s.isPlaying !== prev.isPlaying) {
      updateMediaSession(s.current, s.isPlaying);
      if (!s.isPlaying && endFade) cancelEndFade();
      if (s.isPlaying && loadedSrc && !s.resolving) {
        audioEl.play().catch(() => {
          usePlayer.setState({
            isPlaying: false,
            playbackError: "Playback was blocked — press play to retry.",
          });
        });
      } else if (!s.isPlaying) {
        audioEl.pause();
      }
    }

    if (s.volume !== prev.volume) {
      applyEffectiveVolume();
    }
  });

  let lastSessionSave = 0;
  const unsubSession = usePlayer.subscribe(() => {
    const now = Date.now();
    if (now - lastSessionSave > 2000) {
      lastSessionSave = now;
      saveSession(usePlayer.getState());
    }
  });
  const saveBeforeUnload = () => saveSession(usePlayer.getState());
  window.addEventListener("beforeunload", saveBeforeUnload);

  const sleepTimer = setInterval(() => {
    const { sleepUntil } = usePlayer.getState();
    if (sleepUntil != null && Date.now() >= sleepUntil) {
      usePlayer.setState({ sleepUntil: null, isPlaying: false });
      useToast.getState().showToast("Sleep timer ended — playback paused");
    }
  }, 2000);

  return () => {
    saveSession(usePlayer.getState());
    window.removeEventListener("beforeunload", saveBeforeUnload);
    unsubSession();
    unsub();
    unsubSettings();
    clearInterval(sleepTimer);
    clearStallTimer();
  };
}
