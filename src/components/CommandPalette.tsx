import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AnimatePresence, motion } from "motion/react";

export interface Command {
  id: string;
  label: string;
  hint?: string;
  icon: string; // SVG path data
  group?: string;
  run: () => void;
}

const RECENT_KEY = "dholak:command-palette:recent";
const RECENT_LIMIT = 5;
const GROUP_ORDER = ["Navigation", "Playback", "Actions"];

function loadRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string");
  } catch {
    return [];
  }
}

function persistRecent(ids: string[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(ids));
  } catch {
    // localStorage can be unavailable (private mode, disabled storage);
    // recents then simply live for this session only.
  }
}

/**
 * Scores `query` against `text`. Returns null when the query is not a
 * subsequence of the text. Higher is better: direct substrings rank above
 * scattered matches, and matches at the start of the string or of a word
 * rank above mid-word ones.
 */
function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;

  const at = t.indexOf(q);
  if (at !== -1) {
    let score = 100 - at;
    if (at === 0) score += 15;
    else if (/[\s\-_/.]/.test(t[at - 1])) score += 8;
    return score;
  }

  let score = 0;
  let from = 0;
  let lastMatch = -2;
  let firstMatch = -1;
  let run = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, from);
    if (found === -1) return null;
    if (firstMatch === -1) firstMatch = found;
    if (found === lastMatch + 1) {
      run += 1;
      score += 4 + run;
    } else {
      run = 0;
      score += 1;
    }
    if (found === 0 || /[\s\-_/.]/.test(t[found - 1] ?? "")) score += 3;
    lastMatch = found;
    from = found + 1;
  }
  if (firstMatch === 0) score += 6;
  return score - t.length * 0.05;
}

function commandScore(query: string, command: Command): number | null {
  const label = fuzzyScore(query, command.label);
  const hint = fuzzyScore(query, command.hint ?? "");
  if (label !== null && hint !== null) return Math.max(label, hint * 0.6);
  return label ?? hint;
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10.5px] font-medium text-surface-50">
      {children}
    </kbd>
  );
}

type Row =
  | { type: "header"; title: string; key: string }
  | { type: "item"; command: Command; index: number; key: string };

export function CommandPalette({
  open,
  commands,
  onClose,
}: {
  open: boolean;
  commands: Command[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [recent, setRecent] = useState<string[]>(loadRecent);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Headers and selectable rows in render order. A command that already
  // appears in the Recent group is not repeated under its normal group.
  const rows = useMemo<Row[]>(() => {
    const q = query.trim();
    const byId = new Map(commands.map((c) => [c.id, c]));
    const recentItems = q
      ? []
      : recent
          .map((id) => byId.get(id))
          .filter((c): c is Command => Boolean(c))
          .slice(0, RECENT_LIMIT);
    const recentIds = new Set(recentItems.map((c) => c.id));

    const visible = q
      ? commands
          .map((c) => ({ command: c, score: commandScore(q, c) }))
          .filter(
            (entry): entry is { command: Command; score: number } =>
              entry.score !== null,
          )
          .sort((a, b) => b.score - a.score)
          .map((entry) => entry.command)
      : commands;

    const groups: { title: string; items: Command[] }[] = [];
    if (recentItems.length > 0) {
      groups.push({ title: "Recent", items: recentItems });
    }
    for (const title of GROUP_ORDER) {
      const items = visible.filter(
        (c) => (c.group ?? "Actions") === title && !recentIds.has(c.id),
      );
      if (items.length > 0) groups.push({ title, items });
    }

    const out: Row[] = [];
    let index = 0;
    for (const group of groups) {
      out.push({
        type: "header",
        title: group.title,
        key: `header-${group.title}`,
      });
      for (const command of group.items) {
        out.push({ type: "item", command, index: index++, key: command.id });
      }
    }
    return out;
  }, [commands, query, recent]);

  // Selectable commands in flat cursor order (headers are skipped).
  const flat = useMemo(
    () => rows.flatMap((r) => (r.type === "item" ? [r.command] : [])),
    [rows],
  );

  useEffect(() => {
    if (open) {
      setQuery("");
      setCursor(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => setCursor(0), [query]);

  // Keep the highlighted row visible when moving with the arrow keys.
  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-command-index="${cursor}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const runCommand = (command: Command) => {
    setRecent((prev) => {
      const next = [command.id, ...prev.filter((id) => id !== command.id)].slice(
        0,
        RECENT_LIMIT,
      );
      persistRecent(next);
      return next;
    });
    command.run();
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setCursor((c) => Math.min(c + 1, Math.max(flat.length - 1, 0)));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setCursor((c) => Math.max(c - 1, 0));
      } else if (e.key === "Enter" && flat[cursor]) {
        e.preventDefault();
        runCommand(flat[cursor]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, flat, cursor, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm"
            onClick={onClose}
          />
          <motion.div
            initial={{ opacity: 0, y: -12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 400, damping: 32 }}
            className="glass fixed left-1/2 top-[18%] z-50 w-[560px] max-w-[calc(100vw-2rem)] -translate-x-1/2 overflow-hidden rounded-2xl shadow-2xl"
          >
            <div className="flex items-center gap-3 border-b border-white/5 px-4">
              <svg
                viewBox="0 0 24 24"
                className="size-4 shrink-0 text-surface-50"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <path d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z" />
              </svg>
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Type a command…"
                className="h-14 w-full bg-transparent text-[14.5px] text-surface-90 outline-none placeholder:text-surface-35"
              />
              <kbd className="rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10.5px] font-medium text-surface-50">
                Esc
              </kbd>
            </div>
            <div ref={listRef} className="max-h-72 overflow-y-auto p-2">
              {rows.length === 0 ? (
                <p className="px-3 py-6 text-center text-[13px] text-surface-35">
                  No matching commands
                </p>
              ) : (
                rows.map((row) =>
                  row.type === "header" ? (
                    <div
                      key={row.key}
                      className="px-3 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-surface-35"
                    >
                      {row.title}
                    </div>
                  ) : (
                    <button
                      key={row.key}
                      data-command-index={row.index}
                      onClick={() => runCommand(row.command)}
                      onMouseEnter={() => setCursor(row.index)}
                      className={
                        "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13.5px] transition-colors " +
                        (row.index === cursor
                          ? "bg-[var(--accent-soft)] text-surface-90"
                          : "text-surface-50")
                      }
                    >
                      <svg
                        viewBox="0 0 24 24"
                        className={
                          "size-4 shrink-0 " +
                          (row.index === cursor
                            ? "text-[var(--accent)]"
                            : "text-surface-35")
                        }
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d={row.command.icon} />
                      </svg>
                      <span className="flex-1 truncate">{row.command.label}</span>
                      {row.command.hint && (
                        <span className="text-[11.5px] text-surface-35">
                          {row.command.hint}
                        </span>
                      )}
                    </button>
                  ),
                )
              )}
            </div>
            <div className="flex items-center gap-4 border-t border-white/5 px-4 py-2.5 text-[11px] text-surface-35">
              <span className="flex items-center gap-1.5">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd>
                Navigate
              </span>
              <span className="flex items-center gap-1.5">
                <Kbd>↵</Kbd>
                Select
              </span>
              <span className="ml-auto flex items-center gap-1.5">
                <Kbd>Ctrl</Kbd>
                <Kbd>K</Kbd>
                Close
              </span>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
