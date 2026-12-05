import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { clsx } from "clsx";
import { useSettings, type EqPreset } from "../stores/settings";
import { usePlayer } from "../stores/player";
import { useToast } from "../stores/toast";
import { installYtDlp, ytDlpStatus } from "../lib/api";
import { describeVia, formatStreamQuality } from "./TrackCard";
import { applyAccentHsl, resetAccentTheme } from "../lib/theme";

const EQ_OPTIONS: { id: EqPreset; label: string }[] = [
  { id: "flat", label: "Flat" },
  { id: "bass", label: "Bass Boost" },
  { id: "vocal", label: "Vocal" },
  { id: "midnight", label: "Midnight" },
  { id: "late-night", label: "Late Night" },
];

const DEFAULT_ACCENT = { h: 349, s: 100, l: 59 };

function hexToHsl(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [DEFAULT_ACCENT.h, DEFAULT_ACCENT.s, DEFAULT_ACCENT.l];
  const v = parseInt(m[1], 16);
  const r = ((v >> 16) & 255) / 255;
  const g = ((v >> 8) & 255) / 255;
  const b = (v & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l * 100];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s * 100, l * 100];
}

function hslToHex(h: number, s: number, l: number): string {
  const sat = Math.max(0, Math.min(1, s / 100));
  const lig = Math.max(0, Math.min(1, l / 100));
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const a = sat * Math.min(lig, 1 - lig);
    const c = lig - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
    return Math.round(255 * c)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function readAccentHex(): string {
  const root = document.documentElement;
  const h = parseFloat(root.style.getPropertyValue("--accent-h"));
  const s = parseFloat(root.style.getPropertyValue("--accent-s"));
  const l = parseFloat(root.style.getPropertyValue("--accent-l"));
  if (!Number.isFinite(h) || !Number.isFinite(s) || !Number.isFinite(l)) {
    return hslToHex(DEFAULT_ACCENT.h, DEFAULT_ACCENT.s, DEFAULT_ACCENT.l);
  }
  return hslToHex(h, s, l);
}

export function SettingsModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const {
    jamendoClientId,
    youtubeApiKey,
    pipedInstance,
    eqPreset,
    normalizer,
    adaptiveTheme,
    theme,
    streamQuality,
    setKeys,
    setEqPreset,
    setNormalizer,
    setAdaptiveTheme,
    setTheme,
    setStreamQuality,
    resetToDefaults,
  } = useSettings();
  const streamCodec = usePlayer((s) => s.streamCodec);
  const streamBitrate = usePlayer((s) => s.streamBitrate);
  const streamSource = usePlayer((s) => s.streamSource);
  const current = usePlayer((s) => s.current);
  const showToast = useToast((s) => s.showToast);

  const [jamendo, setJamendo] = useState(jamendoClientId);
  const [youtube, setYoutube] = useState(youtubeApiKey);
  const [piped, setPiped] = useState(pipedInstance);
  const [ytStatus, setYtStatus] = useState("");
  const [installing, setInstalling] = useState(false);
  const [filter, setFilter] = useState("");
  const [accentHex, setAccentHex] = useState("#f24b8f");

  useEffect(() => {
    if (open) {
      setJamendo(jamendoClientId);
      setYoutube(youtubeApiKey);
      setPiped(pipedInstance);
      setAccentHex(readAccentHex());
      ytDlpStatus()
        .then(setYtStatus)
        .catch(() => setYtStatus("unknown"));
    } else {
      setFilter("");
    }
  }, [open, jamendoClientId, youtubeApiKey, pipedInstance]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const q = filter.trim().toLowerCase();
  const show = (...labels: string[]) =>
    !q || labels.join(" ").toLowerCase().includes(q);

  const save = () => {
    setKeys({
      jamendoClientId: jamendo.trim(),
      youtubeApiKey: youtube.trim(),
      pipedInstance: piped.trim(),
    });
    showToast("Settings saved");
    onClose();
  };

  const handleInstallYtDlp = async () => {
    setInstalling(true);
    try {
      const msg = await installYtDlp();
      setYtStatus("installed");
      showToast(msg);
    } catch (e) {
      setYtStatus("error");
      showToast(`yt-dlp install error: ${String(e)}`);
    } finally {
      setInstalling(false);
    }
  };

  const pickAccent = (hex: string) => {
    setAccentHex(hex);
    const [h, s, l] = hexToHsl(hex);
    applyAccentHsl(h, s, l);
    if (adaptiveTheme) setAdaptiveTheme(false);
    showToast("Custom accent applied");
  };

  const useAutoAccent = () => {
    resetAccentTheme();
    setAdaptiveTheme(true);
    setAccentHex(readAccentHex());
    showToast("Adaptive album-art accent restored");
  };

  const resetAll = () => {
    resetToDefaults();
    setJamendo("");
    setYoutube("");
    setPiped("");
    resetAccentTheme();
    setAdaptiveTheme(true);
    setAccentHex(hslToHex(DEFAULT_ACCENT.h, DEFAULT_ACCENT.s, DEFAULT_ACCENT.l));
    showToast("Settings reset to defaults");
  };

  const exportBackup = () => {
    const data: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("musicapp-")) {
        data[key] = localStorage.getItem(key) ?? "";
      }
    }
    const payload = JSON.stringify(
      { version: 1, exportedAt: Date.now(), data },
      null,
      2,
    );
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `dholak-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Backup exported");
  };

  const importBackup = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { data?: Record<string, string> };
      const data = parsed.data ?? (parsed as unknown as Record<string, string>);
      let restored = 0;
      for (const [key, value] of Object.entries(data)) {
        if (key.startsWith("musicapp-") && typeof value === "string") {
          localStorage.setItem(key, value);
          restored += 1;
        }
      }
      showToast(
        restored > 0
          ? `Backup imported (${restored} stores) — reloading`
          : "No Dholak data found in that file",
      );
      if (restored > 0) window.setTimeout(() => window.location.reload(), 900);
    } catch (e) {
      showToast(`Import failed: ${String(e)}`);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm"
            onClick={onClose}
          />
          <motion.div
            initial={{ opacity: 0, y: -12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 400, damping: 32 }}
            className="glass fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[560px] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl p-6 shadow-2xl"
          >
            {/* Sticky header: title + search + reset + accent picker */}
            <div className="shrink-0 border-b border-white/8 pb-4">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-surface-90">
                  Settings & Audio Engine
                </h2>
                <button
                  onClick={onClose}
                  className="grid size-7 place-items-center rounded-lg text-surface-50 transition-colors hover:bg-white/5 hover:text-surface-90"
                  title="Close"
                  aria-label="Close settings"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="size-4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  >
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </div>

              <div className="mt-3 flex items-center gap-2">
                <input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Search settings…"
                  aria-label="Search settings"
                  className="h-9 min-w-0 flex-1 rounded-xl bg-white/5 px-3 text-[13px] text-surface-90 outline-none transition-colors focus:bg-white/[0.08] placeholder:text-surface-35"
                />
                <button
                  onClick={resetAll}
                  className="shrink-0 rounded-full bg-white/[0.04] px-3 py-1.5 text-[12px] font-semibold text-surface-50 transition-colors hover:bg-white/[0.08] hover:text-surface-90"
                >
                  Reset defaults
                </button>
              </div>

              <div className="mt-2.5 flex items-center gap-2">
                <input
                  type="color"
                  value={accentHex}
                  onChange={(e) => pickAccent(e.target.value)}
                  aria-label="Custom accent colour"
                  title="Custom accent colour"
                  className="h-8 w-10 cursor-pointer rounded-lg border border-white/10 bg-transparent"
                />
                <div className="text-[11.5px] leading-tight text-surface-35">
                  Custom accent
                  <br />
                  (disables adaptive)
                </div>
                <button
                  onClick={useAutoAccent}
                  className="ml-auto shrink-0 rounded-full bg-white/[0.04] px-3 py-1.5 text-[12px] font-semibold text-surface-50 transition-colors hover:bg-white/[0.08] hover:text-surface-90"
                >
                  Auto (album art)
                </button>
              </div>
            </div>

            {/* Scrollable sections */}
            <div className="min-h-0 flex-1 overflow-y-auto pr-1">
              <p className="mt-3 text-[12.5px] text-surface-50">
                Apple Music Charts, YouTube Music, Deezer, Audius, Internet
                Archive, and Dholak’s worldwide live radio directory work
                out-of-the-box with zero keys.
              </p>

              {show(
                "audio truth",
                "now playing",
                "codec",
                "bitrate",
                "quality",
                "resolver path",
                "theme",
                "light",
                "dark",
              ) && (
                <section className="mt-4">
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-surface-35">
                    Audio Truth
                  </h3>
                  <div className="mt-2 rounded-xl border border-white/8 bg-white/[0.02] p-3.5">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
                      Audio Truth
                    </div>
                    <div className="mt-2 text-[12.5px] text-surface-90">
                      {current && streamSource
                        ? `Now playing: ${formatStreamQuality(streamCodec, streamBitrate, streamSource) ?? "audio of unknown quality"} — via ${describeVia(streamSource)}.`
                        : "Play a track to see its verified codec, bitrate and resolver path here."}
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-surface-35">
                      YouTube sources are lossy, typically 128–160 kbps. This
                      app shows the real numbers and never labels lossy audio
                      lossless.
                    </p>
                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/5 pt-3">
                      <div>
                        <div className="text-[12.5px] font-medium text-surface-90">
                          Theme
                        </div>
                        <div className="text-[11.5px] text-surface-35">
                          Full dark theme, not an inversion filter.
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {(["light", "dark"] as const).map((t) => (
                          <button
                            key={t}
                            onClick={() => setTheme(t)}
                            aria-pressed={theme === t}
                            className={clsx(
                              "rounded-lg px-2.5 py-1 text-[11.5px] font-medium capitalize transition-colors",
                              theme === t
                                ? "bg-[var(--accent)] font-semibold text-ink-950"
                                : "bg-white/[0.04] text-surface-50 hover:text-surface-90",
                            )}
                          >
                            {t}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </section>
              )}

              {show(
                "sound",
                "theme",
                "equalizer",
                "eq",
                "loudness",
                "normalization",
                "bass",
                "vocal",
                "midnight",
                "late night",
                "streaming quality",
                "data saver",
              ) && (
                <section className="mt-4">
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-surface-35">
                    Sound & Theme
                  </h3>
                  <div className="mt-2 rounded-xl border border-white/8 bg-white/[0.02] p-3.5">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
                      Sound & Theme
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-[12.5px] font-medium text-surface-90">
                          Adaptive Chameleon Album-Art Theme
                        </div>
                        <div className="text-[11.5px] text-surface-35">
                          Morphs the app's accent glow to match the active
                          track's artwork.
                        </div>
                      </div>
                      <button
                        onClick={() => setAdaptiveTheme(!adaptiveTheme)}
                        aria-pressed={adaptiveTheme}
                        className={clsx(
                          "rounded-full px-3 py-1 text-[11.5px] font-semibold transition-colors",
                          adaptiveTheme
                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "bg-white/5 text-surface-50",
                        )}
                      >
                        {adaptiveTheme ? "Enabled" : "Off"}
                      </button>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/5 pt-3">
                      <div>
                        <div className="text-[12.5px] font-medium text-surface-90">
                          Cross-Source Loudness Normalization
                        </div>
                        <div className="text-[11.5px] text-surface-35">
                          Small per-source gain trims, so quiet uploads and
                          loud masters sit closer together.
                        </div>
                      </div>
                      <button
                        onClick={() => setNormalizer(!normalizer)}
                        aria-pressed={normalizer}
                        className={clsx(
                          "rounded-full px-3 py-1 text-[11.5px] font-semibold transition-colors",
                          normalizer
                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "bg-white/5 text-surface-50",
                        )}
                      >
                        {normalizer ? "Enabled" : "Off"}
                      </button>
                    </div>

                    <div className="mt-3 border-t border-white/5 pt-3">
                      <div className="text-[12.5px] font-medium text-surface-90">
                        Loudness Profile
                      </div>
                      <div className="text-[11.5px] text-surface-35">
                        A real 5-band graphic EQ (100 Hz / 300 Hz / 1 kHz /
                        3 kHz / 10 kHz) with a loudness trim.
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {EQ_OPTIONS.map((p) => (
                          <button
                            key={p.id}
                            onClick={() => setEqPreset(p.id)}
                            aria-pressed={eqPreset === p.id}
                            className={clsx(
                              "rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                              eqPreset === p.id
                                ? "bg-[var(--accent)] font-semibold text-ink-950"
                                : "bg-white/[0.04] text-surface-50 hover:text-surface-90",
                            )}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="mt-3 border-t border-white/5 pt-3">
                      <div className="text-[12.5px] font-medium text-surface-90">
                        Streaming Quality
                      </div>
                      <div className="text-[11.5px] text-surface-35">
                        Best available pulls the highest-bitrate stream; Data
                        saver caps audio at ~128 kbps.
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {(
                          [
                            { id: "full", label: "Best available" },
                            { id: "saver", label: "Data saver" },
                          ] as const
                        ).map((q) => (
                          <button
                            key={q.id}
                            onClick={() => setStreamQuality(q.id)}
                            aria-pressed={streamQuality === q.id}
                            className={clsx(
                              "rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                              streamQuality === q.id
                                ? "bg-[var(--accent)] font-semibold text-ink-950"
                                : "bg-white/[0.04] text-surface-50 hover:text-surface-90",
                            )}
                          >
                            {q.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </section>
              )}

              {show("resolver", "yt-dlp", "full-track", "full length") && (
                <section className="mt-4">
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-surface-35">
                    Resolver
                  </h3>
                  <div className="mt-2 rounded-xl border border-white/5 bg-white/[0.02] p-3">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-[12.5px] font-medium text-surface-90">
                          Full-Track Audio Resolver (yt-dlp)
                        </div>
                        <div className="mt-0.5 text-[11.5px] text-surface-35">
                          Resolves full-length streams for Apple Music Charts,
                          Deezer, and YouTube Music tracks. Streams stay lossy
                          (typically 128–160 kbps) — yt-dlp does not make them
                          lossless.
                        </div>
                      </div>
                      <button
                        onClick={handleInstallYtDlp}
                        disabled={installing || ytStatus === "installed"}
                        className="shrink-0 rounded-full bg-[var(--accent-soft)] px-3.5 py-1.5 text-[12px] font-semibold text-[var(--accent)] transition-colors hover:bg-[var(--accent-faint)] disabled:opacity-60"
                      >
                        {installing
                          ? "Installing…"
                          : ytStatus === "installed"
                            ? "Ready ✓"
                            : "Install"}
                      </button>
                    </div>
                  </div>
                </section>
              )}

              {show(
                "sources",
                "api keys",
                "api",
                "jamendo",
                "youtube",
                "piped",
                "client id",
                "instance",
              ) && (
                <section className="mt-4">
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-surface-35">
                    Sources & API Keys
                  </h3>
                  <div className="mt-2 space-y-4">
                    <div>
                      <label className="text-[12.5px] font-medium text-surface-90">
                        Jamendo client ID (optional)
                      </label>
                      <p className="mt-0.5 text-[11.5px] text-surface-35">
                        Free key from dev.jamendo.com — unlocks indie
                        royalty-free MP3 streams.
                      </p>
                      <input
                        value={jamendo}
                        onChange={(e) => setJamendo(e.target.value)}
                        placeholder="e.g. 4f9b2c1d0e3a8b7c6d5e4f3a2b1c0d"
                        spellCheck={false}
                        className="mt-2 h-10 w-full rounded-xl bg-white/5 px-3 text-[13px] text-surface-90 outline-none transition-colors focus:bg-white/[0.08] placeholder:text-surface-35"
                      />
                    </div>

                    <div>
                      <label className="text-[12.5px] font-medium text-surface-90">
                        YouTube API key (legacy, optional)
                      </label>
                      <p className="mt-0.5 text-[11.5px] text-surface-35">
                        Not required — search uses keyless YouTube Music and
                        youtube.com. Kept only for compatibility.
                      </p>
                      <input
                        value={youtube}
                        onChange={(e) => setYoutube(e.target.value)}
                        placeholder="e.g. AIzaSy…"
                        spellCheck={false}
                        className="mt-2 h-10 w-full rounded-xl bg-white/5 px-3 text-[13px] text-surface-90 outline-none transition-colors focus:bg-white/[0.08] placeholder:text-surface-35"
                      />
                    </div>

                    <div>
                      <label className="text-[12.5px] font-medium text-surface-90">
                        Custom Piped instance (optional)
                      </label>
                      <p className="mt-0.5 text-[11.5px] text-surface-35">
                        Optional custom Piped API URL for stream resolution.
                      </p>
                      <input
                        value={piped}
                        onChange={(e) => setPiped(e.target.value)}
                        placeholder="e.g. https://pipedapi.kavin.rocks"
                        spellCheck={false}
                        className="mt-2 h-10 w-full rounded-xl bg-white/5 px-3 text-[13px] text-surface-90 outline-none transition-colors focus:bg-white/[0.08] placeholder:text-surface-35"
                      />
                    </div>
                  </div>
                </section>
              )}

              {show(
                "data",
                "backup",
                "export",
                "import",
                "restore",
                "favorites",
                "playlists",
                "history",
              ) && (
                <section className="mt-4">
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-surface-35">
                    Data & Backup
                  </h3>
                  <div className="mt-2 rounded-xl border border-white/8 bg-white/[0.02] p-3.5">
                    <div className="text-[12.5px] font-medium text-surface-90">
                      Export or restore your library
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-surface-35">
                      Saves favorites, playlists, history and settings to a
                      JSON file you can keep or import later.
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button
                        onClick={exportBackup}
                        className="rounded-full bg-[var(--accent-soft)] px-3.5 py-1.5 text-[12px] font-semibold text-[var(--accent)] transition-colors hover:bg-[var(--accent-faint)]"
                      >
                        Export backup
                      </button>
                      <label className="cursor-pointer rounded-full bg-white/[0.04] px-3.5 py-1.5 text-[12px] font-semibold text-surface-50 transition-colors hover:bg-white/[0.08] hover:text-surface-90">
                        Import backup
                        <input
                          type="file"
                          accept="application/json,.json"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void importBackup(f);
                            e.target.value = "";
                          }}
                        />
                      </label>
                    </div>
                  </div>
                </section>
              )}

              <div className="mt-6 flex items-center justify-end gap-3 pb-1">
                <button
                  onClick={onClose}
                  className="rounded-full px-4 py-2 text-[13px] font-medium text-surface-50 transition-colors hover:bg-white/5 hover:text-surface-90"
                >
                  Cancel
                </button>
                <button
                  onClick={save}
                  className="rounded-full bg-surface-90 px-5 py-2 text-[13px] font-semibold text-ink-950 transition-transform hover:scale-[1.03]"
                >
                  Save
                </button>
              </div>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
