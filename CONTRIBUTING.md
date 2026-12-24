# Contributing to Live Room

Bug reports, device reports and changes are welcome. For a large feature, open an issue first so the approach can be agreed before you build it.

## What fits

Live Room recreates a 1960s and 70s studio, and its limits are deliberate. Eight tracks, no waveform editing, no copy-paste, no automation, and effects from that era only. Changes that respect those limits are the easiest to accept.

Good places to start:

- Testing on iPhone, iPad and Android, especially recording, Sync and long sessions
- Tuning the tape, room, reverb and compressor by ear
- Accessibility and translations
- Backing up a session to a file and restoring it

## Where things are

| File | What it does |
| --- | --- |
| `js/engine.js` | All the audio: tape, room, console strips, effects, transport, bounce, mixdown and LP mastering |
| `js/app.js` | Screens, dialogs, microphone, saving and export |
| `js/controls.js` | Knobs, faders, switches, VU meters and reels |
| `js/state.js` | Default settings for a new session |
| `js/band.js` | The synthesised house band demo |
| `js/store.js` | On-device storage |
| `css/style.css` | The look and the phone, tablet and desktop layouts |
| `sw.js` | Offline support |

The engine runs in an AudioWorklet, separate from the page. The page sends it commands such as `{ type: 'play' }` or a changed setting, `{ type: 'p', k: 'tracks.0.fader', v: 0.7 }`. The engine posts back meters, position and recorded audio. The commands are listed in `cmd()` in `js/engine.js`.

To add a knob:

1. Add its default to `js/state.js`.
2. Add the control in `js/app.js`, using the same setting path.
3. Read the value in `js/engine.js`, and handle it in `param()` if a filter or effect must be recalculated.

## Rules for the audio code

- Avoid creating arrays or objects inside `process()`. Garbage collection there causes dropouts.
- Keep feedback paths below a gain of 1.
- Check any change in mono as well as stereo.

## Before you send a change

```sh
npm run format
npm test
```

`npm test` prints audio measurements and writes `mix.wav` and `master.wav` to `tests/output` so you can listen. It fails if overdubs stop lining up or the master clips. Compare the other numbers before and after your change.

For interface changes, also run the browser tests while `npm start` is running in another terminal:

```sh
npx playwright install chromium
npm run test:browser
```

They fail on page errors and save screenshots to `tests/output`. Look at the screenshots for each screen size.

If you change any file the app loads, raise the version at the top of `sw.js` (`live-room-1` to `live-room-2`). Without that, people who installed the app keep the old version. New files also need adding to the list there.

By contributing, you agree that your work is released under the MIT License.
