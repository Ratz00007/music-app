import { create } from "zustand";
import { persist } from "zustand/middleware";
import { nanoid } from "nanoid";
import type { Track } from "./player";

export interface Playlist {
  id: string;
  name: string;
  tracks: Track[];
}

export interface DownloadItem {
  id: string;
  trackId?: string;
  title: string;
  artist: string;
  album?: string;
  coverUrl?: string;
  durationMs?: number;
  path: string;
  /** Real container saved on disk (mp3, m4a, webm, …). */
  format?: string;
  sizeBytes: number;
  addedAt: number;
}

/** Never persist ephemeral signed googlevideo stream URLs into Favorites/Playlists. */
function cleanTrack(t: Track): Track {
  if (t.source === "youtube" || t.source === "apple") {
    return { ...t, streamUrl: undefined };
  }
  return t;
}

interface LibraryState {
  favorites: Track[];
  playlists: Playlist[];
  downloads: DownloadItem[];

  toggleFavorite: (t: Track) => void;
  createPlaylist: (name: string) => string;
  renamePlaylist: (id: string, name: string) => void;
  deletePlaylist: (id: string) => void;
  addToPlaylist: (id: string, t: Track) => void;
  removeFromPlaylist: (id: string, trackId: string) => void;
  addDownload: (d: Omit<DownloadItem, "id" | "addedAt">) => void;
  removeDownload: (id: string) => void;
}

export const useLibrary = create<LibraryState>()(
  persist(
    (set) => ({
      favorites: [],
      playlists: [],
      downloads: [],

      toggleFavorite: (raw) =>
        set((s) => {
          const t = cleanTrack(raw);
          const exists = s.favorites.some((f) => f.id === t.id);
          return {
            favorites: exists
              ? s.favorites.filter((f) => f.id !== t.id)
              : [t, ...s.favorites],
          };
        }),

      createPlaylist: (name) => {
        const id = nanoid(8);
        set((s) => ({
          playlists: [
            ...s.playlists,
            { id, name: name.trim() || "New playlist", tracks: [] },
          ],
        }));
        return id;
      },

      renamePlaylist: (id, name) =>
        set((s) => ({
          playlists: s.playlists.map((p) =>
            p.id === id ? { ...p, name: name.trim() || p.name } : p,
          ),
        })),

      deletePlaylist: (id) =>
        set((s) => ({
          playlists: s.playlists.filter((p) => p.id !== id),
        })),

      addToPlaylist: (id, raw) =>
        set((s) => {
          const t = cleanTrack(raw);
          return {
            playlists: s.playlists.map((p) => {
              if (p.id !== id || p.tracks.some((x) => x.id === t.id)) return p;
              return { ...p, tracks: [...p.tracks, t] };
            }),
          };
        }),

      removeFromPlaylist: (id, trackId) =>
        set((s) => ({
          playlists: s.playlists.map((p) =>
            p.id === id
              ? { ...p, tracks: p.tracks.filter((t) => t.id !== trackId) }
              : p,
          ),
        })),

      addDownload: (d) =>
        set((s) => ({
          downloads: [
            { ...d, id: nanoid(8), addedAt: Date.now() },
            ...s.downloads.filter((x) => x.path !== d.path),
          ],
        })),

      removeDownload: (id) =>
        set((s) => ({
          downloads: s.downloads.filter((d) => d.id !== id),
        })),
    }),
    { name: "musicapp-library", version: 1, migrate: (s) => s as LibraryState },
  ),
);
