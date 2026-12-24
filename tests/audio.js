require('fs').mkdirSync('tests/output', { recursive: true });
const R = require('path').join(__dirname, '..', 'js') + '/';
require(R + 'engine.js');
require(R + 'state.js');
require(R + 'band.js');
const fs = require('fs');
const { Engine, LPMaster, SR, CH, XF } = LiveRoomDSP;
const rms = (a) => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length),
  dB = (x) => (20 * Math.log10(x + 1e-9)).toFixed(1);
function run(e, sec, inp) {
  const N = Math.ceil((sec * SR) / 128),
    L = new Float32Array(N * 128),
    Rr = new Float32Array(N * 128),
    a = new Float32Array(128),
    b = new Float32Array(128);
  for (let k = 0; k < N; k++) {
    const i = inp ? inp(k * 128) : [];
    e.process(i, a, b, 128);
    L.set(a, k * 128);
    Rr.set(b, k * 128);
  }
  return [L, Rr];
}
const tone = (f, g) => (k) => {
  const x = new Float32Array(128);
  for (let i = 0; i < 128; i++) x[i] = g * Math.sin((2 * Math.PI * f * (k + i)) / SR);
  return [x];
};
function mag(b, f) {
  let c = 0,
    s = 0;
  for (let i = 0; i < b.length; i++) {
    c += b[i] * Math.cos((2 * Math.PI * f * i) / SR);
    s += b[i] * Math.sin((2 * Math.PI * f * i) / SR);
  }
  return (2 * Math.hypot(c, s)) / b.length;
}
const rd = (e, t, a, n) =>
  Float32Array.from({ length: n }, (_, i) => {
    const b = e.tape[t][(a + i) >> 16];
    return b ? b[(a + i) & 65535] / 32768 : 0;
  });
const mk = () => {
  const ev = [],
    e = new Engine((m) => ev.push(m));
  const s = newSession();
  s.deck.hiss = false;
  s.deck.wow = 0;
  s.tracks.forEach((t) => (t.gain = 0));
  e.init(s);
  return [e, s, ev];
};
function wav(p, L, R) {
  const n = L.length,
    b = Buffer.alloc(44 + n * 4);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 4, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(SR, 24);
  b.writeUInt32LE(SR * 4, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    b.writeInt16LE((Math.max(-1, Math.min(1, L[i])) * 32767) | 0, 44 + i * 4);
    b.writeInt16LE((Math.max(-1, Math.min(1, R[i])) * 32767) | 0, 46 + i * 4);
  }
  fs.writeFileSync(p, b);
}
(async () => {
  // latency alignment: impulse arriving lat late must land at its tape position
  {
    const [e, s, ev] = mk();
    s.tracks[0].arm = true;
    const lat = 2400;
    e.cmd({ type: 'lat', v: lat / SR });
    e.cmd({ type: 'rec', on: true });
    run(e, 1, (k) => {
      const x = new Float32Array(128);
      const h = 24000 + lat;
      if (h >= k && h < k + 128) x[h - k] = 0.5;
      return [x];
    });
    e.cmd({ type: 'stop' });
    run(e, 0.3);
    const a = rd(e, 0, 23900, 300);
    let m = 0;
    a.forEach((v, i) => {
      if (Math.abs(v) > Math.abs(a[m])) m = i;
    });
    console.log('latency: impulse lands at', 23900 + m, '(want 24000)');
    if (Math.abs(23900 + m - 24000) > 1) throw new Error('Overdubs no longer line up with the tape');
  }
  // saturation
  for (const g of [0.1, 0.3, 1, 2]) {
    const [e, s] = mk();
    s.tracks[0].arm = true;
    e.cmd({ type: 'lat', v: 0 });
    e.cmd({ type: 'rec', on: true });
    run(e, 1, tone(440, g));
    e.cmd({ type: 'stop' });
    run(e, 0.2);
    const a = rd(e, 0, 12000, 24000);
    console.log(
      'sat in',
      g,
      'out',
      mag(a, 440).toFixed(3),
      'H2 %',
      ((100 * mag(a, 880)) / mag(a, 440)).toFixed(2),
      'H3 %',
      ((100 * mag(a, 1320)) / mag(a, 440)).toFixed(2),
    );
  }
  // punch
  {
    const [e, s, ev] = mk();
    s.tracks[0].arm = true;
    e.cmd({ type: 'lat', v: 0 });
    e.cmd({ type: 'rec', on: true });
    run(e, 3, tone(300, 0.3));
    e.cmd({ type: 'stop' });
    run(e, 0.4);
    e.cmd({ type: 'locate', pos: 0 });
    e.cmd({ type: 'play' });
    run(e, 1, tone(1000, 0.3));
    e.cmd({ type: 'rec', on: true });
    run(e, 1, tone(1000, 0.3));
    e.cmd({ type: 'rec', on: false });
    run(e, 0.6, tone(1000, 0.3));
    e.cmd({ type: 'stop' });
    run(e, 0.5);
    const f = (a) => {
      const x = rd(e, 0, a, 9600);
      return [mag(x, 300).toFixed(3), mag(x, 1000).toFixed(3)];
    };
    console.log('punch 300/1000 before', f(24000), 'in', f(60000), 'after', f(110000));
    let j = 0;
    const x = rd(e, 0, 40000, 60000);
    for (let i = 1; i < x.length; i++) j = Math.max(j, Math.abs(x[i] - x[i - 1]));
    console.log(
      'max step',
      j.toFixed(3),
      'events',
      ev
        .filter((v) => v.e != 'm')
        .map((v) => v.e)
        .join(),
    );
  }
  // varispeed: record at .9 play at 1
  {
    const [e, s] = mk();
    s.tracks[0].arm = true;
    s.deck.vari = 0.9;
    e.cmd({ type: 'lat', v: 0 });
    e.cmd({ type: 'rec', on: true });
    run(e, 1.5, tone(900, 0.3));
    e.cmd({ type: 'stop' });
    run(e, 0.3);
    const x = rd(e, 0, 12000, 24000);
    console.log('varispeed rec .9: 900Hz->1000Hz on tape', mag(x, 1000).toFixed(3), mag(x, 900).toFixed(3));
  }
  // bounces lose highs
  {
    const [e, s] = mk();
    s.room.bleed = 0;
    s.tracks[0].arm = true;
    e.cmd({ type: 'lat', v: 0 });
    e.cmd({ type: 'rec', on: true });
    const t1 = tone(400, 0.1),
      t2 = tone(10000, 0.03);
    run(e, 2, (k) => {
      const a = t1(k)[0],
        b = t2(k)[0];
      return [a.map((v, i) => v + b[i])];
    });
    e.cmd({ type: 'stop' });
    run(e, 0.3);
    s.tracks[0].arm = false;
    s.tracks.forEach((t) => (t.fader = 0.75));
    let r = [];
    for (let g = 0; g < 4; g++) {
      const x = rd(e, g, 24000, 24000);
      r.push(dB(mag(x, 10000) / mag(x, 400)));
      e.cmd({ type: 'bounce', src: [g], dst: g + 1, fx: false, from: 0, to: 90000 });
      run(e, 2.2);
    }
    console.log(
      '10k/400 by generation',
      r.join(' '),
      'coverage',
      e.cov[1].reduce((a, b) => a + b, 0),
    );
  }
  // plates/springs stable + tails
  for (const k of ['plate', 'spring', 'echo', 'slap']) {
    const [e, s] = mk();
    s.room.bleed = 0;
    s.fx.echoRepeat = k == 'echo' ? 0.6 : 0.4;
    s.tracks[0].arm = true;
    s.deck.cans = true;
    s.tracks[0][k] = 1;
    e.all();
    run(e, 0.2);
    const o = run(e, 6, (k0) => (k0 < 4800 ? tone(700, 0.3)(k0) : [new Float32Array(128)]))[0];
    const w = (a, b) => dB(rms(o.slice(a * SR, b * SR)));
    console.log(
      k,
      '.12-.3s',
      w(0.12, 0.3),
      '.5-1',
      w(0.5, 1),
      '1-2',
      w(1, 2),
      '3-4',
      w(3, 4),
      '5-6',
      w(5, 6),
    );
  }
  // band
  let t0 = Date.now();
  const s = bandSession();
  const c = await HouseBand.record(s);
  console.log('band rendered', Date.now() - t0, 'ms len', (HouseBand.length / SR).toFixed(1));
  const ev = [];
  const e = new Engine((m) => ev.push(m));
  e.init(s);
  c.forEach(
    (ch, t) =>
      ch &&
      ch.forEach((a, i) => {
        e.tape[t][i] = a;
      }),
  );
  c.forEach((ch, t) => e.cov[t].fill(1));
  for (let t = 0; t < 8; t++)
    if (c[t]) {
      const a = rd(e, t, 10 * SR, 10 * SR);
      console.log(
        'trk',
        t,
        s.tracks[t].name,
        'rms',
        dB(rms(a)),
        '100/1k/6k',
        [100, 1000, 6000]
          .map((f) => {
            let q = 0;
            for (let z = -8; z < 8; z++) q += mag(a.slice(0, 96000), f * (1 + z * 0.02));
            return dB(q / 16);
          })
          .join(' '),
      );
    }
  t0 = Date.now();
  e.cmd({ type: 'mix', from: 0, to: HouseBand.length + SR * 2 });
  const o = run(e, HouseBand.length / SR + 3);
  const el = (Date.now() - t0) / 1000;
  console.log(
    'mix realtime ratio',
    (el / (HouseBand.length / SR + 3)).toFixed(3),
    'rms',
    dB(rms(o[0])),
    'peak',
    dB(o[0].reduce((m, x) => Math.max(m, Math.abs(x)), 0)),
    'mixdone',
    ev.filter((v) => v.e == 'mix').map((v) => v.len),
  );
  wav('tests/output/mix.wav', o[0], o[1]);
  const l = new LPMaster();
  l.set(s.lp);
  const L = o[0].slice(),
    Rr = o[1].slice();
  for (let k = 0; k + 128 <= L.length; k += 128)
    l.run(L.subarray(k, k + 128), Rr.subarray(k, k + 128), 128, 0);
  console.log(
    'master rms',
    dB(rms(L)),
    'peak',
    dB(L.reduce((m, x) => Math.max(m, Math.abs(x)), 0)),
    'nan',
    L.some((x) => x !== x),
  );
  if (L.some((x) => x !== x || Math.abs(x) > 1)) throw new Error('The master clips or contains NaN');
  wav('tests/output/master.wav', L, Rr);
  // stereo -> mono fold
  s.master.mono = false;
  e.cmd({ type: 'locate', pos: 0 });
  e.cmd({ type: 'play' });
  const q = run(e, 20);
  const m = q[0].map((x, i) => (x + q[1][i]) / 2);
  console.log('stereo L', dB(rms(q[0])), 'R', dB(rms(q[1])), 'mono fold', dB(rms(m)));
  // bleed audible in soloed track
  s.master.mono = true;
  for (const b of [0, 0.4, 1]) {
    s.room.bleed = b;
    e.all();
    s.deck.hiss = false;
    const z = [];
    e.cmd({ type: 'locate', pos: SR * 8 });
    e.cmd({ type: 'play' });
    let acc = 0,
      n = 0,
      on = 0;
    for (let k = 0; k < 3000; k++) {
      e.process([], new Float32Array(128), new Float32Array(128), 128);
      acc += rms(e.bleed[2]);
      n++;
    }
    console.log('bleed', b, 'into guitar mic', dB(acc / n));
  }
})();
