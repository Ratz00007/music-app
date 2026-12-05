import { convertFileSrc } from "@tauri-apps/api/core";
import {
  DATA_SAVER_MAX_BITRATE,
  resolveAlternativeStream,
  resolveCatalogStream,
  resolveYouTubeStream,
} from "../../lib/api";
import type { Track } from "./types";
import { useSettings } from "../settings";
import { useLibrary } from "../library";

/** URL and the quality facts that the resolver actually reported. */
export interface StreamMeta {
  url: string;
  via: string;
  mimeType?: string;
  bitrate?: number | null;
}

/** In-flight resolutions are shared by cards, prefetch, and playback. */
const inflight = new Map<string, Promise<StreamMeta | undefined>>();
const streamCache = new Map<string, StreamMeta & { at: number }>();
const CACHE_TTL_MS = 40 * 60 * 1000;
const PROXY_CACHE_TTL_MS = 90 * 60 * 1000;

export function invalidateResolvedStream(trackId: string): void {
  streamCache.delete(trackId);
}

function cacheMaxAgeMs(via: string): number {
  return via === "proxy" ? PROXY_CACHE_TTL_MS : CACHE_TTL_MS;
}

export function canResolveOrPlay(track: Track): boolean {
  return Boolean(
    track.streamUrl ||
      track.source === "youtube" ||
      track.source === "apple" ||
      track.source === "itunes" ||
      track.source === "deezer" ||
      track.source === "local",
  );
}

export function canPreload(track: Track): boolean {
  return !track.hls && track.source !== "radio" && canResolveOrPlay(track);
}

export async function resolveTrackStream(
  track: Track,
): Promise<string | undefined> {
  const details = await resolveTrackStreamMeta(track);
  return details?.url;
}

/** Short codec name from a MIME type, or null when unknown. Never guessed. */
export function codecOf(mime?: string | null): string | null {
  const value = (mime || "").toLowerCase();
  if (!value) return null;
  if (value.includes("mp4a") || value.includes("/mp4")) return "AAC";
  if (value.includes("opus")) return "Opus";
  if (value.includes("mpeg") || value.includes("mp3")) return "MP3";
  if (value.includes("flac")) return "FLAC";
  if (value.includes("wav")) return "WAV";
  if (value.includes("ogg")) return "Ogg";
  if (value.includes("webm")) return "WebM";
  return null;
}

export async function resolveTrackStreamMeta(
  track: Track,
  force = false,
): Promise<StreamMeta | undefined> {
  if (track.source === "local") {
    if (!track.streamUrl) return undefined;
    return { url: convertFileSrc(track.streamUrl), via: "local" };
  }

  // Offline download cache fallback: if the track is saved locally in downloads, play local file!
  const downloads = useLibrary.getState().downloads;
  const localMatch = downloads.find(
    (d) =>
      (d.trackId && d.trackId === track.id) ||
      (d.title.trim().toLowerCase() === track.title.trim().toLowerCase() &&
        d.artist.trim().toLowerCase() === track.artist.trim().toLowerCase()),
  );
  if (localMatch?.path) {
    return {
      url: convertFileSrc(localMatch.path),
      via: "offline",
      mimeType: localMatch.format ? `audio/${localMatch.format}` : "audio/mpeg",
    };
  }

  if (force) streamCache.delete(track.id);
  const saverCap =
    useSettings.getState().streamQuality === "saver"
      ? DATA_SAVER_MAX_BITRATE
      : undefined;
  const cached = streamCache.get(track.id);
  if (saverCap != null && cached && (cached.bitrate ?? Infinity) > saverCap) {
    streamCache.delete(track.id);
  }
  const fresh = streamCache.get(track.id);
  if (fresh && Date.now() - fresh.at < cacheMaxAgeMs(fresh.via)) {
    return {
      url: fresh.url,
      via: fresh.via,
      mimeType: fresh.mimeType,
      bitrate: fresh.bitrate,
    };
  }

  if (
    (track.source === "audius" ||
      track.source === "jamendo" ||
      track.source === "archive") &&
    track.streamUrl
  ) {
    return { url: track.streamUrl, via: "direct" };
  }

  const existing = inflight.get(track.id);
  if (existing) return existing;

  const { pipedInstance, region } = useSettings.getState();
  const regionCode = region || "IE";
  const request = (async () => {
    try {
      if (track.source === "youtube") {
        const videoId = track.videoId || track.id.replace(/^youtube:/, "");
        try {
          const stream = await resolveYouTubeStream(
            videoId,
            pipedInstance,
            force,
            saverCap,
          );
          const result: StreamMeta = {
            url: stream.url,
            via: stream.via || "youtube",
            mimeType: stream.mimeType,
            bitrate: stream.bitrate ?? undefined,
          };
          streamCache.set(track.id, { ...result, at: Date.now() });
          return result;
        } catch {
          try {
            const stream = await resolveAlternativeStream(
              track.title,
              track.artist,
              track.durationMs,
              videoId,
              regionCode,
            );
            const result: StreamMeta = {
              url: stream.url,
              via: stream.via || "alternate",
              mimeType: stream.mimeType,
              bitrate: stream.bitrate ?? undefined,
            };
            streamCache.set(track.id, { ...result, at: Date.now() });
            return result;
          } catch {
            return undefined;
          }
        }
      }

      if (
        track.source === "apple" ||
        track.source === "deezer" ||
        track.source === "itunes"
      ) {
        const stream = await resolveCatalogStream(
          track.title,
          track.artist,
          track.durationMs,
          track.streamUrl,
          pipedInstance,
          regionCode,
          force,
        );
        const result: StreamMeta = {
          url: stream.url,
          via: stream.via || "full-match",
          mimeType: stream.mimeType,
          bitrate: stream.bitrate ?? undefined,
        };
        streamCache.set(track.id, { ...result, at: Date.now() });
        return result;
      }

      if (track.streamUrl) return { url: track.streamUrl, via: "direct" };
      return undefined;
    } catch {
      if (track.streamUrl) return { url: track.streamUrl, via: "preview" };
      return undefined;
    } finally {
      inflight.delete(track.id);
    }
  })();

  inflight.set(track.id, request);
  return request;
}
