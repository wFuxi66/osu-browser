# osu!browser

osu! (stable) in a browser tab: map and play on any laptop, tablet or phone, with nothing to install.

**[Open osu!browser](https://osu-browser.vercel.app)**

![The main menu](docs/images/menu.jpg)

| Editor | Song select |
| --- | --- |
| ![The editor](docs/images/editor.jpg) | ![Song select](docs/images/song-select.jpg) |
| **On a phone** | **Test play** |
| ![The editor on a phone](docs/images/phone.jpg) | ![Test play with the Auto mod](docs/images/play.jpg) |

Drop an mp3 to start a new map, or open an `.osz` or a beatmap folder to edit or play it. When you're done, export the `.osz` and open it in osu!. Uploading to the osu! website isn't supported; use the real client for that.

It follows stable's flow and shortcuts. Like stable, nothing autosaves: Ctrl+S keeps the map in your browser, and leaving with unsaved changes asks first. Two things are optional: connecting Google Drive to have your maps on every computer, and logging in with osu! to sign new maps with your name.

## Better than stable

- **Runs anywhere**, installs as an app and works offline.
- **Made for touch too**: a phone layout built around the largest possible playfield, and a toolbox where you choose which tools stay on screen. Play with one finger, or aim with one and tap with others.
- **Your maps follow you** with optional Google Drive sync. A map changed in two places keeps both versions.
- **osu!direct without supporter**: search, preview and download sets, plus your own maps when logged in.
- **Mapping tools built in**: Slider Completionator, Slider Merger, slider to stream, and handles to scale or rotate a selection.
- **More to see while mapping**: timeline waveform, slider length and velocity, and another difficulty as a faint reference.
- **AiMod stays open** and updates as you edit.
- **Star ratings that match the website**, for all four modes.
- **Any background video plays**, `.avi` and `.flv` included.
- **Every editor shortcut can be rebound**, and letters follow your keyboard layout.
- **Recently deleted**: deleted sets and difficulties can be restored for 30 days.

Not there yet: osu!catch maps can be edited and previewed with autoplay, but not played.

## Open maps from osu.ppy.sh

Put `osu-browser.vercel.app` in place of `osu.ppy.sh` in a beatmap or discussion link and that difficulty opens in the editor. Or get there in one click:

- **Userscript**: with [Tampermonkey](https://www.tampermonkey.net/) or Violentmonkey, install [osu-browser.user.js](https://osu-browser.vercel.app/osu-browser.user.js) for an "Edit in osu!browser" button on beatmap pages.
- **Bookmarklet**: bookmark `javascript:location.href='https://osu-browser.vercel.app'+location.pathname+location.hash` and click it on a beatmap page.

## Running locally

Requires Node.js 22.18 or later.

```sh
npm install
npm run dev     # http://localhost:5173
```

`npm test` runs the tests, `npm run typecheck` checks the types, and `npm run build` then `npm start` serves the built app.

- [Contributing](CONTRIBUTING.md): issues and pull requests are welcome
- [Architecture](docs/architecture.md): how the code is organised
- [Self-hosting](docs/self-hosting.md): Vercel or Docker, osu! login and Drive sync
- [Security](SECURITY.md): how to report a problem

## Credits

- **Samples and the osu!default skin**: hitsounds, gameplay samples (`spinnerspin.wav`, `combobreak.mp3`, `applause.mp3`, …) and skin images are from [ppy/osu-resources](https://github.com/ppy/osu-resources), unmodified.
- **Star ratings and slider paths**: a TypeScript port of the difficulty calculators in [ppy/osu](https://github.com/ppy/osu) (lazer 2026.730.0, which is what osu.ppy.sh runs), with lazer's `SliderPath` and [osu-framework](https://github.com/ppy/osu-framework)'s `PathApproximator`, in single precision.
- **Mapping tools**: Slider Completionator and Slider Merger behave like the tools of the same names in OliBomby's [Mapping Tools](https://github.com/OliBomby/Mapping_Tools). They're written from scratch; no code is taken from it.
- **Video conversion**: [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) (FFmpeg with libx264).
- **Beatmap mirrors**: [osu.direct](https://osu.direct) (search and downloads), [nerinyan](https://nerinyan.moe) and [catboy.best](https://catboy.best) (downloads).
- **Font**: [Ubuntu](https://design.ubuntu.com/font), standing in for stable's Aller. Icons are drawn in SVG.
- **Maps in the screenshots**: KIRARI MAGIC SHOW, THE BEAT GARDEN - Escort and [Evil Neuro - Neurotoxin](https://osu.ppy.sh/beatmapsets/2656998), all hosted by Fuxi66. Songs and artwork belong to their owners.
- Built with [React](https://react.dev), [Vite](https://vite.dev), [Hono](https://hono.dev) and [JSZip](https://stuk.github.io/jszip/).

No files are copied from an osu! install. This project isn't affiliated with or endorsed by ppy Pty Ltd.

## Licence

The code is under the [MIT License](LICENSE). Some parts keep their own licences (full texts in [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)):

| What | Where | Licence |
| --- | --- | --- |
| osu!browser | everything not listed below | MIT |
| Code ported from ppy/osu and osu-framework | `src/osu/difficulty/`, slider path maths | MIT (ppy Pty Ltd) |
| Samples and osu!default skin from osu-resources | `public/samples`, `public/skins/default` | CC BY-NC 4.0, non-commercial (see the `ATTRIBUTION.md` files there) |
| FFmpeg build used by the video converter | `@ffmpeg/core`, from npm, unmodified | GPL-2.0-or-later |
| Ubuntu font | `@fontsource/ubuntu` | Ubuntu Font Licence |

Because of the CC BY-NC assets, a deployment that includes them can't be used commercially. osu! is a trademark of ppy Pty Ltd.
