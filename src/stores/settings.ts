import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ApiKeysDto } from "../lib/api";

/**
 * Real 5-band frequency shaping via a WebAudio biquad chain (100 Hz low shelf,
 * 300 Hz / 1 kHz / 3 kHz peaking, 10 kHz high shelf) plus a per-source loudness
 * trim. "flat" is a transparent pass-through; the others shape the tone and,
 * for the night modes, pull overall loudness down. See src/lib/eq.ts.
 */
export type EqPreset = "flat" | "bass" | "vocal" | "midnight" | "late-night";

export type ThemeMode = "light" | "dark";

/** Streaming quality: full = best available; saver caps at ~128 kbps. */
export type StreamQuality = "full" | "saver";

interface SettingsState {
  jamendoClientId: string;
  youtubeApiKey: string;
  pipedInstance: string;
  /** ISO country code for regional charts; default "IE" (Ireland), "" = Global. */
  region: string;
  /** Default active city chart ID on Home ("dublin", "new-york", "london", etc.) */
  cityId: string;
  /** 5-band EQ preset (real frequency shaping). */
  eqPreset: EqPreset;
  /** App theme. Dark is a full theme, not an inversion. */
  theme: ThemeMode;
  /** Per-source gain trims so sources sit closer together. */
  normalizer: boolean;
  /** Adaptive album-art accent theming */
  adaptiveTheme: boolean;
  /** Data-saver streaming quality cap. */
  streamQuality: StreamQuality;

  setKeys: (
    k: Partial<Pick<SettingsState, "jamendoClientId" | "youtubeApiKey" | "pipedInstance">>,
  ) => void;
  setRegion: (code: string) => void;
  setCityId: (id: string) => void;
  setEqPreset: (preset: EqPreset) => void;
  setTheme: (theme: ThemeMode) => void;
  setNormalizer: (on: boolean) => void;
  setAdaptiveTheme: (on: boolean) => void;
  setStreamQuality: (q: StreamQuality) => void;
  resetToDefaults: () => void;
  getApiKeys: () => ApiKeysDto;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set, get) => ({
      jamendoClientId: "",
      youtubeApiKey: "",
      pipedInstance: "",
      region: "IE",
      cityId: "dublin",
      eqPreset: "flat",
      theme: "light",
      normalizer: true,
      adaptiveTheme: true,
      streamQuality: "full",

      setKeys: (k) => set(k),
      setRegion: (code) => set({ region: code }),
      setCityId: (id) => set({ cityId: id }),
      setEqPreset: (eqPreset) => set({ eqPreset }),
      setTheme: (theme) => set({ theme }),
      setNormalizer: (normalizer) => set({ normalizer }),
    setStreamQuality: (streamQuality) => set({ streamQuality }),
      setAdaptiveTheme: (adaptiveTheme) => set({ adaptiveTheme }),
      resetToDefaults: () =>
        set({
          jamendoClientId: "",
          youtubeApiKey: "",
          pipedInstance: "",
          region: "IE",
          cityId: "dublin",
          eqPreset: "flat",
          theme: "light",
          normalizer: true,
          adaptiveTheme: true,
          streamQuality: "full",
        }),
      getApiKeys: () => {
        const s = get();
        return {
          jamendoClientId: s.jamendoClientId.trim() || undefined,
          youtubeApiKey: s.youtubeApiKey.trim() || undefined,
          pipedInstance: s.pipedInstance.trim() || undefined,
        };
      },
    }),
    { name: "musicapp-settings", version: 1, migrate: (s) => s as SettingsState },
  ),
);
