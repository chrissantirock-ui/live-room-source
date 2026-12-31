# Live Room

An 8-track tape studio in the browser, built around how records were made in the 1960s and 70s: a band in one room, whole takes, and a mix you perform by hand.

![Live Room icon](img/icon-192.png)

- **One room.** Place players and a room mic on a floor plan. Distance sets how much each instrument bleeds into the other mics.
- **Tape.** Saturation, wow and flutter, hiss, varispeed of ±10%, and highs that soften with every bounce.
- **Console.** Three-band EQ, tube-style compression and a VU meter on each track, with plate reverb, spring reverb, tape echo and slapback.
- **Live mixdown.** The app records your fader moves as the tape plays. There is no automation.
- **LP master.** A cutting chain with optional crackle. The Export button in Mastering cuts the master as a 24-bit, 48 kHz WAV (or CD-quality 44.1 kHz, 16-bit), an MP3 preview for sharing, and stems — every track as its own WAV, all the same length and start-aligned, so a session drops into Pro Tools, Logic or any other DAW track by track.
- **No waveform editing, copy-paste or undo.** You commit to takes.

It is an installable web app. Recordings stay on your device, and it needs no account or server.

## Run it

You need [Node.js](https://nodejs.org) 18 or newer.

```sh
npm install
npm start
```

Open http://localhost:8123. There is no build step: edit a file and reload. If an old version keeps appearing, unregister the service worker in your browser's developer tools.

Browsers allow the microphone only on `localhost` or over HTTPS, so testing on a phone needs an HTTPS address.

## Host it

Upload the folder to any static host with HTTPS. On GitHub, open Settings, then Pages, and deploy from the root of the `main` branch.

## Known limits

- Tested in desktop Chromium with a simulated microphone. Reports from real iPhones, iPads and Android devices are welcome.
- A reel holds 8 minutes.
- Recording several players to separate tracks at once needs a multi-input audio interface.
- Run Sync once per setup so overdubs line up.

## Contribute

See [CONTRIBUTING.md](CONTRIBUTING.md) for how the code is organised and how to send a change.

## License

The code is under the [MIT License](LICENSE). The MP3 preview uses lamejs (`js/vendor/lame.min.js`), which is under the LGPL-3.0. The fonts (Barlow Semi Condensed, Courier Prime and Covered By Your Grace) are under the SIL Open Font License; see [fonts/licenses](fonts/licenses).
