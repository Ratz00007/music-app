import type { SourceId } from "../stores/player";

export interface SourceDef {
  id: Exclude<SourceId, "local">;
  label: string;
  description: string;
  needsKey?: boolean;
  keyHint?: string;
  searchable?: boolean;
  icon: string; // SVG path data
}

export const SOURCES: SourceDef[] = [
  {
    id: "youtube",
    label: "YouTube Music",
    description: "Official songs + real YouTube videos via Innertube, played with yt-dlp.",
    keyHint: "No API key required",
    searchable: true,
    icon: "M22.5 12s0-3.3-.43-4.88a2.6 2.6 0 00-1.82-1.83C18.66 4.85 12 4.85 12 4.85s-6.66 0-8.25.44A2.6 2.6 0 001.93 7.12C1.5 8.7 1.5 12 1.5 12s0 3.3.43 4.88a2.6 2.6 0 001.82 1.83c1.59.44 8.25.44 8.25.44s6.66 0 8.25-.44a2.6 2.6 0 001.82-1.83C22.5 15.3 22.5 12 22.5 12zM9.75 15.02V8.98L15.5 12z",
  },
  {
    id: "apple",
    label: "Apple Charts",
    description: "Real-time Apple Music City Charts, Daily Top 100 & Genre Top 50.",
    searchable: false,
    icon: "M12 3c-4.97 0-9 4.03-9 9s4.03 9 9 9 9-4.03 9-9-4.03-9-9-9zm-1 13.5v-9l6 4.5-6 4.5z",
  },
  {
    id: "deezer",
    label: "Deezer",
    description: "Global charts, genres & artist graph — full tracks resolved automatically.",
    searchable: true,
    icon: "M3 8h18v4H3zM3 14h14v4H3zM6 4h6v2H6zM16 16h5v2h-5z",
  },
  {
    id: "itunes",
    label: "Apple Music",
    description: "Exact Apple Music catalog results via the iTunes Search API - no key needed.",
    searchable: true,
    icon: "M12 3c-4.97 0-9 4.03-9 9s4.03 9 9 9 9-4.03 9-9-4.03-9-9-9zm-1 13.5v-9l6 4.5-6 4.5z",
  },
  {
    id: "audius",
    label: "Audius",
    description: "Decentralized indie & electronic streaming — no key needed.",
    searchable: true,
    icon: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 3v18M4 7.5l8 4.5 8-4.5",
  },
  {
    id: "jamendo",
    label: "Jamendo",
    description: "Royalty-free independent catalog with direct MP3 streams.",
    needsKey: true,
    keyHint: "Get a free client ID at dev.jamendo.com",
    searchable: true,
    icon: "M9 18V5l12-2v13M6 18a3 3 0 11-6 0 3 3 0 016 0zM18 16a3 3 0 11-6 0 3 3 0 016 0z",
  },
  {
    id: "archive",
    label: "Internet Archive",
    description: "Open live recordings & archival audio.",
    searchable: true,
    icon: "M4 4h16v4H4zM4 10h16v4H4zM4 16h10v4H4zM18 16v4M21 18h-3",
  },
];

export const SEARCHABLE_SOURCES = SOURCES.filter((s) => s.searchable !== false);

/** YouTube + Deezer are the trustworthy defaults; noisy catalogs are opt-in. */
export const DEFAULT_ACTIVE_SOURCES: string[] = ["youtube", "deezer", "itunes"];

export const EXTENDED_SOURCE_IDS: string[] = ["audius", "jamendo", "archive"];

export function sourceById(id: string) {
  if (id === "radio") {
    return {
      id: "radio",
      label: "Dholak Radio",
      description: "Live worldwide radio stations",
      icon: "M4.9 19.1a10 10 0 010-14.2M19.1 4.9a10 10 0 010 14.2M8.5 15.5a5 5 0 010-7M15.5 8.5a5 5 0 010 7",
    };
  }
  if (id === "local") {
    return {
      id: "local",
      label: "Offline",
      description: "Downloaded MP3 on disk",
      icon: "M12 3v12m0 0l-4-4m4 4l4-4M4 21h16",
    };
  }
  return SOURCES.find((s) => s.id === id);
}
