/* Session defaults: one plain object describes the whole console. */
(function (G) {
  'use strict';
  const SPOT = [
    [4.4, 1.5],
    [2.7, 2.0],
    [1.5, 3.6],
    [6.4, 1.9],
    [7.5, 3.4],
    [3.0, 4.9],
    [5.4, 4.7],
    [7.4, 5.4],
  ];
  function track(i) {
    return {
      name: '',
      note: '',
      src: 0,
      arm: false,
      gain: 12,
      treble: 0,
      mid: 0,
      bass: 0,
      comp: 0,
      plate: 0,
      spring: 0,
      echo: 0,
      slap: 0,
      pan: 0,
      mute: false,
      solo: false,
      fader: 0.7,
      booth: false,
      x: SPOT[i][0],
      y: SPOT[i][1],
      kind: 'mic',
      gen: 0,
      takes: 0,
    };
  }
  G.newSession = (name) => ({
    v: 1,
    id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: name || 'Untitled session',
    artist: '',
    engineer: '',
    created: Date.now(),
    updated: Date.now(),
    pos: 0,
    mark: 0,
    tracks: Array.from({ length: 8 }, (_, i) => track(i)),
    room: { bleed: 0.4, size: 1, baffles: false, mx: 4.6, my: 6.0 },
    fx: {
      plateDecay: 0.5,
      plateTone: 0.5,
      plateReturn: 0.6,
      springTension: 0.5,
      springReturn: 0.6,
      echoTime: 0.45,
      echoRepeat: 0.4,
      echoReturn: 0.55,
      slapTime: 0.45,
      slapReturn: 0.6,
    },
    deck: { vari: 1, wow: 0.2, hiss: true, cans: false },
    master: { fader: 0.75, mono: true },
    lp: { on: true, warm: 0.5, glue: 0.5, level: 0.5, crackle: 0 },
    log: [],
    mixes: [],
    mixSel: null,
  });
  G.bandSession = () => {
    const s = G.newSession('House Band, Take 4');
    s.artist = 'The House Band';
    const T = s.tracks,
      set = (i, o) => Object.assign(T[i], { takes: 4 }, o);
    set(0, {
      name: 'Drums',
      note: 'One overhead, one kick',
      fader: 0.66,
      comp: 0.35,
      treble: 2,
      plate: 0.18,
    });
    set(1, { name: 'Bass', note: 'Flatwounds, amp mic', fader: 0.62, comp: 0.4, bass: 2, treble: -2 });
    set(2, { name: 'Guitar', note: 'Backbeat chops', fader: 0.57, pan: -1, spring: 0.55, mid: 1 });
    set(3, { name: 'E. piano', note: 'Tremolo on', fader: 0.57, pan: 1, comp: 0.25, plate: 0.3 });
    set(4, { name: 'Organ', note: 'Rotary, fast from bar 11', fader: 0.51, pan: 1, plate: 0.35, bass: -2 });
    set(5, {
      name: 'Lead gtr',
      note: 'Slapback in the mix',
      fader: 0.58,
      slap: 0.62,
      plate: 0.42,
      treble: 1,
    });
    set(6, { name: 'You', note: 'Open track', takes: 0, fader: 0.74, plate: 0.35, comp: 0.3 });
    set(7, {
      name: 'Room',
      note: 'Room mic, middle of the floor',
      src: 100,
      kind: 'room',
      fader: 0.56,
      comp: 0.45,
    });
    s.mark = 0;
    return s;
  };
})(globalThis);
