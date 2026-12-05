import { invoke } from "@tauri-apps/api/core";

export interface ApiKeysDto {
  jamendoClientId?: string;
  youtubeApiKey?: string;
  pipedInstance?: string;
}

export interface SearchTrackDto {
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationMs: number;
  coverUrl?: string;
  streamUrl?: string;
  source: string;
  videoId?: string;
  official?: boolean;
  kind?: "song" | "video";
  views?: number;
}

export interface SearchStepStatusDto {
  step: string;
  status: "ok" | "empty" | "error" | "timeout";
  count: number;
  elapsedMs: number;
  error?: string;
}

export interface SearchSourceResultDto {
  tracks: SearchTrackDto[];
  fallbackQuery?: string;
  statuses?: SearchStepStatusDto[];
  partial?: boolean;
}

export interface DownloadedTrackDto {
  path: string;
  title: string;
  artist: string;
  /** Real container saved on disk (mp3, m4a, webm, ogg, …) — never assumed. */
  format: string;
  sizeBytes: number;
}

export interface CityChartDto {
  id: string;
  name: string;
  city: string;
  country: string;
  playlistId: string;
  gradient: string;
}

export interface LyricsDto {
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  instrumental: boolean;
}

export interface AlbumDto {
  id: string;
  title: string;
  artist: string;
  coverUrl?: string;
  releaseYear?: string;
  trackCount?: number;
  genre?: string;
}

export interface ArtistDetailsDto {
  name: string;
  headerImage?: string;
  topTracks: SearchTrackDto[];
  albums: AlbumDto[];
  relatedArtists: string[];
}

export interface AlbumDetailsDto {
  id: string;
  title: string;
  artist: string;
  coverUrl?: string;
  releaseDate?: string;
  trackCount: number;
  genre?: string;
  copyright?: string;
  tracks: SearchTrackDto[];
}

export function artistDetails(artist: string, region?: string) {
  return invoke<ArtistDetailsDto>("artist_details", {
    artist,
    region: region || null,
  });
}

export function albumDetails(
  albumName: string,
  artistName: string,
  collectionId?: string,
  region?: string,
) {
  return invoke<AlbumDetailsDto>("album_details", {
    collectionId: collectionId || null,
    albumName,
    artistName,
    region: region || null,
  });
}

export function searchMusic(query: string, sources: string[], keys: ApiKeysDto) {
  return invoke<SearchTrackDto[]>("search_music", { query, sources, keys });
}

/** In-flight dedupe: the header and the Search page can ask for the same
 * query at the same time; they should share one request. */
const searchInflight = new Map<string, Promise<SearchSourceResultDto>>();

/** Search one source at a time so fast results can render progressively. */
export function searchSource(
  query: string,
  source: string,
  keys: ApiKeysDto,
  limit = 30,
  region?: string,
): Promise<SearchSourceResultDto> {
  const key = `${source}|${query.trim().toLowerCase()}|${limit}|${region || ""}`;
  const existing = searchInflight.get(key);
  if (existing) return existing;
  const request = invoke<SearchSourceResultDto>("search_source", {
    query,
    source,
    keys,
    limit,
    region: region || null,
  }).finally(() => {
    searchInflight.delete(key);
  });
  searchInflight.set(key, request);
  return request;
}

/** In-flight dedupe: rapid typing can ask for the same suggestion query
 * before the previous request resolves; they should share one request. */
const suggestInflight = new Map<string, Promise<string[]>>();

export function youtubeSuggest(query: string, region?: string) {
  const key = `${query.trim().toLowerCase()}|${region || ""}`;
  const existing = suggestInflight.get(key);
  if (existing) return existing;
  const request = invoke<string[]>("youtube_suggest", {
    query,
    region: region || null,
  }).finally(() => {
    suggestInflight.delete(key);
  });
  suggestInflight.set(key, request);
  return request;
}

export function youtubeRadio(videoId: string, region?: string) {
  return invoke<SearchTrackDto[]>("youtube_radio", {
    videoId,
    region: region || null,
  });
}

export type DiscoverKind = "trending" | "new";

export function discoverMusic(sources: string[], keys: ApiKeysDto, kind: DiscoverKind) {
  return invoke<SearchTrackDto[]>("discover_music", { sources, keys, kind });
}

export interface RelatedSeedDto {
  id: string;
  title: string;
  artist: string;
  source: string;
  durationMs?: number;
}

export function relatedMusic(
  track: RelatedSeedDto,
  sources: string[],
  keys: ApiKeysDto,
  region?: string,
) {
  return invoke<SearchTrackDto[]>("related_music", {
    track,
    sources,
    keys,
    region: region || null,
  });
}

export function cityCharts() {
  return invoke<CityChartDto[]>("city_charts");
}

export function cityChartTracks(playlistId: string) {
  return invoke<SearchTrackDto[]>("city_chart_tracks", { playlistId });
}

export interface BrowseCategoryDto {
  id: number;
  name: string;
  coverUrl?: string;
}

export function browseCategories() {
  return invoke<BrowseCategoryDto[]>("browse_categories");
}

export function categoryTracks(id: number, name: string, country?: string) {
  return invoke<SearchTrackDto[]>("category_tracks", {
    id,
    name,
    country: country || null,
  });
}

export function topCharts(country?: string) {
  return invoke<SearchTrackDto[]>("top_charts", { country: country || null });
}

export interface RadioDto {
  id: number;
  title: string;
  pictureUrl?: string;
}

export interface RadioCountryDto {
  name: string;
  code: string;
  stationCount: number;
}

export interface RadioStationDto {
  id: string;
  name: string;
  url: string;
  favicon?: string;
  country: string;
  countryCode: string;
  language?: string;
  tags: string[];
  codec: string;
  bitrate: number;
  hls: boolean;
  clicks: number;
}

export interface RadioPageDto {
  stations: RadioStationDto[];
  hasMore: boolean;
}

/** Worldwide live stations from the keyless Radio Browser directory. */
export function radioStations(params: {
  query?: string;
  country?: string;
  tag?: string;
  limit?: number;
  offset?: number;
}) {
  return invoke<RadioPageDto>("radio_stations", {
    query: params.query || null,
    country: params.country || null,
    tag: params.tag || null,
    limit: params.limit ?? 80,
    offset: params.offset ?? 0,
  });
}

export function radioCountries() {
  return invoke<RadioCountryDto[]>("radio_countries");
}

/** Broadcaster logos go through the backend so cross-origin image blocking
 * cannot replace them with fallback art. */
export function radioArtwork(stationId: string, url: string) {
  return invoke<string>("radio_artwork", { stationId, url });
}

export function categoryRadios(id: number) {
  return invoke<RadioDto[]>("category_radios", { id });
}

export function radioTracks(id: number) {
  return invoke<SearchTrackDto[]>("radio_tracks", { id });
}

export function getTrackLyrics(title: string, artist: string, durationMs?: number) {
  return invoke<LyricsDto>("get_track_lyrics", {
    title,
    artist,
    durationMs: durationMs && durationMs > 0 ? durationMs : null,
  });
}

export const REGIONS: { code: string; name: string }[] = [
  { code: "IE", name: "Ireland" },
  { code: "US", name: "United States" },
  { code: "GB", name: "United Kingdom" },
  { code: "DE", name: "Germany" },
  { code: "FR", name: "France" },
  { code: "CA", name: "Canada" },
  { code: "AU", name: "Australia" },
  { code: "IN", name: "India" },
  { code: "JP", name: "Japan" },
  { code: "KR", name: "South Korea" },
  { code: "BR", name: "Brazil" },
  { code: "MX", name: "Mexico" },
  { code: "NG", name: "Nigeria" },
  { code: "TR", name: "Türkiye" },
  { code: "ID", name: "Indonesia" },
];

export function downloadTrack(
  url: string,
  title: string,
  artist: string,
  mimeType?: string,
) {
  return invoke<DownloadedTrackDto>("download_track", {
    url,
    title,
    artist,
    mimeType: mimeType || null,
  });
}

export function deleteDownload(path: string) {
  return invoke<void>("delete_download", { path });
}

export function getAppInfo() {
  return invoke<{ name: string; version: string }>("app_info");
}

export interface ResolvedStreamDto {
  url: string;
  mimeType: string;
  /** Upstream audio bitrate in bits per second, when the resolver knows it. */
  bitrate?: number | null;
  via: string;
}

/** Bits-per-second cap for data-saver mode (matches YouTube's own tiers). */
export const DATA_SAVER_MAX_BITRATE = 128_000;

export function resolveYouTubeStream(
  videoId: string,
  instance?: string,
  force?: boolean,
  maxBitrate?: number,
) {
  return invoke<ResolvedStreamDto>("resolve_youtube_stream", {
    videoId,
    instance: instance || undefined,
    force: force || undefined,
    max_bitrate: maxBitrate ?? undefined,
  });
}

export function resolveCatalogStream(
  title: string,
  artist: string,
  durationMs?: number,
  fallbackUrl?: string,
  instance?: string,
  region?: string,
  force?: boolean,
) {
  return invoke<ResolvedStreamDto>("resolve_catalog_stream", {
    title,
    artist,
    durationMs: durationMs && durationMs > 0 ? durationMs : undefined,
    fallbackUrl: fallbackUrl || undefined,
    instance: instance || undefined,
    region: region || null,
    force: force || undefined,
  });
}

/** Find another playable copy when a YouTube video is unavailable. */
export function resolveAlternativeStream(
  title: string,
  artist: string,
  durationMs?: number,
  excludeVideoId?: string,
  region?: string,
) {
  return invoke<ResolvedStreamDto>("resolve_alternative_stream", {
    title,
    artist,
    durationMs: durationMs && durationMs > 0 ? durationMs : undefined,
    excludeVideoId: excludeVideoId || undefined,
    region: region || null,
  });
}

export function installYtDlp() {
  return invoke<string>("install_yt_dlp");
}

export function ytDlpStatus() {
  return invoke<string>("yt_dlp_status");
}

/** Find the official YouTube video for a chart/catalog track. */
export function findTrackVideo(
  title: string,
  artist: string,
  durationMs?: number,
  region?: string,
) {
  return invoke<SearchTrackDto | null>("find_track_video", {
    title,
    artist,
    durationMs: durationMs && durationMs > 0 ? durationMs : undefined,
    region: region || null,
  });
}

export function setMiniModeWindow(mini: boolean) {
  return invoke<void>("set_mini_mode", { mini });
}

export function setMiniPanel(expanded: boolean) {
  return invoke<void>("set_mini_panel", { expanded });
}
