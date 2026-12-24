(function () {
  'use strict';
  const { SR, CH, CR, MAXS, NT, LPMaster } = LiveRoomDSP,
    $ = (s) => document.querySelector(s),
    h = window.h,
    svg = window.svg;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v),
    time = (s) => {
      s = Math.max(0, s);
      return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    };
  let S = null,
    ctx = null,
    node = null,
    stream = null,
    micSrc = null,
    inputs = 1,
    sel = 0,
    micDenied = '';
  let live = {
    pos: 0,
    mode: 'stop',
    sp: 0,
    rec: false,
    mix: false,
    bounce: false,
    deck: -1,
    m: new Float32Array(NT + 2),
    gr: [],
  };
  let cov = Array.from({ length: NT }, () => null),
    pendingMix = null,
    busy = false,
    latency = parseFloat(Prefs.get('lat')) || 0,
    lastExport = null,
    booted = false;

  /* ---------- state ---------- */
  const binds = new Map();
  const get = (p) => p.split('.').reduce((o, k) => (o == null ? o : o[k]), S);
  const paint = (p) => {
    const a = binds.get(p);
    if (!a) return;
    const v = get(p);
    for (const b of [...a]) {
      if (b.seen && !b.el.isConnected) {
        a.delete(b);
        continue;
      }
      if (b.el.isConnected) b.seen = true;
      b.fn(v);
    }
  };
  function set(p, v) {
    if (!S) return;
    const k = p.split('.');
    let o = S;
    for (let i = 0; i < k.length - 1; i++) o = o[k[i]];
    if (o[k[k.length - 1]] === v) return;
    o[k[k.length - 1]] = v;
    send({ type: 'p', k: p, v });
    paint(p);
    save();
  }
  UI.api = {
    get,
    set,
    bind(p, el, fn) {
      if (!binds.has(p)) binds.set(p, new Set());
      binds.get(p).add({ el, fn, seen: false });
      fn(get(p));
    },
  };
  const refresh = () => {
    for (const p of binds.keys()) paint(p);
  };
  const send = (m, t) => {
    if (node) node.port.postMessage(m, t || []);
  };
  let saveT = 0,
    saveErr = false;
  const save = () => {
    clearTimeout(saveT);
    saveT = setTimeout(saveNow, 500);
  };
  function saveNow() {
    clearTimeout(saveT);
    if (!S) return Promise.resolve();
    S.updated = Date.now();
    S.pos = live.pos;
    return Store.put('meta/' + S.id, JSON.stringify(S)).catch(storeFail);
  }
  const storeFail = () => {
    if (saveErr) return;
    saveErr = true;
    say('This device is out of storage space. Delete an old reel from the shelf, then record again.', true);
  };
  let sayT = 0,
    hold = 0;
  function say(t, warn) {
    hold = Date.now() + 5000;
    const e = $('#say');
    if (!e) return;
    e.textContent = t;
    e.classList.toggle('warn', !!warn);
    clearTimeout(sayT);
    if (!warn)
      sayT = setTimeout(() => {
        e.textContent = idle();
      }, 7000);
  }
  const idle = () =>
    !S
      ? 'Pick a reel to start'
      : live.mix
        ? 'Rolling. Ride the faders.'
        : live.bounce
          ? 'Bouncing. Ride the faders.'
          : live.rec
            ? 'Recording'
            : S.tracks.some((t) => t.arm)
              ? 'Armed: ' +
                S.tracks
                  .map((t, i) => (t.arm ? i + 1 : 0))
                  .filter(Boolean)
                  .join(', ')
              : 'Arm a track to record';
  const end = () => {
    let m = 0;
    cov.forEach((c) => {
      if (c)
        for (let i = c.length - 1; i > 0; i--)
          if (c[i]) {
            m = Math.max(m, (i + 1) << CR);
            break;
          }
    });
    return m;
  };
  const tname = (i) => S.tracks[i].name || `Track ${i + 1}`;

  /* ---------- dialogs ---------- */
  const dlg = $('#dlg');
  function dialog(title, body, keys, o = {}) {
    dlg.replaceChildren(
      h(
        'form',
        { method: 'dialog', on: { submit: (e) => e.preventDefault() } },
        h('h2', { id: 'dlg-title' }, title),
        h('div', { class: 'dlg-body' }, body),
        h(
          'div',
          { class: 'dlg-keys' },
          keys.map((k) =>
            h(
              'button',
              {
                type: 'button',
                class: 'key ' + (k.cls || ''),
                disabled: !!k.off,
                'data-testid': k.id || null,
                on: {
                  click: () => {
                    if (!k.stay) dlg.close();
                    k.go && k.go();
                  },
                },
              },
              k.t,
            ),
          ),
        ),
      ),
    );
    dlg.className = o.cls || '';
    dlg.dataset.lock = o.lock ? '1' : '';
    if (!dlg.open) dlg.showModal();
  }
  dlg.addEventListener('cancel', (e) => {
    if (dlg.dataset.lock) e.preventDefault();
  });

  /* ---------- audio ---------- */
  async function boot() {
    if (ctx) {
      if (ctx.state !== 'running') await ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || !window.AudioWorkletNode)
      throw new Error(
        'This browser cannot run the tape machine. Use a current version of Safari, Chrome, Edge or Firefox.',
      );
    try {
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
    } catch (e) {}
    const c = new AC({ latencyHint: 'interactive', sampleRate: 48000 });
    const resume = c.resume().catch(() => {});
    try {
      await c.audioWorklet.addModule('js/engine.js');
    } catch (e) {
      const t = await (await fetch('js/engine.js')).text();
      await c.audioWorklet.addModule(URL.createObjectURL(new Blob([t], { type: 'text/javascript' })));
    }
    node = new AudioWorkletNode(c, 'live-room', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    node.port.onmessage = (e) => onEngine(e.data);
    node.onprocessorerror = () =>
      say('The tape machine stopped unexpectedly. Reload the page; your tape is saved.', true);
    node.connect(c.destination);
    ctx = c;
    c.onstatechange = () => {
      if (c.state !== 'running' && (live.mode === 'play' || live.deck >= 0))
        say('Audio was interrupted. Press Play to carry on.', true);
    };
    sendLat();
    await Promise.race([resume, new Promise((r) => setTimeout(r, 800))]);
  }
  function sendLat() {
    const guess = ctx ? (ctx.outputLatency || ctx.baseLatency || 0.02) + 0.018 : 0.04;
    send({ type: 'lat', v: latency || guess });
    return latency || guess;
  }
  async function openMic() {
    if (stream && stream.active) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      micFail('This page has no microphone access here. Open the app in its own browser tab over HTTPS.');
      return false;
    }
    try {
      try {
        if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
      } catch (e) {}
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: { ideal: 8 },
        },
      });
      await boot();
      if (micSrc) micSrc.disconnect();
      micSrc = ctx.createMediaStreamSource(stream);
      micSrc.connect(node);
      const st = stream.getAudioTracks()[0].getSettings();
      inputs = clamp(st.channelCount || 1, 1, 8);
      stream.getAudioTracks()[0].onended = () => {
        stream = null;
        say('The microphone was disconnected.', true);
      };
      sendLat();
      buildSources();
      return true;
    } catch (e) {
      stream = null;
      micFail(
        e.name === 'NotAllowedError' || e.name === 'SecurityError'
          ? 'Microphone access is turned off for this page. If you are in a preview window, open the app in its own tab. Otherwise allow the microphone in your browser settings and arm the track again.'
          : e.name === 'NotFoundError'
            ? 'No microphone was found. Plug one in, then arm the track again.'
            : 'The microphone could not start: ' + e.message,
      );
      return false;
    }
  }
  const micFail = (t) => dialog('No microphone', h('p', {}, t), [{ t: 'Close' }]);

  function onEngine(d) {
    if (d.e === 'm') {
      const was = live.mode + live.rec + live.mix + live.bounce;
      live.m = d.m;
      live.pos = d.pos;
      live.mode = d.mode;
      live.sp = d.sp;
      live.rec = d.rec;
      live.mix = d.mix;
      live.bounce = d.bounce;
      live.deck = d.deck;
      live.gr = d.gr;
      if (was !== live.mode + live.rec + live.mix + live.bounce) lamps();
    } else if (d.e === 'chunk') Store.put(`tape/${S.id}/${d.t}/${d.c}`, d.buf).catch(storeFail);
    else if (d.e === 'cov') {
      cov[d.t] = d.a;
      Store.put(`cov/${S.id}/${d.t}`, d.a.buffer).catch(storeFail);
      drawTape();
    } else if (d.e === 'take') onTake(d);
    else if (d.e === 'mixchunk') {
      const m = pendingMix;
      if (m) {
        Store.put(`mix/${S.id}/${m.id}/${d.c}L`, d.L).catch(storeFail);
        if (!m.mono) Store.put(`mix/${S.id}/${m.id}/${d.c}R`, d.R).catch(storeFail);
        m.chunks = d.c + 1;
      }
    } else if (d.e === 'mix') {
      const m = pendingMix;
      pendingMix = null;
      if (!m) return;
      m.len = d.len;
      S.mixes.push(m);
      S.mixSel = m.id;
      note(`${m.name} printed, ${m.mono ? 'mono' : 'stereo'}, ${time(d.len / SR)}`);
      buildMixes();
      view('master');
      say(`${m.name} is done. Press Play to hear the record.`);
    } else if (d.e === 'deckend') {
      live.deck = -1;
      lamps();
    } else if (d.e === 'cal') onCal(d.buf);
    else if (d.e === 'rec') {
      live.rec = d.on;
      lamps();
    }
  }
  function onTake(d) {
    if (d.to - d.from < 2000 && !d.bounce) return;
    const span = `${time(d.from / SR)} to ${time(d.to / SR)}`;
    if (d.bounce) {
      const b = d.bounce,
        T = S.tracks[b.dst],
        gen = Math.max(...b.src.map((i) => S.tracks[i].gen)) + 1;
      const nm = b.src.map((i) => S.tracks[i].name || i + 1).join(' + ');
      Object.assign(T, {
        gen,
        kind: 'bounce',
        takes: 1,
        name: nm.length > 22 ? `Bounce ${b.src.map((i) => i + 1).join('+')}` : nm,
        note: `Bounced from ${b.src.map((i) => i + 1).join(', ')}`,
        src: T.src,
        arm: false,
        treble: 0,
        mid: 0,
        bass: 0,
        comp: 0,
        plate: 0,
        spring: 0,
        echo: 0,
        slap: 0,
        mute: false,
        solo: false,
        fader: 0.75,
        pan: 0,
      });
      b.src.forEach((i) => {
        S.tracks[i].mute = true;
        S.tracks[i].solo = false;
      });
      send({ type: 'init', state: S });
      refresh();
      buildSheet();
      note(`Bounced ${b.src.map((i) => i + 1).join(', ')} to track ${b.dst + 1}. Generation ${gen + 1}.`);
      say(`Bounce done. ${b.src.map((i) => i + 1).join(', ')} muted and free to reuse.`);
      save();
      return;
    }
    for (const l of d.list) {
      const T = S.tracks[l.t];
      T.takes++;
      T.kind = l.k;
      T.gen = 0;
    }
    const punch = d.from > 4800;
    note(
      `${punch ? 'Punch-in' : 'Take ' + Math.max(...d.list.map((l) => S.tracks[l.t].takes))} on ${d.list.map((l) => tname(l.t)).join(', ')}, ${span}`,
    );
    buildSheet();
    save();
  }
  function note(t) {
    S.log.push({ t: Date.now(), x: t });
    if (S.log.length > 200) S.log.shift();
    buildLog();
    save();
  }

  /* ---------- transport ---------- */
  const locked = () => {
    if (live.mix || live.bounce) {
      say('The machine is printing. Press Stop first.', true);
      return true;
    }
    return false;
  };
  const T = {
    async play() {
      if (!S) return shelf();
      await boot();
      if (locked()) return;
      if (document.body.dataset.view === 'master' && S.mixSel) return playMix();
      send({ type: 'play' });
    },
    stop() {
      if (live.deck >= 0) send({ type: 'deckstop' });
      send({ type: 'stop' });
    },
    async rec() {
      if (!S) return shelf();
      await boot();
      if (locked()) return;
      if (live.rec) {
        send({ type: 'rec', on: false });
        return;
      }
      if (!S.tracks.some((t) => t.arm)) {
        view('console');
        say('Arm a track first: press its red Rec button.', true);
        return;
      }
      if (S.tracks.some((t) => t.arm && t.src !== 100) && !(await openMic())) return;
      if (live.pos >= MAXS - SR) return say('End of the reel. Rewind to record.', true);
      wake();
      send({ type: 'rec', on: true });
    },
    wind(d) {
      if (!S || locked()) return;
      if (live.mode === 'wind') send({ type: 'stop' });
      else send({ type: 'wind', dir: d });
    },
    zero() {
      if (!S || locked()) return;
      send({ type: 'locate', pos: 0 });
    },
    mark() {
      if (!S) return;
      S.mark = live.pos;
      save();
      say(`Cue mark set at ${time(live.pos / SR)}.`);
      $('#cue').disabled = false;
    },
    cue() {
      if (!S || locked()) return;
      send({ type: 'locate', pos: S.mark || 0 });
    },
  };
  let wl = null;
  async function wake() {
    try {
      if (navigator.wakeLock && !wl) {
        wl = await navigator.wakeLock.request('screen');
        wl.addEventListener('release', () => {
          wl = null;
        });
      }
    } catch (e) {}
  }
  function buildTransport() {
    const ic = (d) => svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('path', { d }));
    const K = (id, label, d, go, cls = '') =>
      h(
        'button',
        {
          type: 'button',
          class: 'pkey ' + cls,
          id,
          'data-testid': 'transport-' + id,
          'aria-label': label,
          title: label,
          on: { click: go },
        },
        ic(d),
        h('span', { 'aria-hidden': 'true' }, label),
      );
    $('#transport').append(
      h(
        'div',
        { class: 'readout' },
        h('div', { class: 'counter', id: 'counter', role: 'timer', 'aria-label': 'Tape counter' }),
        h('p', { id: 'say', role: 'status', 'aria-live': 'polite' }, idle()),
      ),
      h(
        'div',
        { class: 'keys' },
        K('zero', 'Zero', 'M5 5h3v14H5zM20 5v14L9 12z', T.zero),
        K('rew', 'Rewind', 'M12 5v14L3 12zM21 5v14l-9-7z', () => T.wind(-1)),
        K('stop', 'Stop', 'M6 6h12v12H6z', T.stop),
        K('play', 'Play', 'M6 4l14 8-14 8z', T.play),
        K('ffwd', 'Forward', 'M12 5v14l9-7zM3 5v14l9-7z', () => T.wind(1)),
        K('rec', 'Record', 'M12 5a7 7 0 1 0 0 14a7 7 0 1 0 0-14', T.rec, 'rec'),
      ),
      h(
        'div',
        { class: 'cues' },
        h(
          'button',
          { type: 'button', class: 'textkey', 'data-testid': 'button-mark', on: { click: T.mark } },
          'Set cue',
        ),
        h(
          'button',
          { type: 'button', class: 'textkey', id: 'cue', 'data-testid': 'button-cue', on: { click: T.cue } },
          'Go to cue',
        ),
      ),
    );
    const c = $('#counter');
    for (let i = 0; i < 5; i++) c.append(i === 2 ? h('b', { class: 'colon' }, ':') : h('b', {}, '0'));
  }
  /* Bring the faders above the transport when a mix or bounce starts, so there is something to ride. */
  function frameFaders() {
    requestAnimationFrame(() => {
      const b = $('.bank').getBoundingClientRect(),
        bar = $('#transport').getBoundingClientRect().top;
      window.scrollTo({ top: Math.max(0, scrollY + b.bottom - bar + 12), behavior: 'instant' });
    });
  }
  function lamps() {
    const on = (id, v) => $('#' + id).classList.toggle('on', v);
    on('play', live.mode === 'play' || live.deck >= 0);
    on('rec', live.rec);
    on('rew', live.mode === 'wind' && live.sp <= 0);
    on('ffwd', live.mode === 'wind' && live.sp > 0);
    document.body.classList.toggle('is-rec', live.rec);
    const pr = live.mix || live.bounce,
      was = document.body.classList.contains('is-print');
    document.body.classList.toggle('is-print', pr);
    if (pr && !was) frameFaders();
    const e = $('#say');
    if (live.rec || pr || (Date.now() > hold && (!e.classList.contains('warn') || live.mode === 'play'))) {
      e.classList.remove('warn');
      e.textContent = idle();
    }
    $('#rec').setAttribute('aria-pressed', String(live.rec));
    const mp = $('#mixplay');
    if (mp) mp.textContent = live.deck >= 0 ? 'Stop' : 'Play the record';
    if (live.mode !== 'play' && live.deck < 0 && wl) wl.release().catch(() => {});
  }

  /* ---------- studio ---------- */
  const pct = (v) => Math.round(v * 100) + '%',
    dbf = (v) => (v > 0 ? '+' : '') + v.toFixed(1) + ' dB';
  const KN = {
    gain: ['Rec level', 0, 48, 12, (v) => '+' + v.toFixed(0) + ' dB'],
    comp: ['Compress', 0, 1, 0, pct],
    treble: ['Treble', -12, 12, 0, dbf, 0],
    mid: ['Mid', -12, 12, 0, dbf, 0],
    bass: ['Bass', -12, 12, 0, dbf, 0],
    plate: ['Plate', 0, 1, 0, pct],
    spring: ['Spring', 0, 1, 0, pct],
    echo: ['Echo', 0, 1, 0, pct],
    slap: ['Slap', 0, 1, 0, pct],
  };
  const kn = (i, k, big) =>
    UI.knob({
      path: `tracks.${i}.${k}`,
      label: KN[k][0],
      min: KN[k][1],
      max: KN[k][2],
      def: KN[k][3],
      fmt: KN[k][4],
      detent: KN[k][5],
      name: `Track ${i + 1} ${KN[k][0]}`,
      big,
      id: `${k}-${i + 1}${big ? '-d' : ''}`,
      cls: 'k-' + k,
    });
  const armKey = (i) =>
    UI.lamp(`tracks.${i}.arm`, 'Rec', `Arm track ${i + 1} for recording`, 'arm', async (on) => {
      if (!S) return false;
      if (live.rec || locked()) {
        say('Stop recording before changing tracks.', true);
        return false;
      }
      await boot();
      if (on && S.tracks[i].src !== 100 && !(await openMic())) return false;
      if (on && S.tracks[i].src === 100)
        say('Room mic armed. It records everything else in the room, live or on tape.');
    });
  const muteKey = (i) => UI.lamp(`tracks.${i}.mute`, 'M', `Mute track ${i + 1}`, 'mute'),
    soloKey = (i) => UI.lamp(`tracks.${i}.solo`, 'S', `Solo track ${i + 1}`, 'solo');
  const srcs = new Set();
  function srcSel(i) {
    const s = h('select', {
      class: 'src',
      'aria-label': `Track ${i + 1} source`,
      'data-testid': 'select-source-' + (i + 1),
      on: {
        change: async (e) => {
          const v = +e.target.value;
          if (live.rec) {
            e.target.value = S.tracks[i].src;
            return;
          }
          set(`tracks.${i}.src`, v);
          if (S.tracks[i].arm && v !== 100 && !(await openMic())) set(`tracks.${i}.arm`, false);
          if (v === 100)
            S.tracks.forEach((t, j) => {
              if (j !== i && t.src >= 100) set(`tracks.${j}.src`, 0);
            });
          if (v >= 100 && !S.tracks[i].name) set(`tracks.${i}.name`, 'Room');
        },
      },
    });
    const fill = () => {
      const v = S ? S.tracks[i].src : 0;
      s.replaceChildren(
        ...Array.from({ length: Math.max(inputs, v < 100 ? v + 1 : 1) }, (_, k) =>
          h('option', { value: String(k) }, inputs > 1 ? `Mic ${k + 1}` : 'Mic'),
        ),
        h('option', { value: '100' }, 'Room'),
        h('option', { value: '101' }, 'Room + mic'),
      );
      s.value = String(v);
    };
    srcs.add({ s, fill });
    fill();
    UI.api.bind(`tracks.${i}.src`, s, (v) => {
      if (v < 100 && !s.querySelector(`option[value="${v}"]`)) fill();
      s.value = String(v);
    });
    return s;
  }
  const buildSources = () => {
    for (const x of srcs) x.s.isConnected ? x.fill() : srcs.delete(x);
  };
  const panSw = (i) =>
    UI.choice(`tracks.${i}.pan`, `Track ${i + 1} position`, [
      [-1, 'L', 'Left'],
      [0, 'C', 'Centre'],
      [1, 'R', 'Right'],
    ]);
  const label = (i) => {
    const e = h('input', {
      class: 'tapelabel',
      maxlength: '24',
      'aria-label': `Track ${i + 1} name`,
      placeholder: `Track ${i + 1}`,
      'data-testid': 'input-name-' + (i + 1),
      on: { input: () => set(`tracks.${i}.name`, e.value) },
    });
    UI.api.bind(`tracks.${i}.name`, e, (v) => {
      if (e.value !== v) e.value = v;
    });
    return e;
  };
  const vus = [];
  function buildConsole() {
    const C = $('#console');
    const bank = h('div', { class: 'bank' });
    for (let i = 0; i < NT; i++) {
      const v = UI.vu(`Track ${i + 1}`);
      vus.push([v, i]);
      const nm = h('span', { class: 'vname' });
      UI.api.bind(`tracks.${i}.name`, nm, (x) => {
        nm.textContent = x || '·';
      });
      bank.append(
        h(
          'div',
          { class: 'strip', 'data-i': String(i), role: 'group', 'aria-label': `Channel ${i + 1}` },
          h(
            'button',
            {
              type: 'button',
              class: 'num',
              'aria-label': `Select channel ${i + 1}`,
              'data-testid': 'button-select-' + (i + 1),
              on: { click: () => select(i) },
            },
            String(i + 1),
          ),
          v,
          h('div', { class: 'row a' }, armKey(i), h('div', { class: 'full' }, srcSel(i))),
          h(
            'div',
            { class: 'full knobs' },
            ['gain', 'comp', 'treble', 'mid', 'bass'].map((k) => kn(i, k)),
            UI.toggle(`tracks.${i}.booth`, 'Booth', { name: `Track ${i + 1} in the isolation booth` }),
            ['plate', 'spring', 'echo', 'slap'].map((k) => kn(i, k)),
          ),
          h('div', { class: 'full' }, panSw(i)),
          h('div', { class: 'row ms' }, muteKey(i), soloKey(i)),
          UI.fader(`tracks.${i}.fader`, `Track ${i + 1} fader`),
          h('div', { class: 'full' }, label(i)),
          nm,
        ),
      );
    }
    const vl = UI.vu('Mix left'),
      vr = UI.vu('Mix right');
    vus.push([vl, 8], [vr, 9]);
    bank.append(
      h(
        'div',
        { class: 'strip out', role: 'group', 'aria-label': 'Master' },
        h('span', { class: 'num' }, 'Mix'),
        h('div', { class: 'vupair' }, vl, vr),
        h(
          'div',
          { class: 'full' },
          UI.choice('master.mono', 'Mix format', [
            [true, 'Mono'],
            [false, 'Stereo'],
          ]),
        ),
        h(
          'p',
          { class: 'full plate' },
          'Everything folds to one speaker. In Stereo, each channel sits left, centre or right, and the effects stay in the middle.',
        ),
        UI.fader('master.fader', 'Master fader'),
        h('span', { class: 'full engr' }, 'Master'),
        h('span', { class: 'vname' }, 'Master'),
      ),
    );
    C.append(bank, h('div', { id: 'detail', class: 'detail', 'aria-label': 'Selected channel' }));
    select(0);
  }
  let dvu = null;
  function select(i) {
    sel = i;
    document.querySelectorAll('.strip[data-i]').forEach((s) => s.classList.toggle('sel', +s.dataset.i === i));
    const d = $('#detail');
    dvu = UI.vu(`Track ${i + 1}`);
    d.replaceChildren(
      h(
        'div',
        { class: 'd-head' },
        dvu,
        h(
          'div',
          {},
          label(i),
          h(
            'div',
            { class: 'd-row' },
            srcSel(i),
            UI.toggle(`tracks.${i}.booth`, 'Booth', { name: `Track ${i + 1} in the isolation booth` }),
          ),
          h('div', { class: 'd-row' }, panSw(i), soloKey(i)),
        ),
      ),
      h(
        'div',
        { class: 'd-knobs' },
        ['gain', 'comp', 'treble', 'mid', 'bass', 'plate', 'spring', 'echo', 'slap'].map((k) =>
          kn(i, k, true),
        ),
      ),
    );
  }

  let reels;
  function buildDeck() {
    reels = UI.reels();
    const v = (v) => (v >= 1 ? '+' : '') + ((v - 1) * 100).toFixed(1) + '%';
    $('#deck').append(
      h('div', { class: 'plate-brass' }, reels),
      h(
        'div',
        { class: 'deckctl' },
        UI.knob({ path: 'deck.vari', label: 'Varispeed', min: 0.9, max: 1.1, def: 1, detent: 1, fmt: v }),
        UI.knob({ path: 'deck.wow', label: 'Wow', name: 'Wow and flutter', def: 0.2, fmt: pct }),
        UI.toggle('deck.hiss', 'Hiss', { name: 'Tape hiss' }),
        UI.toggle('deck.cans', 'Cans', {
          name: 'Hear live mics in headphones',
          before: (n) => {
            if (n) say('Wear headphones, or the speakers will feed back into the mic.');
          },
        }),
        h(
          'div',
          { class: 'deckkeys' },
          h(
            'button',
            { type: 'button', class: 'key', 'data-testid': 'button-bounce', on: { click: bounceDlg } },
            'Bounce',
          ),
          h(
            'button',
            { type: 'button', class: 'key', 'data-testid': 'button-sync', on: { click: syncDlg } },
            'Sync',
          ),
          h(
            'button',
            { type: 'button', class: 'key hot', 'data-testid': 'button-mixdown', on: { click: mixDlg } },
            'Mixdown',
          ),
        ),
      ),
    );
  }

  function buildFx() {
    const u = (n, sub, ks) =>
      h(
        'div',
        { class: 'unit' },
        h('h2', {}, n),
        h(
          'div',
          { class: 'unit-k' },
          ks.map(([p, l, d, f]) =>
            UI.knob({ path: 'fx.' + p, label: l, name: n + ' ' + l, def: d, fmt: f || pct }),
          ),
        ),
      );
    $('#fx').append(
      u('Plate reverb', '', [
        ['plateDecay', 'Decay', 0.5],
        ['plateTone', 'Tone', 0.5],
        ['plateReturn', 'Return', 0.6],
      ]),
      u('Spring reverb', '', [
        ['springTension', 'Tension', 0.5],
        ['springReturn', 'Return', 0.6],
      ]),
      u('Tape echo', '', [
        ['echoTime', 'Time', 0.45, (v) => Math.round(80 + 550 * v) + ' ms'],
        ['echoRepeat', 'Repeats', 0.4],
        ['echoReturn', 'Return', 0.55],
      ]),
      u('Slapback', '', [
        ['slapTime', 'Time', 0.45, (v) => Math.round(60 + 120 * v) + ' ms'],
        ['slapReturn', 'Return', 0.6],
      ]),
    );
  }

  /* floor plan: 9 x 7 metres */
  function buildRoom() {
    const plan = svg('svg', {
      viewBox: '0 0 900 700',
      class: 'plan',
      role: 'group',
      'aria-label': 'Floor plan. Drag players and the room mic.',
    });
    const gob = svg('g', { class: 'gobos' });
    plan.append(
      svg('rect', { x: 14, y: 14, width: 872, height: 672, class: 'wall' }),
      svg('path', { d: 'M40 14v-0H330M886 520V640', class: 'door' }),
      svg('path', { d: 'M640 686H840', class: 'window' }),
      svg('text', { x: 740, y: 668, class: 'plan-t' }, 'Control room window'),
      gob,
    );
    const drag = (g, px, py, lim) => {
      let d = null;
      g.addEventListener('pointerdown', (e) => {
        if (!S) return;
        g.setPointerCapture(e.pointerId);
        d = true;
        e.preventDefault();
      });
      const mv = (x, y) => {
        set(px, clamp(x, 0.6, 8.4));
        set(py, clamp(y, 0.6, 6.4));
      };
      g.addEventListener('pointermove', (e) => {
        if (!d) return;
        const m = plan.getScreenCTM().inverse(),
          p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
        mv(p.x / 100, p.y / 100);
      });
      const u = () => {
        d = null;
      };
      g.addEventListener('pointerup', u);
      g.addEventListener('pointercancel', u);
      g.addEventListener('keydown', (e) => {
        const k = { ArrowLeft: [-0.2, 0], ArrowRight: [0.2, 0], ArrowUp: [0, -0.2], ArrowDown: [0, 0.2] }[
          e.key
        ];
        if (k) {
          mv(get(px) + k[0], get(py) + k[1]);
          e.preventDefault();
        }
      });
    };
    for (let i = 0; i < NT; i++) {
      const t = svg('text', { y: 60, class: 'plan-n' }),
        g = svg(
          'g',
          { class: 'player', tabindex: 0, role: 'button', 'data-testid': 'player-' + (i + 1) },
          svg('rect', { x: -44, y: -44, width: 88, height: 88, class: 'boothbox' }),
          svg('circle', { r: 31 }),
          svg('text', { y: 11, class: 'plan-i' }, String(i + 1)),
          t,
        );
      const gb = svg('path', { class: 'gobo' });
      gob.append(gb);
      plan.append(g);
      const mv = () => {
        const q = S ? S.tracks[i] : newSession().tracks[i];
        g.setAttribute('transform', `translate(${q.x * 100} ${q.y * 100})`);
        const a = Math.atan2(3.5 - q.y, 4.5 - q.x),
          c = Math.cos(a),
          s = Math.sin(a),
          X = q.x * 100 + c * 50,
          Y = q.y * 100 + s * 50;
        gb.setAttribute('d', `M${X - s * 38} ${Y + c * 38}L${X + s * 38} ${Y - c * 38}`);
        const room = q.src >= 100;
        g.style.display = gb.style.display = room ? 'none' : '';
        g.classList.toggle('booth', !!q.booth);
        t.textContent = q.name || '';
        g.setAttribute('aria-label', `Player ${i + 1} ${q.name || ''}. Arrow keys move.`);
      };
      for (const k of ['x', 'y', 'booth', 'name', 'src']) UI.api.bind(`tracks.${i}.${k}`, plan, mv);
      drag(g, `tracks.${i}.x`, `tracks.${i}.y`);
    }
    const mic = svg(
      'g',
      {
        class: 'roommic',
        tabindex: 0,
        role: 'button',
        'aria-label': 'Room mic. Arrow keys move.',
        'data-testid': 'room-mic',
      },
      svg('circle', { r: 62, class: 'halo' }),
      svg('circle', { r: 26 }),
      svg('path', { d: 'M-7 -12a7 7 0 0 1 14 0v9a7 7 0 0 1 -14 0zM-13 -4a13 13 0 0 0 26 0M0 9V16' }),
      svg('text', { y: 56, class: 'plan-n' }, 'Room mic'),
    );
    const mm = () => {
      if (S) mic.setAttribute('transform', `translate(${S.room.mx * 100} ${S.room.my * 100})`);
    };
    UI.api.bind('room.mx', plan, mm);
    UI.api.bind('room.my', plan, mm);
    drag(mic, 'room.mx', 'room.my');
    plan.append(mic);
    UI.api.bind('room.baffles', plan, (v) => gob.classList.toggle('on', !!v));
    $('#room').append(
      h('div', { class: 'planwrap' }, plan),
      h(
        'div',
        { class: 'roomctl' },
        UI.knob({ path: 'room.bleed', label: 'Bleed', name: 'Microphone bleed', def: 0.4, fmt: pct }),
        h(
          'div',
          { class: 'sizebox' },
          UI.choice('room.size', 'Room size', [
            [0, 'Dead'],
            [1, 'Studio'],
            [2, 'Hall'],
          ]),
          h('span', { class: 'engr' }, 'Room sound'),
        ),
        UI.toggle('room.baffles', 'Baffles', { name: 'Baffles between players' }),
      ),
    );
  }

  /* ---------- track sheet ---------- */
  const bars = [];
  function buildSheet() {
    const f = (p, l, id) => {
      const e = h('input', {
        'data-testid': 'input-' + id,
        value: get(p) || '',
        maxlength: '60',
        on: {
          input: () => {
            set(p, e.value);
            if (p === 'name') title();
          },
        },
      });
      return h('label', {}, h('span', {}, l), e);
    };
    bars.length = 0;
    const rows = S.tracks.map((t, i) => {
      const n = label(i),
        nt = h('input', {
          value: t.note,
          maxlength: '60',
          'aria-label': `Track ${i + 1} notes`,
          'data-testid': 'input-note-' + (i + 1),
          on: { input: () => set(`tracks.${i}.note`, nt.value) },
        }),
        bar = h('canvas', {
          width: 240,
          height: 10,
          'aria-label': `Tape used on track ${i + 1}`,
          role: 'img',
        });
      bars[i] = bar;
      const used = !!t.takes;
      return h(
        'tr',
        {},
        h('th', { scope: 'row' }, String(i + 1)),
        h('td', { class: 'c-name' }, n),
        h('td', { class: 'c-note' }, nt),
        h(
          'td',
          { class: 'c-gen' },
          used
            ? t.kind === 'bounce'
              ? `Gen ${t.gen + 1}`
              : t.kind === 'room'
                ? 'Room mic'
                : `Take ${t.takes}`
            : 'Open',
        ),
        h('td', { class: 'c-bar' }, bar),
        h(
          'td',
          { class: 'c-x' },
          h(
            'button',
            {
              type: 'button',
              class: 'ink',
              disabled: !used,
              'aria-label': `Erase track ${i + 1}`,
              'data-testid': 'button-erase-' + (i + 1),
              on: { click: () => eraseDlg(i) },
            },
            'Erase',
          ),
        ),
      );
    });
    const log = $('#log-list');
    $('#sheet').replaceChildren(
      h(
        'div',
        { class: 'paper' },
        h(
          'div',
          { class: 'paper-h' },
          h('h2', {}, 'Track sheet'),
          f('name', 'Title', 'title'),
          f('artist', 'Artist', 'artist'),
          f('engineer', 'Engineer', 'engineer'),
          h('p', { class: 'date' }, new Date(S.created).toLocaleDateString()),
        ),
        h(
          'table',
          {},
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              ['No.', 'Instrument', 'Notes', 'On tape', 'Reel', ''].map((x, k) =>
                h('th', { scope: 'col', class: ['', 'c-name', 'c-note', 'c-gen', 'c-bar', 'c-x'][k] }, x),
              ),
            ),
          ),
          h('tbody', {}, rows),
        ),
        h('h3', {}, 'Session log'),
        log || h('ol', { id: 'log-list' }),
      ),
    );
    drawTape();
    buildLog();
  }
  function buildLog() {
    const l = $('#log-list');
    if (!l) return;
    l.replaceChildren(
      ...(S.log.length
        ? [...S.log]
            .reverse()
            .slice(0, 40)
            .map((e) =>
              h(
                'li',
                {},
                h('time', {}, new Date(e.t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })),
                ' ' + e.x,
              ),
            )
        : [h('li', {}, 'Nothing recorded yet. Takes, punch-ins and bounces are logged here.')]),
    );
  }
  function drawTape() {
    if (!S) return;
    const E = Math.max(end(), SR * 60) >> CR;
    bars.forEach((b, i) => {
      const g = b.getContext('2d');
      g.fillStyle = '#cdbd95';
      g.fillRect(0, 0, 240, 10);
      const c = cov[i];
      if (!c) return;
      g.fillStyle = S.tracks[i].kind === 'room' ? '#a8372a' : '#4a2b1b';
      for (let x = 0; x < 240; x++) {
        let on = 0;
        const a = Math.floor((x * E) / 240),
          z = Math.floor(((x + 1) * E) / 240);
        for (let k = a; k < z; k += 4)
          if (c[k]) {
            on = 1;
            break;
          }
        if (on) g.fillRect(x, 0, 1, 10);
      }
    });
  }
  function eraseDlg(i) {
    if (live.rec || locked()) return;
    dialog(
      `Erase track ${i + 1}?`,
      h('p', {}, `${tname(i)} will be wiped from the tape. This can't be undone.`),
      [
        { t: 'Keep it' },
        {
          t: 'Erase',
          cls: 'hot',
          id: 'button-confirm-erase',
          go: async () => {
            send({ type: 'clear', t: i });
            cov[i] = null;
            Object.assign(S.tracks[i], { takes: 0, gen: 0, kind: 'mic' });
            set(`tracks.${i}.kind`, 'mic');
            await Store.wipe(`tape/${S.id}/${i}/`);
            await Store.wipe(`cov/${S.id}/${i}`);
            note(`Erased track ${i + 1}`);
            buildSheet();
          },
        },
      ],
    );
  }

  /* ---------- mastering ---------- */
  let disc;
  function buildMaster() {
    disc = svg(
      'g',
      {},
      svg('circle', { r: 148, class: 'vinyl' }),
      [140, 128, 117, 105, 92, 80, 70].map((r) => svg('circle', { r, class: 'groove' })),
      svg('path', {
        d: 'M0 0L-52 -138A148 148 0 0 1 -18 -147ZM0 0L52 138A148 148 0 0 1 18 147Z',
        class: 'gloss',
      }),
      svg('circle', { r: 52, class: 'lp-label' }),
      svg('text', { y: -18, class: 'lp-t', id: 'lp-title' }),
      svg('text', { y: 26, class: 'lp-a', id: 'lp-artist' }),
      svg('text', { y: 40, class: 'lp-s' }, 'Side one'),
      svg('circle', { r: 4, class: 'hole' }),
    );
    const arm = svg(
      'g',
      { id: 'arm', transform: 'rotate(0 350 52)' },
      svg('path', { d: 'M350 52V210L330 262', class: 'arm' }),
      svg('path', { d: 'M322 256l18 7-9 22-17-7z', class: 'shell' }),
    );
    const tt = svg(
      'svg',
      { viewBox: '0 0 400 330', class: 'turntable', role: 'img', 'aria-label': 'Turntable' },
      svg('g', { transform: 'translate(165 165)' }, svg('circle', { r: 156, class: 'platter' }), disc),
      svg('circle', { cx: 350, cy: 52, r: 26, class: 'pivot' }),
      arm,
      svg('circle', { cx: 350, cy: 52, r: 11, class: 'pivot2' }),
    );
    $('#master').append(
      h('div', { class: 'tt' }, tt),
      h(
        'div',
        { class: 'cut' },
        h('h2', {}, 'Cutting chain'),
        h(
          'div',
          { class: 'cut-k' },
          UI.knob({ path: 'lp.warm', label: 'Warmth', def: 0.5, fmt: pct, big: true }),
          UI.knob({ path: 'lp.glue', label: 'Glue', def: 0.5, fmt: pct, big: true }),
          UI.knob({ path: 'lp.level', label: 'Cut level', def: 0.5, fmt: pct, big: true }),
          UI.toggle('lp.on', 'LP chain', { name: 'LP mastering chain' }),
        ),
        h(
          'div',
          { class: 'ck' },
          h('span', { class: 'engr' }, 'Crackle'),
          UI.choice('lp.crackle', 'Vinyl crackle', [
            [0, 'Off'],
            [1, 'Playback'],
            [2, 'In the WAV too'],
          ]),
        ),
        h('h2', {}, 'Mixes'),
        h('div', { id: 'mixes' }),
      ),
    );
  }
  const curMix = () => S && S.mixes.find((m) => m.id === S.mixSel);
  function buildMixes() {
    const M = $('#mixes');
    if (!S.mixes.length) {
      M.replaceChildren(
        h(
          'p',
          { class: 'plate' },
          'No mix on the quarter-inch yet. Roll the tape and ride the faders to make one.',
        ),
        h(
          'button',
          { type: 'button', class: 'key hot', 'data-testid': 'button-mixdown-2', on: { click: mixDlg } },
          'Mixdown',
        ),
      );
      return;
    }
    M.replaceChildren(
      h(
        'ul',
        { class: 'mixlist' },
        S.mixes.map((m) =>
          h(
            'li',
            {},
            h(
              'button',
              {
                type: 'button',
                class: 'mixrow',
                'aria-pressed': String(m.id === S.mixSel),
                'data-testid': 'mix-' + m.n,
                on: {
                  click: () => {
                    if (live.deck >= 0) send({ type: 'deckstop' });
                    S.mixSel = m.id;
                    save();
                    buildMixes();
                  },
                },
              },
              h('b', {}, m.name),
              h('span', {}, `${m.mono ? 'Mono' : 'Stereo'}, ${time(m.len / SR)}`),
            ),
            h(
              'button',
              {
                type: 'button',
                class: 'textkey',
                'aria-label': `Delete ${m.name}`,
                on: {
                  click: () =>
                    dialog(`Delete ${m.name}?`, h('p', {}, "This mix performance can't be brought back."), [
                      { t: 'Keep it' },
                      {
                        t: 'Delete',
                        cls: 'hot',
                        go: async () => {
                          S.mixes = S.mixes.filter((x) => x !== m);
                          if (S.mixSel === m.id)
                            S.mixSel = S.mixes.length ? S.mixes[S.mixes.length - 1].id : null;
                          await Store.wipe(`mix/${S.id}/${m.id}/`);
                          save();
                          buildMixes();
                        },
                      },
                    ]),
                },
              },
              'Delete',
            ),
          ),
        ),
      ),
      h(
        'div',
        { class: 'd-row' },
        h(
          'button',
          {
            type: 'button',
            class: 'key',
            id: 'mixplay',
            'data-testid': 'button-mixplay',
            on: { click: () => (live.deck >= 0 ? T.stop() : playMix()) },
          },
          live.deck >= 0 ? 'Stop' : 'Play the record',
        ),
        h(
          'button',
          { type: 'button', class: 'key hot', 'data-testid': 'button-export', on: { click: exportWav } },
          'Export WAV',
        ),
      ),
    );
  }
  async function mixData(m) {
    const L = [],
      R = [];
    for (let c = 0; c < m.chunks; c++) {
      const l = await Store.get(`mix/${S.id}/${m.id}/${c}L`);
      if (!l) throw new Error('Part of this mix is missing from storage.');
      L.push(l);
      R.push(m.mono ? l.slice(0) : await Store.get(`mix/${S.id}/${m.id}/${c}R`));
    }
    return { L, R };
  }
  async function playMix() {
    const m = curMix();
    if (!m || locked()) return;
    await boot();
    try {
      const { L, R } = await mixData(m);
      send({ type: 'deck', L, R, len: m.len });
    } catch (e) {
      say(e.message, true);
    }
  }
  async function exportWav() {
    const m = curMix();
    if (!m || busy) return;
    busy = true;
    const st = h('p', { role: 'status' }, 'Cutting the master...');
    dialog('Export WAV', st, [], { lock: true });
    try {
      const { L, R } = await mixData(m),
        lp = new LPMaster();
      lp.set(S.lp);
      const pad = 128,
        n = m.len,
        parts = [],
        hd = new DataView(new ArrayBuffer(44)),
        W = (o, s) => [...s].forEach((c, i) => hd.setUint8(o + i, c.charCodeAt(0))),
        bytes = n * 6;
      W(0, 'RIFF');
      hd.setUint32(4, 36 + bytes, true);
      W(8, 'WAVEfmt ');
      hd.setUint32(16, 16, true);
      hd.setUint16(20, 1, true);
      hd.setUint16(22, 2, true);
      hd.setUint32(24, SR, true);
      hd.setUint32(28, SR * 6, true);
      hd.setUint16(32, 6, true);
      hd.setUint16(34, 24, true);
      W(36, 'data');
      hd.setUint32(40, bytes, true);
      parts.push(hd.buffer);
      const a = new Float32Array(pad),
        b = new Float32Array(pad);
      for (let c = 0; c < L.length; c++) {
        const l = new Int16Array(L[c]),
          r = new Int16Array(R[c]),
          k = Math.min(l.length, n - c * CH),
          o = new Uint8Array(k * 6);
        for (let p = 0; p < k; p += pad) {
          const q = Math.min(pad, k - p);
          a.fill(0);
          b.fill(0);
          for (let i = 0; i < q; i++) {
            a[i] = l[p + i] / 32768;
            b[i] = r[p + i] / 32768;
          }
          lp.run(a, b, pad, S.lp.crackle === 2 ? 0.9 : 0);
          for (let i = 0; i < q; i++) {
            let v = Math.round(clamp(a[i], -1, 1) * 8388607),
              z = (p + i) * 6;
            o[z] = v;
            o[z + 1] = v >> 8;
            o[z + 2] = v >> 16;
            v = Math.round(clamp(b[i], -1, 1) * 8388607);
            o[z + 3] = v;
            o[z + 4] = v >> 8;
            o[z + 5] = v >> 16;
          }
        }
        parts.push(o.buffer);
        st.textContent = `Cutting the master... ${Math.round(((c + 1) / L.length) * 100)}%`;
        await new Promise((r) => setTimeout(r));
      }
      const name = `${(S.name || 'Live Room').replace(/[^\w ,.-]+/g, '').trim() || 'Live Room'} - ${m.name}.wav`,
        blob = new Blob(parts, { type: 'audio/wav' }),
        file = new File([blob], name, { type: 'audio/wav' });
      lastExport = { name, blob };
      const touch = matchMedia('(pointer:coarse)').matches,
        share = touch && navigator.canShare && navigator.canShare({ files: [file] });
      const url = URL.createObjectURL(blob);
      const down = () => {
        const x = h('a', { href: url, download: name });
        document.body.append(x);
        x.click();
        x.remove();
      };
      note(`Exported ${name}`);
      dialog(
        'Master is cut',
        [h('p', {}, `${name}. 24-bit, 48 kHz, ${time(n / SR)}, ${(blob.size / 1048576).toFixed(1)} MB.`)],
        [
          { t: 'Close' },
          ...(share
            ? [
                { t: 'Download', stay: true, go: down },
                {
                  t: 'Save or share',
                  cls: 'hot',
                  stay: true,
                  id: 'button-save-wav',
                  go: () =>
                    navigator.share({ files: [file], title: name }).catch((e) => {
                      if (e.name !== 'AbortError') down();
                    }),
                },
              ]
            : [{ t: 'Save WAV', cls: 'hot', stay: true, id: 'button-save-wav', go: down }]),
        ],
      );
    } catch (e) {
      dialog('Export stopped', h('p', {}, e.message), [{ t: 'Close' }]);
    }
    busy = false;
  }

  /* ---------- mixdown, bounce, sync ---------- */
  const ready = () => {
    if (!S) {
      shelf();
      return false;
    }
    if (live.rec || locked()) return false;
    if (!end()) {
      say('There is nothing on the tape yet.', true);
      return false;
    }
    return true;
  };
  function mixDlg() {
    if (!ready()) return;
    const n = S.mixes.reduce((a, m) => Math.max(a, m.n), 0) + 1;
    const go = async (from) => {
      await boot();
      wake();
      pendingMix = {
        id: 'm' + Date.now().toString(36),
        n,
        name: `Mix ${n}`,
        mono: S.master.mono,
        date: Date.now(),
        chunks: 0,
      };
      S.tracks.forEach((t, i) => t.arm && set(`tracks.${i}.arm`, false));
      view('console');
      send({ type: 'mix', from, to: end() + SR * 4 });
    };
    dialog(
      `Mixdown, take ${n}`,
      [
        h(
          'p',
          {},
          'The tape rolls and the console is recorded as you play it. Ride the faders, sends and mutes. Nothing is remembered, so every mix is its own performance.',
        ),
        h('p', {}, 'It stops by itself after the last note, or press Stop to end early.'),
        h(
          'div',
          { class: 'd-row' },
          UI.choice('master.mono', 'Mix format', [
            [true, 'Mono'],
            [false, 'Stereo'],
          ]),
        ),
      ],
      [
        { t: 'Cancel' },
        ...(S.mark > SR ? [{ t: `Roll from cue ${time(S.mark / SR)}`, go: () => go(S.mark) }] : []),
        { t: 'Roll tape', cls: 'hot', id: 'button-roll-mix', go: () => go(0) },
      ],
    );
  }
  function bounceDlg() {
    if (!ready()) return;
    const used = S.tracks.map((t, i) => !!cov[i] && cov[i].some((x) => x));
    const open = used.lastIndexOf(false);
    let src = new Set(),
      dst = open < 0 ? 7 : open,
      fx = false;
    const go = () => {
      boot();
      wake();
      let z = 0;
      src.forEach((i) => {
        for (let k = cov[i].length - 1; k > 0; k--)
          if (cov[i][k]) {
            z = Math.max(z, (k + 1) << CR);
            break;
          }
      });
      S.tracks.forEach((t, i) => {
        if (t.arm) set(`tracks.${i}.arm`, false);
        if (src.has(i) && t.mute) set(`tracks.${i}.mute`, false);
      });
      view('console');
      send({
        type: 'bounce',
        src: [...src],
        dst,
        fx,
        from: 0,
        to: Math.min(MAXS - 400, z + (fx ? SR * 2 : 0)),
      });
    };
    const body = h('div', {}),
      draw = () => {
        const key = $('[data-testid=button-roll-bounce]');
        if (key) key.disabled = src.size === 0 || src.has(dst);
        warn.textContent = used[dst]
          ? `Track ${dst + 1} has ${tname(dst)} on it. The bounce records over it.`
          : `Track ${dst + 1} is open.`;
      };
    const warn = h('p', { class: 'warnline' });
    const pick = h(
      'div',
      { class: 'picks', role: 'group', 'aria-label': 'Tracks to combine' },
      S.tracks.map((t, i) =>
        h(
          'label',
          { class: used[i] ? '' : 'off' },
          h('input', {
            type: 'checkbox',
            disabled: !used[i],
            'data-testid': 'bounce-src-' + (i + 1),
            on: {
              change: (e) => {
                e.target.checked ? src.add(i) : src.delete(i);
                draw();
              },
            },
          }),
          h('span', {}, `${i + 1}  ${t.name || (used[i] ? 'Unnamed' : 'Open')}`),
        ),
      ),
    );
    const ds = h(
      'select',
      {
        'data-testid': 'bounce-dst',
        on: {
          change: (e) => {
            dst = +e.target.value;
            draw();
          },
        },
      },
      S.tracks.map((t, i) =>
        h(
          'option',
          { value: String(i), selected: i === dst },
          `Track ${i + 1}${used[i] ? ' (' + tname(i) + ')' : ' (open)'}`,
        ),
      ),
    );
    body.append(
      h(
        'p',
        {},
        'Pick the tracks to combine. The bounce plays in real time through the console, so your fader moves, EQ and compression are printed. Highs soften a little with each generation.',
      ),
      pick,
      h('label', { class: 'line' }, h('span', {}, 'Bounce to'), ds),
      h(
        'label',
        { class: 'line' },
        h('input', {
          type: 'checkbox',
          'data-testid': 'bounce-fx',
          on: {
            change: (e) => {
              fx = e.target.checked;
            },
          },
        }),
        h('span', {}, 'Print the reverb and echo too'),
      ),
      warn,
    );
    dialog('Bounce tracks', body, [
      { t: 'Cancel' },
      { t: 'Roll bounce', cls: 'hot', id: 'button-roll-bounce', off: true, go },
    ]);
    draw();
  }
  function syncDlg(msg) {
    if (live.rec || locked()) return;
    const ms = h('input', {
      type: 'number',
      min: '1',
      max: '600',
      step: '1',
      inputmode: 'numeric',
      value: String(Math.round((latency || (ctx ? sendLat() : 0.04)) * 1000)),
      'data-testid': 'input-latency',
      on: {
        change: () => {
          latency = clamp(+ms.value || 40, 1, 600) / 1000;
          Prefs.set('lat', latency);
          sendLat();
        },
      },
    });
    dialog(
      'Line up the heads',
      [
        h(
          'p',
          {},
          'Phones and computers hear you a moment late. Run this once per setup so overdubs land in time. Put the mic near the speaker or hold a headphone to it, turn the volume up, and run the test clicks.',
        ),
        typeof msg === 'string' ? h('p', { class: 'warnline', role: 'status' }, msg) : null,
        h('label', { class: 'line' }, h('span', {}, 'Delay in milliseconds'), ms),
      ],
      [
        { t: 'Done' },
        {
          t: 'Run test clicks',
          cls: 'hot',
          id: 'button-run-sync',
          stay: true,
          go: async () => {
            if (!(await openMic())) return;
            dialog('Line up the heads', h('p', { role: 'status' }, 'Listening for four clicks...'), [], {
              lock: true,
            });
            send({ type: 'cal' });
          },
        },
      ],
    );
  }
  function onCal(b) {
    const N = 240,
      t = new Float32Array(N);
    let te = 0;
    for (let p = 0; p < N; p++) {
      t[p] = Math.sin((Math.PI * 2 * (800 + p * 12) * p) / SR) * Math.sin((Math.PI * p) / N);
      te += t[p] * t[p];
    }
    const lags = [];
    for (let k = 0; k < 4; k++) {
      const s = Math.round(SR * (0.2 + k * 0.5));
      let best = 0,
        at = 0;
      for (let l = 0; l < SR * 0.45; l++) {
        if (s + l + N > b.length) break;
        let c = 0,
          e = 1e-9;
        for (let p = 0; p < N; p += 2) {
          const x = b[s + l + p];
          c += x * t[p];
          e += x * x;
        }
        const q = Math.abs(c) / Math.sqrt((e * te) / 2 + 1e-6);
        if (q > best) {
          best = q;
          at = l;
        }
      }
      if (best > 0.35) lags.push(at / SR);
    }
    lags.sort((a, b) => a - b);
    const m = lags[lags.length >> 1];
    if (lags.length >= 3 && lags.filter((x) => Math.abs(x - m) < 0.004).length >= 3 && m > 0.001) {
      latency = m;
      Prefs.set('lat', m);
      sendLat();
      syncDlg(`Lined up. This setup runs ${Math.round(m * 1000)} ms late, and overdubs are now corrected.`);
    } else
      syncDlg(
        'The clicks were not heard clearly. Turn the volume up, move the mic closer to the speaker and try again.',
      );
  }

  /* ---------- shelf ---------- */
  const title = () => {
    $('#session-name').textContent = S ? S.name || 'Untitled session' : 'No reel loaded';
    const w = $('#lp-title');
    if (S && w) {
      w.textContent = S.name.length > 17 ? S.name.slice(0, 16) + '…' : S.name;
      w.style.fontSize = Math.min(11, 80 / (w.textContent.length * 0.62)).toFixed(1) + 'px';
      $('#lp-artist').textContent = (S.artist || '').slice(0, 20);
    }
  };
  async function list() {
    const out = [];
    for (const k of await Store.keys('meta/')) {
      try {
        out.push(JSON.parse(await Store.get(k)));
      } catch (e) {}
    }
    return out.sort((a, b) => b.updated - a.updated);
  }
  async function shelf() {
    if (busy) return;
    if (live.mode !== 'stop' || live.deck >= 0) {
      if (live.rec || live.mix || live.bounce) {
        say('Stop the tape before changing reels.', true);
        return;
      }
      T.stop();
    }
    await saveNow();
    const L = await list();
    const name = h('input', {
      placeholder: 'Song or session title',
      maxlength: '60',
      'aria-label': 'New session title',
      'data-testid': 'input-new-session',
      on: {
        keydown: (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            make();
          }
        },
      },
    });
    const make = () => {
      dlg.close();
      const s = newSession(name.value.trim());
      load(s, true);
    };
    dialog(
      'The tape shelf',
      [
        h(
          'p',
          {},
          S || L.length
            ? 'Your reels are kept on this device.'
            : 'A one-inch, eight-track studio. Get everyone in the room, play the whole song, and keep the take.',
        ),
        !Store.persistent
          ? h(
              'p',
              { class: 'warnline' },
              "This window can't save to the device, so reels last until you close it. Open the app in its own tab to keep them.",
            )
          : null,
        h(
          'button',
          {
            type: 'button',
            class: 'key hot wide',
            'data-testid': 'button-band',
            on: {
              click: () => {
                dlg.close();
                band();
              },
            },
          },
          'Load the house band reel',
        ),
        h('p', { class: 'small' }, 'A finished live take with track 7 left open for you.'),
        h(
          'div',
          { class: 'newrow' },
          name,
          h(
            'button',
            { type: 'button', class: 'key', 'data-testid': 'button-new', on: { click: make } },
            'New reel',
          ),
        ),
        L.length
          ? h(
              'ul',
              { class: 'shelf' },
              L.map((s) =>
                h(
                  'li',
                  {},
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'spine',
                      'data-testid': 'open-' + s.id,
                      on: {
                        click: () => {
                          dlg.close();
                          load(s);
                        },
                      },
                    },
                    h('b', {}, s.name),
                    h(
                      'span',
                      {},
                      `${s.artist ? s.artist + ', ' : ''}${new Date(s.updated).toLocaleDateString()}`,
                    ),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'textkey',
                      'aria-label': `Delete ${s.name}`,
                      on: {
                        click: () =>
                          dialog(
                            `Delete "${s.name}"?`,
                            h(
                              'p',
                              {},
                              "The tape, mixes and track sheet are removed from this device. This can't be undone.",
                            ),
                            [
                              { t: 'Keep it', go: shelf },
                              {
                                t: 'Delete',
                                cls: 'hot',
                                go: async () => {
                                  for (const p of [
                                    `meta/${s.id}`,
                                    `tape/${s.id}/`,
                                    `cov/${s.id}/`,
                                    `mix/${s.id}/`,
                                  ])
                                    await Store.wipe(p);
                                  if (S && S.id === s.id) {
                                    S = null;
                                    send({ type: 'reset' });
                                    cov = cov.map(() => null);
                                    document.body.classList.add('empty');
                                    title();
                                  }
                                  shelf();
                                },
                              },
                            ],
                          ),
                      },
                    },
                    'Delete',
                  ),
                ),
              ),
            )
          : null,
      ],
      S ? [{ t: 'Close' }] : [],
      { lock: !S, cls: 'shelfdlg' },
    );
  }
  async function load(s, fresh) {
    busy = true;
    try {
      await boot();
    } catch (e) {
      busy = false;
      dialog('This browser is too old', h('p', {}, e.message), [{ t: 'Close' }]);
      return false;
    }
    send({ type: 'stop' });
    await new Promise((r) => setTimeout(r, live.mode === 'stop' ? 30 : 600));
    send({ type: 'reset' });
    const d = newSession();
    for (const k of ['room', 'fx', 'deck', 'master', 'lp']) s[k] = Object.assign(d[k], s[k]);
    s.tracks = d.tracks.map((t, i) => Object.assign(t, s.tracks[i], { arm: false }));
    S = s;
    cov = cov.map(() => null);
    live.pos = 0;
    send({ type: 'init', state: S });
    if (!fresh) {
      say('Threading the tape...');
      const keys = await Store.keys(`tape/${S.id}/`);
      for (const k of keys) {
        const [, , t, c] = k.split('/'),
          b = await Store.get(k);
        if (b) send({ type: 'load', t: +t, c: +c, buf: b });
      }
      for (let t = 0; t < NT; t++) {
        const c = await Store.get(`cov/${S.id}/${t}`);
        if (c) {
          cov[t] = new Uint8Array(c.slice(0));
          send({ type: 'cov', t, a: cov[t] });
        }
      }
      if (S.pos) send({ type: 'locate', pos: S.pos });
    }
    document.body.classList.remove('empty');
    refresh();
    buildSources();
    buildSheet();
    buildMixes();
    title();
    $('#cue').disabled = !S.mark;
    busy = false;
    await saveNow();
    say(idle());
    return true;
  }
  async function band() {
    busy = true;
    const st = h('p', { role: 'status' }, 'The band is setting up...');
    const ready = boot().catch(() => {});
    dialog('Rolling tape', st, [], { lock: true });
    await ready;
    try {
      const s = bandSession(),
        tape = await HouseBand.record(s, (n) => {
          st.textContent = `Cutting the take: ${n}`;
        });
      const n = (HouseBand.length >> CR) + 1;
      for (let t = 0; t < NT; t++) {
        if (!tape[t]) continue;
        for (let c = 0; c < tape[t].length; c++) await Store.put(`tape/${s.id}/${t}/${c}`, tape[t][c].buffer);
        const a = new Uint8Array((MAXS >> CR) + 2);
        a.fill(1, 0, n);
        await Store.put(`cov/${s.id}/${t}`, a.buffer);
      }
      s.log.push({ t: Date.now(), x: 'Take 4, whole band live in the room. Keeper.' });
      dlg.close();
      if (await load(s)) say('Press Play. Solo a track to hear bleed.');
    } catch (e) {
      busy = false;
      dialog('The reel would not load', h('p', {}, e.message), [{ t: 'Back to the shelf', go: shelf }]);
    }
  }

  /* ---------- shell ---------- */
  const VIEWS = [
    ['console', 'Console'],
    ['room', 'Room'],
    ['fx', 'Effects'],
    ['sheet', 'Track sheet'],
    ['master', 'Mastering'],
  ];
  function view(v) {
    document.body.dataset.view = v;
    document.querySelectorAll('#tabs button').forEach((b) => {
      const on =
        b.dataset.v === v ||
        (b.dataset.v === 'console' && (v === 'room' || v === 'fx') && innerWidth >= 1100);
      on ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
  }
  function helpDlg() {
    const ios =
      /iP(hone|ad|od)/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const inst = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    dialog(
      'How a session runs',
      [
        h(
          'ol',
          {},
          [
            'Run Sync once so overdubs land in time, and wear headphones.',
            'Arm tracks with their red Rec button, set Rec level so the needle sits near 0, then press Record. An audio interface can feed several tracks at once.',
            'Play the whole song. To fix a line, press Play, then Record to punch in and Record again to punch out.',
            'Set one track to Room, the room mic, and record it last, or along with the band. It hears everyone in the room.',
            'Short on tracks? Bounce several down to one, then record over the originals.',
            'Mixdown records your fader moves as the tape plays. Finish it in Mastering and export the WAV.',
          ].map((x) => h('li', {}, x)),
        ),
        h(
          'p',
          {},
          "Muting a track doesn't remove its bleed from the other mics. Use Booth to isolate a player.",
        ),
        h(
          'p',
          {},
          'Keyboard: Space plays and stops, R records, 0 rewinds to zero. Double-click a knob to reset it.',
        ),
        !inst
          ? h(
              'p',
              {},
              ios
                ? "To install: tap Share in Safari, then Add to Home Screen. Installed apps keep their reels; Safari can clear a website's storage after a week without a visit."
                : "To install: use the Install button here or in your browser's menu.",
            )
          : null,
      ],
      [
        ...(prompt
          ? [
              {
                t: 'Install app',
                id: 'button-install',
                go: () => {
                  prompt.prompt();
                  prompt = null;
                },
              },
            ]
          : []),
        { t: 'Close', cls: 'hot' },
      ],
    );
  }
  let prompt = null;
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    prompt = e;
  });
  let last = 0;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let cstr = '';
  let rot = 0,
    armA = 0;
  function frame(t) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (t - last) / 1000 || 0);
    last = t;
    for (const [v, i] of vus) v.tick(live.m[i], dt);
    if (dvu) dvu.tick(live.m[sel], dt);
    if (reels) reels.tick(live.pos, calm.matches ? 0 : clamp(live.sp, -9, 9), dt, MAXS, SR);
    const s = Math.max(0, live.deck >= 0 ? live.deck : live.pos) / SR,
      str = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(Math.floor(s % 60)).padStart(2, '0');
    if (str !== cstr) {
      cstr = str;
      [...str].forEach((c, i) => {
        $('#counter').children[i].textContent = c;
      });
    }
    if (live.deck >= 0) {
      if (!calm.matches) {
        rot += dt * 200;
        disc.setAttribute('transform', `rotate(${(rot % 360).toFixed(1)})`);
      }
    }
    const m = curMix(),
      aim = live.deck >= 0 && m ? 14 + 16 * clamp(live.deck / m.len, 0, 1) : 0;
    if (Math.abs(aim - armA) > 0.01) {
      armA += (aim - armA) * Math.min(1, dt * 4);
      $('#arm').setAttribute('transform', `rotate(${armA.toFixed(2)} 350 52)`);
    }
  }
  addEventListener('keydown', (e) => {
    if (dlg.open || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || e.metaKey || e.ctrlKey || e.altKey)
      return;
    if (e.code === 'Space') {
      if (e.target.tagName === 'BUTTON' && !e.target.closest('.transport')) return;
      e.preventDefault();
      live.mode === 'play' || live.deck >= 0 ? T.stop() : T.play();
    } else if (e.key === 'r' || e.key === 'R') T.rec();
    else if (e.key === '0') T.zero();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saveNow();
    else if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
  });
  addEventListener('pagehide', saveNow);
  document.addEventListener('pointerdown', () => {
    if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
  });

  (async function start() {
    S = newSession();
    $('#tabs').append(
      ...VIEWS.map(([v, t]) =>
        h(
          'button',
          { type: 'button', 'data-v': v, 'data-testid': 'tab-' + v, on: { click: () => view(v) } },
          t,
        ),
      ),
    );
    $('#session').onclick = shelf;
    $('#help').onclick = helpDlg;
    buildTransport();
    buildDeck();
    buildRoom();
    buildFx();
    buildConsole();
    buildMaster();
    S = null;
    document.body.classList.add('empty');
    view('console');
    requestAnimationFrame(frame);
    await Store.open();
    shelf();
    if ('serviceWorker' in navigator && window.isSecureContext && Store.persistent)
      navigator.serviceWorker.register('sw.js').catch(() => {});
  })();
  if (/[?&]qa\b/.test(location.search))
    window.__qa = {
      S: () => S,
      live: () => live,
      end,
      cov: () => cov,
      exp: () => lastExport,
      send,
      ctx: () => ctx,
    };
})();
