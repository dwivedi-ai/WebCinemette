# WebCinemette

**A lightweight movie player for Chrome that plays films straight from your disk.** Nothing is uploaded, there's no account and no server: it's a static web page that reads your files where they are, the way a desktop player would.

![The library: films from a folder, with posters made from inside each film](docs/library.png)

![The player, with subtitles found beside the film and named by language](docs/player.png)

## Why

Chrome already decodes most modern films, often in hardware. What it lacks is a player around them. WebCinemette adds that part:

- a library that remembers where you stopped
- subtitles that are found and named for you
- honest messages when a file can't play

It stays small: about 35 kB of JavaScript (gzipped) and one dependency, the icon set.

## Features

- **A library from your folders.** Add a folder, or drop one on the window, and every film in it appears, up to four folders deep.
  - Each film gets a clean title: `Free.Solo.2018.1080p.BluRay.x264-[YTS.AM].mp4` becomes "Free Solo · 2018".
  - Each card has a poster frame taken from inside the film, and details read from the file itself (4K, 2 h 40 min, 3 subtitles).
  - Films stay in alphabetical order and never reshuffle. **Continue watching** shows where you stopped.
- **Explains what it can't play, up front.** Each file is checked before it plays. For example, a film with AC3 sound says "Chrome can't play this file's sound" and offers **Play without sound**, instead of playing in silence.
- **Subtitles:**
  - Formats: SRT, WebVTT and ASS/SSA files, plus Blu-ray picture subtitles (`.sup`).
  - Tracks built into MKV files, both text and Blu-ray pictures. These are read in a background thread starting at the playhead, so the current line appears within a fraction of a second.
  - Files beside the film or in a `Subs/` folder are picked up and named for you ("Spanish", "Brazilian Portuguese", "English (SDH)").
  - Duplicates are shown once, and release-group adverts are hidden.
  - Files that aren't UTF-8 are decoded according to their language, and right-to-left scripts render correctly.
  - Size, background, and a timing shift that's remembered per film.
- **Sound.** Volume goes to 200%: the boosted half of the slider is amber, and the slider pauses at 100% so a boost is always deliberate. **Night mode** softens loud scenes and lifts quiet dialogue.
- **Small things:**
  - Resume where you stopped, with **Start over**.
  - A big jump offers **Go back**.
  - "Ends 10:42 pm" accounts for playback speed.
  - Chapter marks and names on the seek bar.
  - Picture in picture keeps the subtitles, and media keys work.

### Keyboard

| Keys | Action |
|---|---|
| Space or K | Play or pause |
| ← → | Back or forward 5 seconds |
| J L | Back or forward 10 seconds |
| 0–9 | Jump to 0–90% |
| < > | Slower or faster |
| F, P | Full screen, picture in picture |
| ↑ ↓, M | Volume, mute |
| N | Night mode |
| C | Subtitles on or off |
| G H | Show subtitles earlier or later |
| ? | All shortcuts |

## Getting started

You need [Node.js](https://nodejs.org) 22.18 or newer and **Google Chrome**.

```sh
git clone https://github.com/dwivedi-ai/WebCinemette.git
cd WebCinemette
npm install
npm run dev        # then open http://localhost:5173 in Chrome
```

Drop a film or a folder onto the window, or use **Open a movie** or **Add a folder**.

To host it yourself, run `npm run build` and serve the `dist/` folder from any static host. It must be served over HTTPS (or from `localhost`), because Chrome only lets secure pages open local folders. Your films never leave your computer either way. Everything the player remembers (folders, positions, subtitle choices) is kept in the browser's own storage on your machine.

### Browser support

WebCinemette is built for **Google Chrome** on the desktop. It uses the File System Access API to remember folders between visits, and Chrome's own decoders to play films. Other Chromium-based browsers that offer the same API, such as Edge, may work but aren't tested. Firefox and Safari aren't supported.

## What plays

The codecs are Chrome's, so what plays depends on your Chrome version, operating system and graphics hardware:

| | Usually plays | Doesn't play |
|---|---|---|
| **Containers** | MP4, MKV, WebM, MOV | AVI, WMV, FLV, MPEG-TS |
| **Video** | H.264, VP9, AV1, HEVC (where the hardware decodes it, including 4K 10-bit) | MPEG-4 Part 2 (Xvid/DivX), MPEG-2, VC-1 |
| **Audio** | AAC, Opus, MP3, FLAC, Vorbis | AC3, E-AC3, DTS, TrueHD |

When a file can't play, WebCinemette says which part (picture or sound) and why. If only the sound is the problem, it offers to play the picture without sound.

## Limits

- **Only the first audio track plays.** Chrome can't switch between audio tracks (for example, several languages) without a browser flag.
- **Chrome won't open some folders as a whole**, such as Downloads or your home folder. Add a folder inside them instead, or drop the film itself; WebCinemette tells you when this happens.
- **ASS subtitles show as plain text.** Italic, bold and top placement are kept; fonts, colours and karaoke effects are not.
- **Picture subtitles look as the disc made them**, including the disc's own colours.

## Development

```sh
npm run dev          # dev server with hot reload
npm run typecheck    # app, tests and scripts
npm test             # unit tests, then browser tests
npm run build        # typecheck + production build into dist/
```

### Tests

The tests are fast enough to run on every change:

- **Unit tests** (`test/unit`, about 0.3 s). These cover the title parser, subtitle parsing, language naming, text encodings, folder scanning and the MP4/Matroska readers. They run in Node against real files.
- **Browser tests** (`test/e2e`, about 5 s). These build the app, serve it, and drive headless Google Chrome the way a person would: dropping films and folders, playing, choosing subtitles, resuming, reaching the end, and opening files Chrome can't play.
  - Each test starts with an empty library, and any console error fails it.
  - Screenshots of failures go to `.test-artifacts/`.
  - The suite looks for Chrome in the usual places. Set `CHROME_PATH` to point it elsewhere.
  - Without Chrome the browser tests are skipped, except in CI, where they must run.

The films in `test/fixtures` are tiny synthetic test patterns, about 400 kB in total. They cover:

- an MP4 with subtitle files beside it and in `Subs/`
- an MKV with a built-in subtitle track and chapters
- a 2½-minute silent film, for resuming
- files with AC3 sound and Xvid video, which Chrome can't play

They're committed, so neither the tests nor CI need ffmpeg. To change them, edit `scripts/make-fixtures.sh` and run `npm run fixtures` (needs ffmpeg). The output is bit-exact, so unchanged fixtures don't show up in git.

[CI](.github/workflows/ci.yml) runs the typecheck, unit tests and browser tests on every push and pull request. It takes about a minute, most of it `npm ci`, and uses the Chrome that's already on GitHub's runners.

### Dev tools

These print what the player's readers see in your own files:

```sh
node scripts/probe.ts film.mkv               # container, codecs, tracks, chapters
node scripts/subs-check.ts "Film" Film.*.srt # how subtitle files are named and parsed
node scripts/pgs-check.ts film.mkv 3         # decode a Blu-ray subtitle track
node scripts/scan-timing.ts film.mkv         # how fast built-in subtitles are read
```

### Layout

| Path | What's there |
|---|---|
| `src/media/` | Byte-range readers for Matroska/WebM (EBML) and MP4, codec naming, and the "can Chrome play this?" check |
| `src/subs/` | Subtitle decoding and parsing, language naming, the Blu-ray (PGS) decoder, the built-in-track worker, and the renderer |
| `src/lib/` | Browser storage, folder scanning, titles, poster frames |
| `src/ui/` | App shell, library, player, seek bar, volume, menus, sound (Web Audio) |
| `src/styles/` | Design tokens, components, library, player |
| `test/` | Unit tests, browser tests, helpers and fixtures |
| `scripts/` | Fixture generator and dev tools |

## Design

The film is the hero:

- **Controls stay out of the way.** They appear when you reach for them and leave after a still moment.
- **Every action answers within a frame**, with a flash, a value or a moved bar. Every wait says what's happening ("Reading the file · 34%").
- **Things stay where you left them.** The library never reorders and controls never move.
- **Every jump can be undone.** Resume offers Start over, jumps offer Go back, and removing a folder has Undo and says nothing was deleted from your disk.
- **Plain words, in sentence case.** Shortcuts live in tooltips and the `?` sheet, not on screen.

Colours: each accent has one job.

- Blue marks progress and focus.
- Periwinkle is for links.
- Amber means boosted volume.
- Red means errors.

Type is [Geist](https://vercel.com/font) throughout, self-hosted.

## Contributing

Issues and pull requests are welcome. Before opening a pull request, run `npm run typecheck && npm test`. For a bug with a particular file, the output of `node scripts/probe.ts <file>` helps a lot. Please don't attach copyrighted films: a fixture made with ffmpeg reproduces most problems.

## License

[MIT](LICENSE).

- The bundled Geist fonts are under the SIL Open Font License 1.1 (`public/fonts/OFL-LICENSE.txt`).
- Icons are from [Lucide](https://lucide.dev) (ISC).
