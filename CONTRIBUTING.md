# Contributing

Issues and pull requests are welcome.

- **Stable is the reference.** Anything that behaves differently from osu! stable is a bug, unless it's listed under [Better than stable](README.md#better-than-stable). The most useful report is "in stable, X does Y; here it does Z", with the map (a link or `.osz`) and a timestamp when it matters.
- **osu!standard comes first.** It's what the maintainer maps and tests. Improvements to osu!taiko, osu!catch and osu!mania are welcome as pull requests.
- **Open an issue first** for a large change or a new feature, so we can agree it fits.
- **Match the surrounding code**: naming, comment style and structure of the file you're in. Avoid new runtime dependencies; the app ships as static files.
- **Tests**: add a Vitest test next to the code (`*.test.ts`) for parsing, judging, sync, or anything with one right answer. `.osu` round trips must stay lossless (`src/osu/fidelity.test.ts`).
- **Changelog**: if players will notice the change, add one line at the top of `src/changelog.ts`. The update toast shows it, so write it for players, and don't reword lines that have shipped (they're matched by text).
- **Before opening a pull request**: `npm run typecheck` and `npm test` must pass. `git config core.hooksPath .githooks` runs both before each commit that touches code. Keep commits focused, with one-line messages like `feat(editor): …` or `fix(play): …`.
- **No copied osu! code or files**: don't take files from an osu! install, or code from GPL projects such as Mapping Tools; reimplement from behaviour. MIT code from ppy/osu and assets from ppy/osu-resources are fine, with attribution in [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).

How the code is organised is in [docs/architecture.md](docs/architecture.md).
