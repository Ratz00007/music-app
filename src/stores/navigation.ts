import { create } from "zustand";
import type { BrowseCategoryDto } from "../lib/api";

export type View =
  | "home"
  | "radio"
  | "search"
  | "library"
  | "playlist"
  | "downloads"
  | "category"
  | "artist"
  | "album";

export interface AlbumTarget {
  id?: string;
  title: string;
  artist: string;
  coverUrl?: string;
}

interface NavigationState {
  view: View;
  selectedPlaylistId: string | null;
  selectedCategory: BrowseCategoryDto | null;
  selectedArtist: string | null;
  selectedAlbum: AlbumTarget | null;

  setView: (v: View) => void;
  openArtist: (name: string) => void;
  openAlbum: (title: string, artist: string, id?: string, coverUrl?: string) => void;
  openPlaylist: (id: string) => void;
  openCategory: (cat: BrowseCategoryDto) => void;
}

export const useNavigation = create<NavigationState>((set) => ({
  view: "home",
  selectedPlaylistId: null,
  selectedCategory: null,
  selectedArtist: null,
  selectedAlbum: null,

  setView: (view) =>
    set({
      view,
      selectedPlaylistId: view === "playlist" ? undefined : null,
      selectedCategory: view === "category" ? undefined : null,
      selectedArtist: view === "artist" ? undefined : null,
      selectedAlbum: view === "album" ? undefined : null,
    }),

  openArtist: (name) =>
    set({
      view: "artist",
      selectedArtist: name.trim(),
      selectedPlaylistId: null,
      selectedCategory: null,
      selectedAlbum: null,
    }),

  openAlbum: (title, artist, id, coverUrl) =>
    set({
      view: "album",
      selectedAlbum: { title: title.trim(), artist: artist.trim(), id, coverUrl },
      selectedPlaylistId: null,
      selectedCategory: null,
      selectedArtist: null,
    }),

  openPlaylist: (id) =>
    set({
      view: "playlist",
      selectedPlaylistId: id,
      selectedCategory: null,
      selectedArtist: null,
      selectedAlbum: null,
    }),

  openCategory: (cat) =>
    set({
      view: "category",
      selectedCategory: cat,
      selectedPlaylistId: null,
      selectedArtist: null,
      selectedAlbum: null,
    }),
}));
