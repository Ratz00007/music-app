/**
 * Adaptive Album-Art Chameleon Theme Extractor (Phase 6)
 * Samples the current track's cover art on a tiny offscreen canvas, finds the
 * most vibrant hue, and smoothly shifts `--accent-h`, `--accent-s`, `--accent-l`.
 */

const DEFAULT_HSL = { h: 349, s: 100, l: 59 };
const HUE_CACHE_MAX = 200;
const hueCache = new Map<string, { h: number; s: number; l: number }>();

/** Bound the cache: drop the oldest inserted entries beyond HUE_CACHE_MAX. */
function trimHueCache() {
  if (hueCache.size <= HUE_CACHE_MAX) return;
  const excess = hueCache.size - HUE_CACHE_MAX;
  let i = 0;
  for (const key of hueCache.keys()) {
    hueCache.delete(key);
    if (++i >= excess) break;
  }
}

/** Keep accents readable on both themes: darker on light, brighter on dark. */
function themeAwareLightness(base: number): number {
  const dark = document.documentElement.dataset.theme === "dark";
  const target = dark ? base : base * 0.72;
  const floor = dark ? 52 : 36;
  const ceil = dark ? 70 : 54;
  return Math.min(ceil, Math.max(floor, target));
}

export function applyAccentHsl(h: number, s: number, l: number) {
  const root = document.documentElement;
  root.style.setProperty("--accent-h", String(Math.round(h)));
  root.style.setProperty("--accent-s", `${Math.round(s)}%`);
  root.style.setProperty("--accent-l", `${Math.round(l)}%`);
}

export function resetAccentTheme() {
  applyAccentHsl(DEFAULT_HSL.h, DEFAULT_HSL.s, DEFAULT_HSL.l);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h * 360, s * 100, l * 100];
}

export function syncThemeFromCover(coverUrl?: string, enabled = true) {
  if (!enabled || !coverUrl) {
    resetAccentTheme();
    return;
  }
  const cached = hueCache.get(coverUrl);
  if (cached) {
    applyAccentHsl(cached.h, cached.s, cached.l);
    return;
  }

  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    try {
      const size = 24;
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, size, size);
      const data = ctx.getImageData(0, 0, size, size).data;

      // Bucket hues into 12 sectors (30 deg each), weighted by saturation & mid-lightness
      const buckets = Array.from({ length: 12 }, () => ({
        weight: 0,
        hSum: 0,
        sSum: 0,
      }));

      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        if (a < 180) continue;
        const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
        // Skip near-black, near-white, and muddy grey pixels
        if (s < 22 || l < 14 || l > 88) continue;
        const idx = Math.floor(h / 30) % 12;
        const w = (s / 100) * (1 - Math.abs(l - 50) / 50);
        buckets[idx].weight += w;
        buckets[idx].hSum += h * w;
        buckets[idx].sSum += s * w;
      }

      let best = buckets[0];
      for (const b of buckets) {
        if (b.weight > best.weight) best = b;
      }

      if (best.weight > 0.2) {
        const h = best.hSum / best.weight;
        const s = Math.min(82, Math.max(58, best.sSum / best.weight));
        const l = themeAwareLightness(66);
        const result = { h, s, l };
        hueCache.set(coverUrl, result);
        trimHueCache();
        applyAccentHsl(h, s, l);
      } else {
        resetAccentTheme();
      }
    } catch {
      resetAccentTheme();
    }
  };
  img.onerror = () => {
    resetAccentTheme();
  };
  img.src = coverUrl;
}
