import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * Shared search state — the header search box and the Search view read and
 * write the same query so the app behaves like one global search surface.
 */
interface SearchState {
  query: string;
  /** Bumped when the header query is cleared so the full page can reset. */
  resetTick: number;
  /** Bumped by requestFocus() so the header input can react to commands. */
  focusTick: number;
  /** Recent queries, persisted locally (max 8). */
  recent: string[];

  setQuery: (q: string) => void;
  clearQuery: () => void;
  requestFocus: () => void;
  addRecent: (q: string) => void;
  clearRecent: () => void;
}

export const useSearch = create<SearchState>()(
  persist(
    (set) => ({
      query: "",
      resetTick: 0,
      focusTick: 0,
      recent: [],

      setQuery: (q) => set({ query: q }),
      clearQuery: () => set((s) => ({ query: "", resetTick: s.resetTick + 1 })),
      requestFocus: () => set((s) => ({ focusTick: s.focusTick + 1 })),
      addRecent: (q) => {
        const value = q.trim();
        if (!value) return;
        set((s) => ({
          recent: [
            value,
            ...s.recent.filter((r) => r.toLowerCase() !== value.toLowerCase()),
          ].slice(0, 8),
        }));
      },
      clearRecent: () => set({ recent: [] }),
    }),
    {
      name: "musicapp-search",
      partialize: (s) => ({ recent: s.recent }),
    },
  ),
);
