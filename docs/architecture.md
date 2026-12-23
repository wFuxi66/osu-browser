# Architecture

A static single-page app with a small, optional API beside it. Maps, scores, skins and settings live in the browser; the server only handles sign-ins and osu! API lookups.

**Frontend** (`src/`, Vite + React + TypeScript, built to static files)

| Folder | What's in it |
| --- | --- |
| `src/osu/` | The beatmap format: `.osu` parser and lossless serializer, timing, slider curves, stacking, `.osb` storyboards, MD5 checksums, star rating calculators (`difficulty/`, ported from lazer) |
| `src/menu/` | Main menu (the cookie) and Now Playing |
| `src/songselect/` | Song select carousel, search filters, osu!direct panel, Recently deleted |
| `src/play/` | Gameplay: osu!standard, osu!taiko and osu!mania judging and scoring, mods, HUD, ranking screen, local scores |
| `src/editor/` | The editor: state and undo (`store.ts`), playfield and timeline rendering, compose/design/timing tools, storyboard editor, AiMod, shortcuts, video playback and conversion |
| `src/audio/` | Music clock with sample-exact seeking (decoded in a worker), hitsounds, waveform |
| `src/skin/` | Skin loading (`.osk`, skin folders, osu!default) and the cursor |
| `src/project/` | Opening and saving sets: `.osz`/folder import, IndexedDB storage, mirror downloads, osu.ppy.sh deep links, Google Drive sync (`drive.ts`, `cloud.ts`, `syncpack.ts`) |
| `src/ui/` | Options panel, Windows-style dialogs, volume overlay, screen transitions, touch controls |
| `src/pwa/` | Service worker (offline, update toast) and "Install as an app" |
| `src/changelog.ts` | Player-facing "What's new" lines |

**API** (`server/app.ts`): a small Hono app for osu! OAuth, osu! API lookups (a set's status, your uploaded maps) and the Google Drive sign-in. It runs as a Vercel Function (`api/index.ts`) or as a plain Node server (`server/index.ts`, used by `npm run dev` and Docker). Without OAuth configured, everything else still works.

**No database**: the osu! login session and the Google refresh token are AES-GCM encrypted httpOnly cookies (`server/seal.ts`), keyed from the OAuth client secrets, so the server is stateless.

**Security headers**: every response carries a Content-Security-Policy (scripts only from the app's own files), `frame-ancestors 'none'` and `nosniff`. The list is in `server/headers.ts` for the Node server and repeated in `vercel.json` for Vercel; `server/headers.test.ts` fails if they drift apart. A new script, worker or wasm source needs adding there, or the browser blocks it.

**Storage**: beatmaps are never stored on the server. Ctrl+S keeps them in the browser (IndexedDB) and, with Google Drive connected, syncs them straight from the browser to the user's own Drive, one file per set in an "osu-browser" folder. Only the `drive.file` scope is used, so the app sees nothing but its own files; the server (`server/drive.ts`) only does the OAuth code exchange and hands out short-lived access tokens. Sets published on osu! (BeatmapSetID > 0) sync as a few KB: the `.osu` files, any file that differs from what the mirrors serve (checked by SHA-256), and a manifest of the rest, which another device downloads again from the mirrors (`src/project/syncpack.ts`). Original maps, and sets the mirrors don't have, sync as a full `.osz` that also opens in osu!.

## Opening published maps

Song select's "Open a beatmap from osu.ppy.sh" accepts an `osu.ppy.sh/beatmapsets/…` link. The official API doesn't let third-party apps download beatmapsets, so the browser downloads them directly from public mirrors that allow CORS: osu.direct first, then nerinyan. When the app runs on the Node server, it also falls back to a server-side proxy that adds catboy.best. That proxy isn't deployed on Vercel. The "Search & download beatmaps" panel uses osu.direct's search API (also CORS-enabled) and the same downloads.
