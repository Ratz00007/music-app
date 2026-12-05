import { useEffect, useState, type CSSProperties } from "react";
import { clsx } from "clsx";
import { usePlayer, type Track } from "../stores/player";
import { useSettings } from "../stores/settings";
import {
  categoryRadios,
  categoryTracks,
  radioTracks,
  type BrowseCategoryDto,
  type RadioDto,
} from "../lib/api";
import { TrackRow } from "./TrackRow";

/** Soft edge fade for horizontal snap rails — content dissolves at the edges. */
const RAIL_FADE: CSSProperties = {
  maskImage:
    "linear-gradient(to right, transparent 0, black 28px, black calc(100% - 28px), transparent 100%)",
  WebkitMaskImage:
    "linear-gradient(to right, transparent 0, black 28px, black calc(100% - 28px), transparent 100%)",
};

export function CategoryView({
  category,
  onBack,
}: {
  category: BrowseCategoryDto;
  onBack: () => void;
}) {
  const { region } = useSettings();
  const { playTrack } = usePlayer();
  const [tracks, setTracks] = useState<Track[]>([]);
  const [status, setStatus] = useState<"loading" | "done" | "error">("loading");
  const [radios, setRadios] = useState<RadioDto[]>([]);
  const [activeRadio, setActiveRadio] = useState<RadioDto | null>(null);

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    setActiveRadio(null);
    setRadios([]);
    categoryTracks(category.id, category.name, region || "IE")
      .then((list) => {
        if (cancelled) return;
        setTracks(
          list.map((d) => ({ ...d, source: d.source as Track["source"] })),
        );
        setStatus("done");
      })
      .catch(() => {
        if (!cancelled) setStatus("error");
      });
    categoryRadios(category.id)
      .then((list) => {
        if (!cancelled) setRadios(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [category.id, category.name, region]);

  const openRadio = (radio: RadioDto) => {
    setActiveRadio(radio);
    setStatus("loading");
    radioTracks(radio.id)
      .then((list) => {
        setTracks(
          list.map((d) => ({ ...d, source: d.source as Track["source"] })),
        );
        setStatus("done");
      })
      .catch(() => setStatus("error"));
  };

  return (
    <div className="flex h-full flex-col px-8 pt-8">
      <button
        onClick={onBack}
        className="flex w-fit items-center gap-1.5 rounded-lg px-2 py-1 text-[12.5px] font-semibold text-surface-50 transition-colors hover:bg-white/5 hover:text-surface-90"
      >
        <svg
          viewBox="0 0 24 24"
          className="size-3.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M15 6l-6 6 6 6" />
        </svg>
        Back
      </button>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="grid size-20 shrink-0 place-items-center overflow-hidden rounded-2xl bg-[var(--accent-faint)]">
            {category.coverUrl ? (
              <img
                src={category.coverUrl}
                alt=""
                className="size-full object-cover"
                draggable={false}
              />
            ) : (
              <svg
                viewBox="0 0 24 24"
                className="size-8 text-[var(--accent)]"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              >
                <path d="M9 18V5l12-2v13" />
                <circle cx="6" cy="18" r="3" />
                <circle cx="18" cy="16" r="3" />
              </svg>
            )}
          </div>
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
              {activeRadio ? "Curated Genre Radio" : "Real-Time Genre Top 50"}
            </div>
            <h1 className="mt-0.5 truncate text-2xl font-bold tracking-tight text-surface-90">
              {activeRadio ? activeRadio.title : category.name}
            </h1>
            <p className="mt-1 text-[13.5px] text-surface-50">
              {activeRadio
                ? `Curated ${category.name} station — full tracks resolved automatically.`
                : `Live ${category.name} Top 50 (${region || "Global"}) — click any row to stream full audio.`}
            </p>
          </div>
        </div>

        {status === "done" && tracks.length > 0 && (
          <button
            onClick={() => playTrack(tracks[0], tracks)}
            className="flex items-center gap-2 rounded-full bg-surface-90 px-4 py-2 text-[12.5px] font-semibold text-ink-950 transition-transform hover:scale-[1.03]"
          >
            <svg viewBox="0 0 24 24" className="size-4" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
            Play {activeRadio ? "Station" : `${category.name} Top ${tracks.length}`}
          </button>
        )}
      </div>

      <div className="mt-6 min-h-0 flex-1 overflow-y-auto pb-8 pr-1">
        {radios.length > 0 && !activeRadio && (
          <div className="mb-6">
            <div className="flex items-baseline gap-2.5">
              <h3 className="text-[13px] font-bold tracking-tight text-surface-90">
                Radios
              </h3>
              <span className="text-[9.5px] font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
                Curated stations
              </span>
            </div>
            <div
              className="mt-2.5 flex snap-x snap-mandatory gap-2.5 overflow-x-auto pb-1 scrollbar-hide"
              style={RAIL_FADE}
            >
              {radios.map((r) => (
                <button
                  key={r.id}
                  onClick={() => openRadio(r)}
                  className="group relative h-24 w-36 shrink-0 snap-start overflow-hidden rounded-xl bg-[var(--accent-faint)] text-left"
                  title={`Play ${r.title}`}
                >
                  {r.pictureUrl ? (
                    <img
                      src={r.pictureUrl}
                      alt=""
                      className="absolute inset-0 size-full object-cover transition-transform duration-300 group-hover:scale-105"
                      loading="lazy"
                      draggable={false}
                    />
                  ) : (
                    <div className="absolute inset-0 grid place-items-center">
                      <svg
                        viewBox="0 0 24 24"
                        className="size-6 text-[var(--accent)]"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                      >
                        <path d="M4.9 19.1a10 10 0 010-14.2M19.1 4.9a10 10 0 010 14.2M8.5 15.5a5 5 0 010-7M15.5 8.5a5 5 0 010 7" />
                        <circle
                          cx="12"
                          cy="12"
                          r="1.2"
                          fill="currentColor"
                          stroke="none"
                        />
                      </svg>
                    </div>
                  )}
                  <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent p-2 pt-6">
                    <span className="block truncate text-[11.5px] font-semibold text-white">
                      {r.title}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {status === "loading" ? (
          <div className="flex flex-col gap-1.5">
            {Array.from({ length: 10 }).map((_, i) => (
              <div key={i} className="skeleton h-13 rounded-xl" />
            ))}
          </div>
        ) : status === "error" ? (
          <div className="flex h-full items-center justify-center">
            <p className="text-[13px] text-surface-50">
              Couldn't load this {activeRadio ? "radio" : "category"} — check
              your network.
            </p>
          </div>
        ) : tracks.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <p className="text-[13px] text-surface-50">
              No tracks available in this {activeRadio ? "radio" : "category"}.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            {activeRadio && (
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11.5px] font-medium text-surface-50">
                  Playing station:{" "}
                  <span className="text-surface-90">{activeRadio.title}</span>
                </span>
                <button
                  onClick={() => {
                    setActiveRadio(null);
                    setStatus("loading");
                    categoryTracks(category.id, category.name, region || "IE")
                      .then((list) => {
                        setTracks(
                          list.map((d) => ({
                            ...d,
                            source: d.source as Track["source"],
                          })),
                        );
                        setStatus("done");
                      })
                      .catch(() => setStatus("error"));
                  }}
                  className={clsx(
                    "rounded-full border border-white/10 px-2.5 py-1 text-[11px] font-semibold text-surface-50 transition-colors hover:border-[var(--accent-soft)] hover:text-surface-90",
                  )}
                >
                  ← Back to {category.name} Top 50
                </button>
              </div>
            )}
            {tracks.map((t, idx) => (
              <TrackRow
                key={t.id}
                track={t}
                rank={activeRadio ? undefined : idx + 1}
                queue={tracks}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
