export type SourceId =
  | "youtube"
  | "apple"
  | "itunes"
  | "deezer"
  | "audius"
  | "jamendo"
  | "archive"
  | "radio"
  | "local";

export interface Track {
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationMs: number;
  coverUrl?: string;
  streamUrl?: string;
  source: SourceId;
  /** YouTube video id when this track is, or was matched to, a YouTube video. */
  videoId?: string;
  /** Official release (art track, Topic/VEVO channel, catalog row). */
  official?: boolean;
  /** "song" for audio tracks, "video" for real YouTube video results. */
  kind?: "song" | "video";
  /** YouTube view count for video results. */
  views?: number;
  /** Live radio station delivered as an HLS manifest. */
  hls?: boolean;
}

export type RepeatMode = "off" | "all" | "one";
