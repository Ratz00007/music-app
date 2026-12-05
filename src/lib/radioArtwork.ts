import { useEffect, useState } from "react";
import { radioArtwork } from "./api";

const MAX_CACHED_ARTWORK = 240;
const FAILURE_RETRY_MS = 10 * 60 * 1000;

const artworkCache = new Map<string, string>();
const inflightRequests = new Map<string, Promise<string | undefined>>();
const failedAt = new Map<string, number>();

function normalizeArtworkUrl(url?: string) {
  const trimmed = url?.trim();
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  return undefined;
}

function cacheKey(stationId: string, url: string) {
  return `${stationId}\u0000${url}`;
}

function trimCache() {
  while (artworkCache.size > MAX_CACHED_ARTWORK) {
    const oldest = artworkCache.keys().next().value;
    if (!oldest) break;
    artworkCache.delete(oldest);
  }
}

export function getCachedRadioArtwork(stationId: string, url?: string) {
  const normalized = normalizeArtworkUrl(url);
  if (!normalized) return undefined;
  return artworkCache.get(cacheKey(stationId, normalized));
}

/** Fetch through the Rust cache, coalescing cards that share a station. */
export function loadRadioArtwork(stationId: string, url?: string) {
  const normalized = normalizeArtworkUrl(url);
  if (!normalized) return Promise.resolve(undefined);
  const key = cacheKey(stationId, normalized);

  const cached = artworkCache.get(key);
  if (cached) return Promise.resolve(cached);

  const failed = failedAt.get(key);
  if (failed && Date.now() - failed < FAILURE_RETRY_MS) {
    return Promise.resolve(undefined);
  }
  if (failed) failedAt.delete(key);

  const existing = inflightRequests.get(key);
  if (existing) return existing;

  const request = radioArtwork(stationId, normalized)
    .then((dataUrl) => {
      if (!dataUrl.startsWith("data:image/")) {
        failedAt.set(key, Date.now());
        return undefined;
      }
      artworkCache.set(key, dataUrl);
      trimCache();
      failedAt.delete(key);
      return dataUrl;
    })
    .catch(() => {
      failedAt.set(key, Date.now());
      if (failedAt.size > 600) failedAt.clear();
      return undefined;
    })
    .finally(() => {
      inflightRequests.delete(key);
    });

  inflightRequests.set(key, request);
  return request;
}

/**
 * Lazy, cached artwork for one station. An empty URL means "not visible yet",
 * which leaves the card's generated gradient in place without a request.
 */
export function useRadioArtwork(stationId: string, url?: string) {
  const normalized = normalizeArtworkUrl(url);
  const key = normalized ? cacheKey(stationId, normalized) : undefined;
  const [src, setSrc] = useState<string | undefined>(() =>
    key ? artworkCache.get(key) : undefined,
  );

  useEffect(() => {
    if (!normalized) {
      setSrc(undefined);
      return;
    }
    const cached = artworkCache.get(key!);
    if (cached) {
      setSrc(cached);
      return;
    }

    let alive = true;
    setSrc(undefined);
    void loadRadioArtwork(stationId, normalized).then((artwork) => {
      if (alive) setSrc(artwork);
    });
    return () => {
      alive = false;
    };
  }, [stationId, normalized, key]);

  return src;
}
