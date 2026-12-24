/* The house band: an original soul groove, played by synthesised musicians who share one drifting tempo. */
(function (G) {
  'use strict';
  const { SR, CH, Engine } = G.LiveRoomDSP,
    TAU = Math.PI * 2;
  function rng(seed) {
    return () => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

  // bar -> chord root and voicing (18 bars and a held ending)
  const DM = [50, [57, 60, 65, 69]],
    GG = [43, [59, 62, 65, 69]],
    BB = [46, [58, 62, 65, 69]],
    AM = [45, [57, 60, 64, 67]],
    GM = [43, [58, 62, 65, 67]],
    A7 = [45, [57, 61, 64, 67]];
  const FORM = [DM, GG, DM, GG, DM, GG, BB, AM, GM, A7, DM, GG, BB, AM, GM, A7, BB, A7, DM];
  const BARS = FORM.length;
  // tempo breathes: settles after the intro, pushes in the second half, slows into the last chord
  const bpm = (b) =>
    95 + (b < 2 ? -1 : 0) + 1.4 * Math.sin(b * 0.7) + (b > 9 ? 1.8 : 0) - (b > 16.4 ? (b - 16.4) * 7 : 0);
  const GRID = [0.35];
  for (let i = 0; i < BARS * 16 + 32; i++) GRID.push(GRID[i] + (15 / bpm(i / 16)) * (i % 2 ? 0.93 : 1.07));
  const at = (s) => {
    const i = Math.floor(s);
    return GRID[i] + (s - i) * (GRID[i + 1] - GRID[i]);
  };
  const LEN = Math.round((at((BARS - 1) * 16) + 4.6) * SR);

  function pluck(o, t, f, dur, v, bright, damp, R) {
    const n0 = Math.round(t * SR),
      P = SR / f - 0.5,
      N = Math.floor(P),
      fr = P - N,
      d = new Float32Array(N + 1);
    let z = 0,
      mean = 0;
    for (let i = 0; i <= N; i++) {
      z += bright * (R() * 2 - 1 - z);
      d[i] = z;
      mean += z / (N + 1);
    }
    let pk = 0;
    for (let i = 0; i <= N; i++) {
      d[i] -= mean;
      pk = Math.max(pk, Math.abs(d[i]));
    }
    const g = v / pk,
      hold = dur * SR,
      tail = 0.09 * SR;
    let w = 0,
      l = 0,
      len = N + 1,
      lp = 0;
    for (let i = 0; i < hold + tail * 3 && n0 + i < o.length; i++) {
      const a = d[w],
        b = d[(w + 1) % len],
        x = b * fr + a * (1 - fr);
      l += (1 - damp) * (x - l);
      const k = i > hold ? 0.94 : 0.9985;
      d[w] = l * k;
      w = (w + 1) % len;
      const e = i > hold ? Math.exp(-(i - hold) / tail) : 1;
      lp += 0.6 * (x - lp);
      o[n0 + i] += lp * g * e * Math.min(1, i / 40);
    }
  }

  function drums(o, R) {
    const kick = (t, v) => {
      const n = (t * SR) | 0;
      let p = 0;
      for (let i = 0; i < 0.42 * SR; i++) {
        const s = i / SR;
        p += (TAU * (50 + 75 * Math.exp(-s * 38))) / SR;
        o[n + i] += v * (Math.sin(p) * Math.exp(-s * 10.5) + (R() - 0.5) * 0.5 * Math.exp(-s * 420));
      }
    };
    const snare = (t, v) => {
      const n = (t * SR) | 0;
      let l = 0,
        h = 0,
        m = 0;
      for (let i = 0; i < 0.3 * SR; i++) {
        const s = i / SR,
          x = R() * 2 - 1;
        l += 0.55 * (x - l);
        h += 0.12 * (l - h);
        m += 0.3 * (l - h - m);
        o[n + i] +=
          v *
          (0.55 * Math.sin(TAU * (186 + 40 * Math.exp(-s * 60)) * s) * Math.exp(-s * 24) +
            0.22 * Math.sin(TAU * 331 * s) * Math.exp(-s * 32) +
            1.05 * m * Math.exp(-s * (17 + 6 * (1 - v))));
      }
    };
    const hat = (t, v, open) => {
      const n = (t * SR) | 0;
      let a = 0,
        b = 0;
      const dk = open ? 9 : 48;
      for (let i = 0; i < (open ? 0.35 : 0.09) * SR; i++) {
        const s = i / SR;
        let x = (R() * 2 - 1) * 0.6;
        for (const f of [3170, 4210, 5330, 6790])
          x += Math.sin(TAU * f * s + 2 * Math.sin(TAU * f * 1.34 * s)) * 0.17;
        a += 0.5 * (x - a);
        b += 0.5 * (x - a - b);
        o[n + i] += v * (x - a - b * 0.4) * Math.exp(-s * dk) * 0.6;
      }
    };
    const tom = (t, f, v) => {
      const n = (t * SR) | 0;
      let p = 0;
      for (let i = 0; i < 0.4 * SR; i++) {
        const s = i / SR;
        p += (TAU * f * (1 + 0.35 * Math.exp(-s * 30))) / SR;
        o[n + i] += v * (Math.sin(p) * Math.exp(-s * 9) + (R() - 0.5) * 0.25 * Math.exp(-s * 90));
      }
    };
    const cym = (t, v) => {
      const n = (t * SR) | 0;
      let a = 0;
      for (let i = 0; i < 2.6 * SR && n + i < o.length; i++) {
        const s = i / SR;
        let x = R() * 2 - 1;
        for (const f of [2110, 3470, 4930, 6110])
          x += 0.35 * Math.sin(TAU * f * s + 3 * Math.sin(TAU * f * 0.71 * s));
        a += 0.38 * (x - a);
        o[n + i] += v * (x - a) * Math.exp(-s * 1.7) * 0.3;
      }
    };
    const J = () => (R() - 0.5) * 0.008;
    for (let b = 0; b < BARS - 1; b++) {
      const S = b * 16;
      if (b === 0) {
        [0, 4, 8].forEach((k) => hat(at(S + k), 0.3));
        [10, 11].forEach((k) => snare(at(S + k), 0.35));
        tom(at(S + 12), 150, 0.4);
        tom(at(S + 13), 150, 0.35);
        tom(at(S + 14), 105, 0.5);
        tom(at(S + 15), 82, 0.55);
        continue;
      }
      (b % 2 ? [0, 6, 10] : [0, 7, 10]).forEach((k, i) =>
        kick(at(S + k) + J(), 0.62 - i * 0.07 + R() * 0.05),
      );
      snare(at(S + 4) + 0.007 + J(), 0.56 + R() * 0.06);
      snare(at(S + 12) + 0.007 + J(), 0.6 + R() * 0.06);
      if (R() > 0.45) snare(at(S + 9) + J(), 0.09);
      if (R() > 0.5) snare(at(S + 15) + J(), 0.11);
      for (let k = 0; k < 16; k += 2)
        hat(at(S + k) + J(), (k % 4 ? 0.14 : 0.21) * (0.85 + R() * 0.3), k === 14 && b % 4 === 3);
      if (b === 1 || b === 10 || b === 16) cym(at(S), 0.42);
      if (b === 9 || b === 17) {
        snare(at(S + 13), 0.35);
        tom(at(S + 14), 128, 0.5);
        tom(at(S + 15), 86, 0.58);
      }
      if (b >= 10) for (let k = 0; k < 16; k += 2) hat(at(S + k) + 0.01 + J(), k % 8 === 4 ? 0.3 : 0.08);
    }
    const e = at((BARS - 1) * 16);
    kick(e, 0.65);
    cym(e, 0.55);
  }

  function bass(o, R) {
    const line = (r, nx) => [
      [0, r, 3],
      [3, r, 1.2],
      [6, r + 7, 1.6],
      [8, r + 10, 1.5],
      [10, r + 12, 2],
      [13, r + 7, 1],
      [14, nx > r ? nx - 1 : nx + 1, 1.6],
    ];
    for (let b = 0; b < BARS - 1; b++) {
      if (b === 0) {
        pluck(o, at(12) + 0.01, mtof(33), 0.18, 0.4, 0.16, 0.25, R);
        pluck(o, at(14) + 0.01, mtof(36), 0.18, 0.4, 0.16, 0.25, R);
        continue;
      }
      const r = FORM[b][0] - 12,
        nx = FORM[b + 1][0] - 12;
      for (const [k, m, d] of line(r, nx)) {
        if (k === 13 && R() < 0.4) continue;
        const t = at(b * 16 + k) + 0.012 + (R() - 0.5) * 0.007;
        pluck(o, t, mtof(m), (at(b * 16 + k + d) - at(b * 16 + k)) * 0.86, 0.5 + R() * 0.08, 0.13, 0.22, R);
      }
    }
    pluck(o, at((BARS - 1) * 16) + 0.01, mtof(38), 3.4, 0.6, 0.13, 0.16, R);
  }

  function guitar(o, R) {
    for (let b = 2; b < BARS - 1; b++) {
      const v = FORM[b][1];
      for (const k of [4, 12, ...(b % 2 ? [7] : [14])]) {
        const t = at(b * 16 + k) - 0.004 + (R() - 0.5) * 0.008;
        v.slice(1).forEach((m, i) =>
          pluck(
            o,
            t + i * 0.0045,
            mtof(m + (i ? 0 : 0)),
            k % 4 ? 0.05 : 0.11,
            0.17 + R() * 0.03,
            0.62,
            0.32,
            R,
          ),
        );
      }
    }
    FORM[BARS - 1][1].forEach((m, i) =>
      pluck(o, at((BARS - 1) * 16) + i * 0.028, mtof(m), 3, 0.17, 0.6, 0.2, R),
    );
  }

  function wurli(o, R) {
    const note = (t, f, d, v) => {
      const n = (t * SR) | 0;
      let p = 0;
      for (let i = 0; i < (d + 0.15) * SR && n + i < o.length; i++) {
        const s = i / SR;
        p += (TAU * f) / SR;
        const e = Math.exp(-s * 1.5) * Math.min(1, i / 90) * (s > d ? Math.exp(-(s - d) * 32) : 1);
        const x =
          Math.sin(p + (1.5 * v * 4 * Math.exp(-s * 5) + 0.35) * Math.sin(p * 2)) +
          0.1 * Math.exp(-s * 26) * Math.sin(p * 7);
        o[n + i] += v * e * x * (1 + 0.22 * Math.sin(TAU * 5.4 * (t + s)));
      }
    };
    for (let b = 1; b < BARS; b++) {
      const v = FORM[b][1],
        S = b * 16,
        last = b === BARS - 1;
      for (const [k, d] of last
        ? [[0, 40]]
        : b % 2
          ? [
              [0, 5],
              [6, 3],
              [11, 4],
            ]
          : [
              [0, 7],
              [10, 5],
            ]) {
        const t = at(S + k) + 0.004 + (R() - 0.5) * 0.012;
        v.forEach((m, i) =>
          note(t + i * 0.003, mtof(m), last ? 3.6 : at(S + k + d) - at(S + k) - 0.03, 0.085 + R() * 0.02),
        );
      }
    }
  }

  function organ(o, R) {
    const bars = [
      [0.5, 0.7],
      [1, 1],
      [1.5, 0.45],
      [2, 0.5],
      [3, 0.22],
      [4, 0.12],
    ];
    let sp = 0.8,
      ph = 0;
    const lfo = new Float32Array(o.length);
    for (let i = 0; i < o.length; i++) {
      const b = i / o.length;
      sp += ((b > 0.5 && b < 0.92 ? 6.4 : 0.9) - sp) * 0.00002;
      ph += (TAU * sp) / SR;
      lfo[i] = Math.sin(ph);
    }
    for (let b = 6; b < BARS; b++) {
      const last = b === BARS - 1,
        a = at(b * 16) - 0.01,
        z = last ? a + 3.7 : at((b + 1) * 16) - 0.04,
        n0 = (a * SR) | 0,
        N = ((z - a) * SR) | 0;
      for (const m of FORM[b][1].slice(0, 3)) {
        const f = mtof(m + 12);
        const inc = bars.map(([h]) => (TAU * f * h) / SR),
          pz = inc.map(() => R() * TAU);
        for (let i = 0; i < N + 1200 && n0 + i < o.length; i++) {
          const e = Math.min(1, i / 300) * (i > N ? 1 - (i - N) / 1200 : 1),
            L = lfo[n0 + i];
          let x = 0;
          for (let k = 0; k < inc.length; k++) {
            pz[k] += inc[k] * (1 + 0.0022 * L);
            x += bars[k][1] * Math.sin(pz[k]);
          }
          o[n0 + i] += 0.034 * e * x * (1 + 0.22 * L);
        }
      }
    }
  }

  function lead(o, R) {
    // answering phrases, D blues with a little finger vibrato
    const P = [
      [
        2,
        [
          [2, 69, 2],
          [4, 72, 2],
          [6, 74, 6],
        ],
      ],
      [
        4,
        [
          [2, 77, 1.5],
          [4, 74, 2],
          [6, 72, 2],
          [8, 69, 5],
        ],
      ],
      [
        6,
        [
          [0, 70, 3],
          [4, 74, 3],
          [8, 77, 7],
        ],
      ],
      [
        8,
        [
          [2, 74, 2],
          [4, 72, 1.5],
          [6, 70, 2],
          [8, 67, 6],
        ],
      ],
      [
        9,
        [
          [4, 69, 2],
          [6, 73, 2],
          [8, 76, 6],
        ],
      ],
      [
        10,
        [
          [0, 81, 5],
          [6, 79, 2],
          [8, 77, 2],
          [10, 74, 6],
        ],
      ],
      [
        12,
        [
          [0, 77, 3],
          [4, 74, 2],
          [6, 77, 2],
          [8, 81, 7],
        ],
      ],
      [
        14,
        [
          [0, 82, 3],
          [4, 81, 2],
          [6, 79, 2],
          [8, 77, 2],
          [10, 74, 5],
        ],
      ],
      [
        16,
        [
          [0, 77, 4],
          [6, 74, 2],
          [8, 72, 2],
          [10, 70, 6],
        ],
      ],
      [
        17,
        [
          [4, 73, 2],
          [6, 76, 2],
          [8, 79, 6],
        ],
      ],
      [18, [[0, 74, 30]]],
    ];
    for (const [b, ns] of P)
      for (const [k, m, d] of ns) {
        const n0 = ((at(b * 16 + k) + 0.006 + (R() - 0.5) * 0.01) * SR) | 0,
          N = ((Math.min(at(b * 16 + k + d), LEN / SR - 0.4) - at(b * 16 + k)) * SR) | 0;
        let p = 0,
          l = 0,
          z = 0;
        const f = mtof(m),
          v = 0.23 + R() * 0.04;
        for (let i = 0; i < N + 2400 && n0 + i < o.length; i++) {
          const s = i / SR;
          const vib = Math.min(1, Math.max(0, s - 0.22) * 3) * 0.006 * Math.sin(TAU * 5.3 * s),
            bend = -0.045 * Math.exp(-s * 34);
          p += (f * (1 + vib + bend)) / SR;
          if (p > 1) p--;
          const saw = 2 * p - 1 + 0.6 * (p < 0.42 ? 1 : -1);
          const c = 0.06 + 0.2 * Math.exp(-s * 7);
          l += c * (saw - l);
          z += c * (l - z);
          const e = Math.min(1, i / 70) * Math.exp(-s * 0.95) * (i > N ? 1 - (i - N) / 2400 : 1);
          o[n0 + i] += v * Math.tanh(z * 1.7) * e;
        }
      }
  }

  G.HouseBand = {
    length: LEN,
    /* renders each player to tape through the record path, then prints the room mic in one pass */
    async record(state, onStep) {
      const pause = () => new Promise((r) => setTimeout(r, 0)),
        P = [drums, bass, guitar, wurli, organ, lead],
        out = [],
        names = ['Drums', 'Bass', 'Guitar', 'Electric piano', 'Organ', 'Lead guitar'];
      const e = new Engine(() => {});
      e.init(JSON.parse(JSON.stringify(state)));
      const lev = [0.86, 0.7, 0.62, 0.62, 0.5, 0.64];
      for (let t = 0; t < 6; t++) {
        onStep && onStep(names[t]);
        await pause();
        const b = new Float32Array(LEN);
        P[t](b, rng(41 + t * 97));
        let pk = 0;
        for (let i = 0; i < LEN; i++) pk = Math.max(pk, Math.abs(b[i]));
        const g = lev[t] / pk,
          c = [];
        for (let k = 0; k * CH < LEN; k++) {
          const a = new Int16Array(CH);
          for (let i = 0; i < CH && k * CH + i < LEN; i++) a[i] = Math.round(b[k * CH + i] * g * 32767);
          c[k] = a;
        }
        out[t] = c;
        e.tape[t] = c;
        e.kind[t] = 'mic';
      }
      onStep && onStep('Room mic');
      await pause();
      const room = [];
      for (let k = 0; k * CH < LEN; k++) room[k] = new Int16Array(CH);
      const n = 128,
        pa = new Float64Array(n);
      let pk = 0;
      const tmp = new Float32Array(Math.ceil(LEN / n) * n);
      for (let p = 0; p < LEN; p += n) {
        for (let i = 0; i < n; i++) pa[i] = p + i;
        for (let t = 0; t < 8; t++)
          if (t < 6) e.read(t, pa, null, e.roomIn[t], n);
          else e.roomIn[t].fill(0);
        e.roomB.run(e.roomIn, n, null, e.mic);
        tmp.set(e.mic, p);
        if (p % (n * 1500) === 0) await pause();
      }
      for (let i = 0; i < LEN; i++) pk = Math.max(pk, Math.abs(tmp[i]));
      for (let i = 0; i < LEN; i++) room[i >> 16][i & 65535] = Math.round((tmp[i] / pk) * 0.55 * 32767);
      out[7] = room;
      return out;
    },
  };
})(globalThis);
