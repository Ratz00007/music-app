# Dholak

Dholak is a Windows desktop music player built with Tauri 2, React, TypeScript, and Rust. It combines search and discovery across several catalogs with a persistent queue, local library, downloads, and live radio.

## Features

- Search YouTube, Deezer, Audius, Jamendo, and Internet Archive.
- Browse charts, genres, mood collections, and live radio stations.
- Use a two-deck player with queue controls, crossfade, radio continuation, equalizer presets, and a sleep timer.
- Save favorites and playlists, restore the playback queue, and download supported audio streams for offline playback.
- View lyrics and switch between the audio stage and a YouTube video.
- Use the command palette, keyboard shortcuts, dark theme, and artwork-driven accent colors.

## Requirements

- Node.js 22.12 or newer and npm.
- Rust installed through rustup for the Tauri desktop app and Rust tests.
- A Jamendo client ID only if you want to search Jamendo.

## Run

```sh
npm install
npm run tauri dev
```

For a frontend-only production build:

```sh
npm run build
```

## Checks

```sh
npm test
npm run test:backend
npm run test:all
```

The frontend tests use Node's built-in test runner and TypeScript type stripping. The Rust test suite runs through Cargo.

## Downloads and service availability

Downloads are stored in `Downloads/Dholak`. Dholak keeps the detected audio container and refuses unknown formats, unsupported hosts, non-audio responses, and files larger than 512 MB. Streaming and discovery rely on third-party catalogs and YouTube-compatible services, so availability and playback quality can change when those services change.

## Project layout

- `src/components/` contains the React views and controls.
- `src/stores/player.ts` coordinates player state and the audio engine; stream resolution, session persistence, and shared track types live under `src/stores/player/`.
- `src-tauri/src/search.rs` contains search providers and search orchestration.
- `src-tauri/src/downloads.rs` validates and writes offline downloads.
- `src-tauri/src/youtube.rs` handles YouTube search and stream resolution.
- `DESIGN.md` documents the visual system.
