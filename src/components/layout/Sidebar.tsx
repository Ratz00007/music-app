import { motion } from "motion/react";
import { useState } from "react";
import { clsx } from "clsx";
import { useLibrary } from "../../stores/library";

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

const NAV = [
  { id: "home" as View, label: "Home", icon: "M3 12l9-9 9 9M5 10v10h5v-6h4v6h5V10" },
  {
    id: "radio" as View,
    label: "Radio",
    icon: "M4.9 19.1a10 10 0 010-14.2M19.1 4.9a10 10 0 010 14.2M8.5 15.5a5 5 0 010-7M15.5 8.5a5 5 0 010 7M12 10.8a1.2 1.2 0 110 2.4 1.2 1.2 0 010-2.4z",
  },
  {
    id: "search" as View,
    label: "Search",
    icon: "M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z",
  },
  {
    id: "library" as View,
    label: "Library",
    icon: "M4 6h16M4 12h16M4 18h10",
  },
  {
    id: "downloads" as View,
    label: "Downloads",
    icon: "M12 3v12m0 0l-4-4m4 4l4-4M4 21h16",
  },
];

export function Sidebar({
  view,
  onNavigate,
  onOpenPlaylist,
  onOpenSettings,
}: {
  view: View;
  onNavigate: (v: View) => void;
  onOpenPlaylist: (id: string) => void;
  onOpenSettings: () => void;
}) {
  const playlists = useLibrary((s) => s.playlists);
  const [open, setOpen] = useState(true);

  return (
    <aside
      className={clsx(
        "glass relative flex h-full shrink-0 flex-col border-y-0 border-l-0 transition-[width] duration-300",
        open ? "w-[260px]" : "w-[72px]",
      )}
    >
      {/* Brand */}
      <div className="flex h-[72px] items-center gap-3 px-5">
        <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-[var(--accent-soft)]">
          <svg
            viewBox="0 0 24 24"
            className="size-5"
            fill="none"
            stroke="var(--accent)"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <ellipse cx="12" cy="5.4" rx="6" ry="2.4" />
            <path d="M6 5.4v13.2c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5V5.4" />
            <path d="M6 11.8c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5" />
            <path d="M9 2.8L7.4 6.7M15 2.8l1.6 3.9" />
          </svg>
        </div>
        {open && (
          <motion.div
            initial={{ opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            className="text-[16px] font-extrabold tracking-[-0.03em] text-surface-90"
          >
            Dholak<span className="text-[var(--accent)]">.</span>
          </motion.div>
        )}
        <button
          onClick={() => setOpen((o) => !o)}
          className="ml-auto grid size-7 place-items-center rounded-lg text-surface-50 transition-colors hover:bg-[var(--surface-hover)] hover:text-surface-90"
          title={open ? "Collapse sidebar" : "Expand sidebar"}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            {open ? (
              <path d="M9 6l6 6-6 6" />
            ) : (
              <path d="M15 6l-6 6 6 6" />
            )}
          </svg>
        </button>
      </div>

      {/* Nav */}
      <nav className="flex flex-col gap-1 px-3">
        {NAV.map((item) => {
          const active = view === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onNavigate(item.id)}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              className={clsx(
                "group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13.5px] font-medium transition-colors",
                active
                  ? "text-surface-90"
                  : "text-surface-50 hover:text-surface-90",
              )}
            >
              {active && (
                <motion.span
                  layoutId="nav-active"
                  className="absolute inset-0 rounded-xl bg-[var(--accent-soft)]"
                  transition={{ type: "spring", stiffness: 400, damping: 32 }}
                />
              )}
              <svg
                viewBox="0 0 24 24"
                className={clsx(
                  "relative size-[18px] shrink-0 transition-colors",
                  active ? "text-[var(--accent)]" : "text-surface-50",
                )}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d={item.icon} />
              </svg>
              {open && <span className="relative">{item.label}</span>}
            </button>
          );
        })}
      </nav>

      {/* Playlists */}
      {open && (
        <div className="mt-6 flex min-h-0 flex-1 flex-col px-3">
          <div className="px-3 pb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-surface-35">
            Playlists
          </div>
          <div className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
            {playlists.length === 0 ? (
              <p className="px-3 py-1 text-[12.5px] text-surface-35">
                Create your first playlist
              </p>
            ) : (
              playlists.map((p) => (
                <button
                  key={p.id}
                  onClick={() => {
                    onOpenPlaylist(p.id);
                    onNavigate("playlist");
                  }}
                  aria-label={`${p.name}, ${p.tracks.length} tracks`}
                  className="flex items-center gap-3 rounded-lg px-3 py-1.5 text-[13px] text-surface-50 transition-colors hover:bg-[var(--surface-hover)] hover:text-surface-90"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="size-4 opacity-60"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  >
                    <path d="M9 18V5l12-2v13" />
                    <circle cx="6" cy="18" r="3" />
                    <circle cx="18" cy="16" r="3" />
                  </svg>
                  <span className="truncate">{p.name}</span>
                  <span className="ml-auto shrink-0 text-[11px] tabular-nums text-surface-35">
                    {p.tracks.length}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {/* Footer: settings */}
      <div className={clsx("mt-auto pb-4", open ? "px-3" : "px-3 flex justify-center")}>
        <button
          onClick={onOpenSettings}
          aria-label="Settings"
          className={clsx(
            "flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13.5px] font-medium text-surface-50 transition-colors hover:bg-[var(--surface-hover)] hover:text-surface-90",
            !open && "justify-center px-0",
          )}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-[18px] shrink-0"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 15a3 3 0 100-6 3 3 0 000 6z" />
            <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z" />
          </svg>
          {open && <span className="relative">Settings</span>}
        </button>
      </div>
    </aside>
  );
}
