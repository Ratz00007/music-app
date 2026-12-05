import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { Sidebar, type View } from "./components/layout/Sidebar";
import { PlayerBar } from "./components/layout/PlayerBar";
import { CommandPalette, type Command } from "./components/CommandPalette";
import { HomeView } from "./components/HomeView";
import { RadioView } from "./components/RadioView";
import { SearchView } from "./components/SearchView";
import { LibraryView } from "./components/LibraryView";
import { DownloadsView } from "./components/DownloadsView";
import { SettingsModal } from "./components/SettingsModal";
import { Header } from "./components/layout/Header";
import { CategoryView } from "./components/CategoryView";
import { ArtistView } from "./components/ArtistView";
import { AlbumView } from "./components/AlbumView";
import { NowPlayingDrawer } from "./components/NowPlayingDrawer";
import { MiniPlayer } from "./components/MiniPlayer";
import { usePlayer, initAudioController } from "./stores/player";
import { useSearch } from "./stores/search";
import { useSettings } from "./stores/settings";
import { useToast } from "./stores/toast";
import { useNavigation } from "./stores/navigation";
import type { BrowseCategoryDto } from "./lib/api";

function ViewTransition({ children }: { children: React.ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
      className="h-full"
    >
      {children}
    </motion.div>
  );
}

const NUMBER_DESTINATIONS: Record<string, View | "settings"> = {
  "1": "home",
  "2": "radio",
  "3": "search",
  "4": "library",
  "5": "downloads",
  "6": "settings",
};

const SHORTCUTS: { keys: string; action: string }[] = [
  { keys: "Ctrl K", action: "Open or close the command palette" },
  {
    keys: "1–6",
    action: "Home · Radio · Search · Library · Downloads · Settings",
  },
  { keys: "Space", action: "Play / pause" },
  { keys: "L", action: "Toggle Now Playing & synced lyrics" },
  { keys: "M", action: "Mute / unmute" },
  { keys: "↑ ↓", action: "Move through palette results" },
  { keys: "Enter", action: "Run the highlighted command" },
  { keys: "Esc", action: "Close the palette or a dialog" },
];

function ShortcutsModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm"
            onClick={onClose}
          />
          <motion.div
            initial={{ opacity: 0, y: -12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 400, damping: 32 }}
            className="glass fixed left-1/2 top-1/2 z-50 w-[440px] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-surface-90">
                Keyboard shortcuts
              </h2>
              <button
                onClick={onClose}
                className="grid size-7 place-items-center rounded-lg text-surface-50 transition-colors hover:bg-white/5 hover:text-surface-90"
                title="Close"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="size-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
            <div className="mt-3 space-y-0.5">
              {SHORTCUTS.map((s) => (
                <div
                  key={s.action}
                  className="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 text-[12.5px] hover:bg-white/[0.03]"
                >
                  <span className="text-surface-50">{s.action}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    {s.keys.split(" ").map((k) => (
                      <kbd
                        key={k}
                        className="rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10.5px] font-medium text-surface-90"
                      >
                        {k}
                      </kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
            <p className="mt-3 text-[11.5px] leading-relaxed text-surface-35">
              Number keys and transport shortcuts are ignored while typing in a
              field or when a button or link is focused.
            </p>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

export default function App() {
  const {
    view,
    selectedPlaylistId,
    selectedCategory,
    selectedArtist,
    selectedAlbum,
    setView,
    openArtist,
    openAlbum,
    openPlaylist,
    openCategory,
  } = useNavigation();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [miniMode, setMiniMode] = useState(false);
  const theme = useSettings((s) => s.theme);
  const { togglePlay, toggleNowPlaying, setNowPlayingOpen } = usePlayer();
  const setQuery = useSearch((s) => s.setQuery);
  const toastMessage = useToast((s) => s.message);
  const toastAction = useToast((s) => s.action);

  // Mirrors of dialog visibility for the global key handler, which is
  // registered once and would otherwise close over stale state.
  const paletteOpenRef = useRef(paletteOpen);
  const shortcutsOpenRef = useRef(shortcutsOpen);
  useEffect(() => {
    paletteOpenRef.current = paletteOpen;
  }, [paletteOpen]);
  useEffect(() => {
    shortcutsOpenRef.current = shortcutsOpen;
  }, [shortcutsOpen]);

  useEffect(() => initAudioController(), []);

  // Apply the persisted theme to the document for the CSS token overrides.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // The native window emits this when it is minimized or restored. Minimizing
  // the full app therefore becomes the always-on-top widget instead of a
  // hidden window.
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<boolean>("mini-player-mode", (event) => {
          if (!alive) return;
          setMiniMode(event.payload);
          if (event.payload) {
            usePlayer.getState().setNowPlayingOpen(false);
            usePlayer.getState().setVideoMode(false);
          }
        }),
      )
      .then((stop) => {
        if (alive) unlisten = stop;
        else stop();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  const openSearch = (q: string) => {
    setQuery(q);
    setNowPlayingOpen(false);
    setView("search");
  };

  const handleOpenCategory = (c: BrowseCategoryDto) => {
    setNowPlayingOpen(false);
    openCategory(c);
  };

  const commands: Command[] = [
    {
      id: "go-home",
      label: "Go to Home & Live Charts",
      group: "Navigation",
      icon: "M3 12l9-9 9 9M5 10v10h5v-6h4v6h5V10",
      run: () => {
        setNowPlayingOpen(false);
        setView("home");
      },
    },
    {
      id: "go-radio",
      label: "Open Dholak Radio — live stations worldwide",
      group: "Navigation",
      icon: "M4.9 19.1a10 10 0 010-14.2M19.1 4.9a10 10 0 010 14.2M8.5 15.5a5 5 0 010-7M15.5 8.5a5 5 0 010 7",
      run: () => {
        setNowPlayingOpen(false);
        setView("radio");
      },
    },
    {
      id: "city-dublin",
      label: "City Pulse — Play Dublin Top 25",
      hint: "Ireland",
      group: "Playback",
      icon: "M12 2a10 10 0 100 20 10 10 0 000-20z",
      run: () => {
        useSettings.getState().setCityId("dublin");
        setNowPlayingOpen(false);
        setView("home");
      },
    },
    {
      id: "city-nyc",
      label: "City Pulse — Play New York City Top 25",
      hint: "USA",
      group: "Playback",
      icon: "M12 2a10 10 0 100 20 10 10 0 000-20z",
      run: () => {
        useSettings.getState().setCityId("new-york");
        setNowPlayingOpen(false);
        setView("home");
      },
    },
    {
      id: "go-search",
      label: "Search music",
      hint: "Ctrl+K",
      group: "Navigation",
      icon: "M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z",
      run: () => {
        setNowPlayingOpen(false);
        setView("search");
      },
    },
    {
      id: "focus-search",
      label: "Search — type to find songs",
      hint: "Ctrl+F",
      group: "Navigation",
      icon: "M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z",
      run: () => useSearch.getState().requestFocus(),
    },
    {
      id: "now-playing",
      label: "Open Synced Lyrics & Now Playing Stage",
      hint: "L",
      group: "Playback",
      icon: "M9 18V5l12-2v13",
      run: toggleNowPlaying,
    },
    {
      id: "go-library",
      label: "Open library",
      group: "Navigation",
      icon: "M4 6h16M4 12h16M4 18h10",
      run: () => {
        setNowPlayingOpen(false);
        setView("library");
      },
    },
    {
      id: "play-pause",
      label: "Play / pause",
      hint: "Space",
      group: "Playback",
      icon: "M8 5v14l11-7zM18 5v14h-4V5z",
      run: togglePlay,
    },
    {
      id: "go-downloads",
      label: "Downloads (Offline MP3s)",
      group: "Navigation",
      icon: "M12 3v12m0 0l-4-4m4 4l4-4M4 21h16",
      run: () => {
        setNowPlayingOpen(false);
        setView("downloads");
      },
    },
    {
      id: "open-settings",
      label: "Settings — Sound & API keys",
      group: "Actions",
      icon: "M12 15a3 3 0 100-6 3 3 0 000 6z",
      run: () => setSettingsOpen(true),
    },
    {
      id: "show-shortcuts",
      label: "Keyboard shortcuts",
      hint: "Cheatsheet",
      group: "Actions",
      icon: "M3 7h18v10H3zM7 10.5h.01M11 10.5h.01M15 10.5h.01M8 14h8",
      run: () => setShortcutsOpen(true),
    },
  ];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        // Ctrl+K would otherwise stack the palette on top of the cheatsheet.
        if (shortcutsOpenRef.current) setShortcutsOpen(false);
        else setPaletteOpen((o) => !o);
        return;
      }
      // Transport and number shortcuts must not fire while a dialog is open.
      if (paletteOpenRef.current || shortcutsOpenRef.current) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || target?.isContentEditable) {
        return;
      }
      // Don't hijack Space/L/M when an interactive element has focus —
      // otherwise pressing Space on a focused button/link fires both the
      // element's activation and the global play/pause shortcut.
      if (
        target instanceof HTMLElement &&
        target.closest("button, a, select, [role=button], [role=tab]")
      ) {
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        usePlayer.getState().togglePlay();
      } else if (e.key.toLowerCase() === "l" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        usePlayer.getState().toggleNowPlaying();
      } else if (e.key.toLowerCase() === "m" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const st = usePlayer.getState();
        st.setVolume(st.volume > 0 ? 0 : (st.preMuteVolume ?? 0.85));
      } else if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        /^[1-6]$/.test(e.key)
      ) {
        // 1-6 jump to the main sidebar destinations. `navigate` is declared
        // below, but effects run after render so the closure stays valid.
        e.preventDefault();
        const destination = NUMBER_DESTINATIONS[e.key];
        if (destination === "settings") setSettingsOpen(true);
        else navigate(destination);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const closePalette = useCallback(() => setPaletteOpen(false), []);

  const handleOpenPlaylist = (id: string) => {
    setNowPlayingOpen(false);
    openPlaylist(id);
  };

  const navigate = (v: View) => {
    setNowPlayingOpen(false);
    setView(v);
  };

  const expandFromMini = () => {
    setMiniMode(false);
    setNowPlayingOpen(false);
    setView("search");
    useSearch.getState().requestFocus();
  };

  if (miniMode) {
    return (
      <MotionConfig reducedMotion="user">
        <MiniPlayer onExpand={expandFromMini} />
      </MotionConfig>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="app-ambient flex h-full flex-col">
        <div className="flex min-h-0 flex-1">
          <Sidebar
            view={view}
            onNavigate={navigate}
            onOpenPlaylist={handleOpenPlaylist}
            onOpenSettings={() => setSettingsOpen(true)}
          />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <Header
              onOpenSearch={openSearch}
              onOpenCategory={handleOpenCategory}
            />
            <main className="relative min-w-0 flex-1 overflow-hidden">
              <AnimatePresence mode="wait">
                <ViewTransition
                  key={
                    view === "playlist"
                      ? `playlist:${selectedPlaylistId}`
                      : view === "category"
                        ? `category:${selectedCategory?.id}`
                        : view === "artist"
                          ? `artist:${selectedArtist}`
                          : view === "album"
                            ? `album:${selectedAlbum?.title}-${selectedAlbum?.artist}`
                            : view
                  }
                >
                  {view === "home" && <HomeView onOpenCategory={handleOpenCategory} />}
                  {view === "radio" && <RadioView />}
                  {view === "search" && <SearchView />}
                  {view === "library" && (
                    <LibraryView
                      selectedPlaylistId={null}
                      onOpenPlaylist={handleOpenPlaylist}
                      onBack={() => navigate("library")}
                    />
                  )}
                  {view === "playlist" && (
                    <LibraryView
                      selectedPlaylistId={selectedPlaylistId}
                      onOpenPlaylist={handleOpenPlaylist}
                      onBack={() => navigate("library")}
                    />
                  )}
                  {view === "category" && selectedCategory && (
                    <CategoryView
                      category={selectedCategory}
                      onBack={() => navigate("home")}
                    />
                  )}
                  {view === "downloads" && <DownloadsView />}
                  {view === "artist" && selectedArtist && (
                    <ArtistView
                      artistName={selectedArtist}
                      onOpenAlbum={(id, title, artist, cover) =>
                        openAlbum(title, artist, id, cover)
                      }
                      onOpenArtist={openArtist}
                      onBack={() => navigate("search")}
                    />
                  )}
                  {view === "album" && selectedAlbum && (
                    <AlbumView
                      albumId={selectedAlbum.id}
                      albumTitle={selectedAlbum.title}
                      artistName={selectedAlbum.artist}
                      coverUrl={selectedAlbum.coverUrl}
                      onOpenArtist={openArtist}
                      onBack={() => navigate("search")}
                    />
                  )}
                </ViewTransition>
              </AnimatePresence>
            </main>
          </div>
        </div>

        <NowPlayingDrawer />
        <PlayerBar />
        <CommandPalette
          open={paletteOpen}
          commands={commands}
          onClose={closePalette}
        />
        <SettingsModal
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
        />
        <ShortcutsModal
          open={shortcutsOpen}
          onClose={() => setShortcutsOpen(false)}
        />

        {/* Global Toast Notification */}
        <AnimatePresence>
          {toastMessage && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              className="glass fixed bottom-24 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-full px-4 py-2 text-[12.5px] font-medium text-surface-90 shadow-2xl"
            >
              <span>{toastMessage}</span>
              {toastAction && (
                <button
                  onClick={() => {
                    toastAction.onClick();
                    useToast.getState().clearToast();
                  }}
                  className="font-semibold text-[var(--accent)] hover:underline"
                >
                  {toastAction.label}
                </button>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
