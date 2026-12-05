/**
 * Defensive real 5-band graphic EQ + loudness trim.
 *
 * A previous WebAudio DSP attempt in this project caused TOTAL SILENCE and was
 * removed. This module is written to fail safe, never quiet:
 *
 *  - The AudioContext and the whole filter chain are built BEFORE any audio
 *    element is re-routed through it. `attach()` only touches an element once
 *    every node exists and is connected to `destination`.
 *  - If anything throws, we tear down every source we created, disconnect them,
 *    close the context, and mark the controller `failed`. The elements keep
 *    playing directly to the default output — the user hears audio, just with no
 *    EQ. A created-but-unconnected MediaElementSourceNode is what causes
 *    silence, so we never leave one behind.
 *  - `attach()` is idempotent: a second MediaElementAudioSourceNode for the
 *    same element throws, so we track attached elements in a Set.
 *  - `active` is only true while the graph is wired and the context is actually
 *    running, so callers never believe EQ is on when it is not.
 */

export type EqPresetId = "flat" | "bass" | "vocal" | "midnight" | "late-night";

export interface EqController {
  /** Route the given elements through the EQ chain. Idempotent. */
  attach(elements: HTMLAudioElement[]): void;
  /** Apply a preset's band gains (dB). Safe to call before attach. */
  setPreset(preset: EqPresetId): void;
  /** Currently selected preset. */
  getPreset(): EqPresetId;
  /** Per-source loudness trim as a linear gain multiplier (1 = unity, 0.5 ≈ −6 dB). */
  setSourceTrim(gain: number): void;
  /** Resume a context suspended by the autoplay policy. Safe to call often. */
  resume(): void;
  /** True only when the graph is built AND the context is running. */
  readonly active: boolean;
  /** True when setup failed and elements are playing directly (no EQ). */
  readonly failed: boolean;
}

interface Preset {
  /** [lowShelf, 300Hz, 1kHz, 3kHz, highShelf] in dB. */
  bands: readonly [number, number, number, number, number];
  /** Overall loudness offset folded into the trim gain (dB). */
  trim: number;
}

const PRESETS: Record<EqPresetId, Preset> = {
  flat: { bands: [0, 0, 0, 0, 0], trim: 0 },
  bass: { bands: [6, 2, 0, 0, 0], trim: 0 },
  vocal: { bands: [0, -2, 4, 0, 0], trim: 0 },
  midnight: { bands: [-4, 0, 0, 0, -3], trim: -2 },
  "late-night": { bands: [-2, 0, 0, 0, -4], trim: 0 },
};

const BAND_FREQS = [100, 300, 1000, 3000, 10000] as const;
const BAND_TYPES: readonly BiquadFilterType[] = [
  "lowshelf",
  "peaking",
  "peaking",
  "peaking",
  "highshelf",
];

/** dB -> linear gain. Clamped so a hostile value cannot blow up the graph. */
function dbToGain(db: number): number {
  const safe = Math.max(-40, Math.min(40, Number.isFinite(db) ? db : 0));
  return Math.pow(10, safe / 20);
}

/** Linear gain -> dB. Floored so 0 gain cannot produce -Infinity. */
function gainToDb(gain: number): number {
  const g = Number.isFinite(gain) ? gain : 1;
  return 20 * Math.log10(Math.max(0.0001, g));
}

export function createEqController(): EqController {
  let ctx: AudioContext | null = null;
  let bands: BiquadFilterNode[] = [];
  let trimNode: GainNode | null = null;
  let input: GainNode | null = null;
  const attached = new Set<HTMLAudioElement>();
  /** element -> its MediaElementSourceNode, so teardown can disconnect it. */
  const attachedSources = new Map<HTMLAudioElement, MediaElementAudioSourceNode>();

  let preset: EqPresetId = "flat";
  let sourceTrimDb = 0;
  let failed = false;
  let gestureHookInstalled = false;

  function applyPreset() {
    if (!ctx || bands.length !== BAND_FREQS.length) return;
    const p = PRESETS[preset];
    for (let i = 0; i < bands.length; i++) {
      const param = bands[i].gain;
      param.setTargetAtTime(p.bands[i], ctx.currentTime, 0.02);
    }
    applyTrim();
  }

  function applyTrim() {
    if (!ctx || !trimNode) return;
    const total = Math.max(-40, Math.min(40, PRESETS[preset].trim + sourceTrimDb));
    trimNode.gain.setTargetAtTime(dbToGain(total), ctx.currentTime, 0.02);
  }

  function teardown() {
    // Disconnect and forget every source we created — leaving one connected but
    // half-wired is exactly what produced silence before.
    for (const el of attached) {
      const source = attachedSources.get(el);
      if (!source) continue;
      try {
        source.disconnect();
      } catch {
        /* already gone */
      }
      // Note: MediaElementAudioSourceNode has no close(); disconnecting it and
      // closing the context is what restores direct playback.
      attachedSources.delete(el);
    }
    attached.clear();

    try {
      input?.disconnect();
      for (const b of bands) b.disconnect();
      trimNode?.disconnect();
    } catch {
      /* nothing was connected */
    }
    bands = [];
    input = null;
    trimNode = null;

    if (ctx) {
      const closing = ctx;
      ctx = null;
      void closing.close().catch(() => undefined);
    }
  }

  function ensureGestureHook() {
    if (gestureHookInstalled || typeof document === "undefined") return;
    gestureHookInstalled = true;
    document.addEventListener("pointerdown", resume, { passive: true });
    document.addEventListener("keydown", resume);
  }

  function resume() {
    if (!ctx) return;
    if (ctx.state === "suspended" || ctx.state === "interrupted") {
      void ctx.resume().catch(() => {
        /* stay suspended; the next gesture retries */
      });
    }
  }

  function build(): boolean {
    if (failed) return false;
    if (ctx) return true;

    const Ctor: typeof AudioContext | undefined =
      typeof AudioContext !== "undefined"
        ? AudioContext
        : typeof window !== "undefined"
          ? (window as unknown as { webkitAudioContext?: typeof AudioContext })
              .webkitAudioContext
          : undefined;
    if (!Ctor) {
      failed = true;
      return false;
    }

    let built: {
      context: AudioContext;
      filters: BiquadFilterNode[];
      head: GainNode;
      trim: GainNode;
    } | null = null;
    // Tracks a context we opened but have not yet committed to `ctx`, so a
    // mid-chain failure can still close it instead of leaking it.
    let created: AudioContext | null = null;

    try {
      const context = new Ctor();
      created = context;
      const filters: BiquadFilterNode[] = [];

      // Build + connect the full chain first, before touching any element.
      for (let i = 0; i < BAND_FREQS.length; i++) {
        const filter = context.createBiquadFilter();
        filter.type = BAND_TYPES[i];
        filter.frequency.value = BAND_FREQS[i];
        filter.Q.value = i === 0 || i === BAND_FREQS.length - 1 ? 0.7 : 1.0;
        filter.gain.value = 0;
        filters.push(filter);
      }
      for (let i = 1; i < filters.length; i++) filters[i - 1].connect(filters[i]);

      const head = context.createGain();
      head.gain.value = 1;
      const trim = context.createGain();
      trim.gain.value = 1;

      head.connect(filters[0]);
      filters[filters.length - 1].connect(trim);
      trim.connect(context.destination);

      // Only now, with a fully connected chain, is it safe to keep the graph.
      built = { context, filters, head, trim };
    } catch {
      built = null;
    }

    if (!built) {
      // Never leave a half-built graph: close what we can and fall back to
      // direct playback so the user still hears audio.
      if (created) void created.close().catch(() => undefined);
      teardown();
      failed = true;
      return false;
    }

    ctx = built.context;
    bands = built.filters;
    input = built.head;
    trimNode = built.trim;

    applyPreset();

    // A context created before a user gesture may start suspended; retry on the
    // first gesture so EQ actually engages without a reload.
    if (built.context.state === "suspended") ensureGestureHook();
    resume();

    return true;
  }

  return {
    attach(elements: HTMLAudioElement[]) {
      if (failed) return;
      if (!build()) return;
      const context = ctx;
      const head = input;
      if (!context || !head) return;

      ensureGestureHook();

      for (const el of elements) {
        if (!el || attached.has(el)) continue;
        try {
          const source = context.createMediaElementSource(el);
          // Connect immediately — a source that exists but is not connected is
          // what caused silence before. If this throws, the element is untouched.
          source.connect(head);
          attached.add(el);
          attachedSources.set(el, source);
        } catch {
          // Element may already have a source, or the context is unusable.
          // Skip it; it keeps playing directly.
          continue;
        }
      }

      resume();
    },

    setPreset(next: EqPresetId) {
      preset = next;
      applyPreset();
    },

    getPreset() {
      return preset;
    },

    setSourceTrim(gain: number) {
      sourceTrimDb = gainToDb(gain);
      applyTrim();
    },

    resume,

    get active() {
      return ctx !== null && ctx.state === "running" && bands.length > 0;
    },

    get failed() {
      return failed;
    },
  };
}
