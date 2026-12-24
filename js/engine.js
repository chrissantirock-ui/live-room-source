/* Live Room - tape machine, room and console DSP.
   Runs inside an AudioWorklet; also loaded on the page (offline mastering) and in tests. */
(function (G) {
  'use strict';
  const SR = G.sampleRate || 48000;
  const NT = 8,
    CH = 65536,
    CB = 16,
    CM = 65535,
    CR = 9,
    BLK = 128;
  const MAXS = 480 * SR; // eight-minute reel
  const XF = 384; // punch crossfade, samples
  const TAU = Math.PI * 2,
    DN = 1e-18;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const db = (d) => Math.pow(10, d / 20);
  const VU0 = 0.2; // average level that reads 0 VU

  function faderGain(p) {
    if (p <= 0.005) return 0;
    return db(p >= 0.75 ? (p - 0.75) * 40 : -60 * Math.pow(1 - p / 0.75, 1.5));
  }
  function herm(a, b, c, d, f) {
    const c1 = 0.5 * (c - a),
      c2 = a - 2.5 * b + 2 * c - 0.5 * d,
      c3 = 0.5 * (d - a) + 1.5 * (b - c);
    return ((c3 * f + c2) * f + c1) * f + b;
  }

  class LP1 {
    constructor(f) {
      this.z = 0;
      this.set(f);
    }
    set(f) {
      this.a = 1 - Math.exp((-TAU * f) / SR);
    }
    p(x) {
      return (this.z += this.a * (x - this.z) + DN);
    }
    run(b, n) {
      let z = this.z;
      const a = this.a;
      for (let i = 0; i < n; i++) {
        z += a * (b[i] - z) + DN;
        b[i] = z;
      }
      this.z = z;
    }
    hp(b, n) {
      let z = this.z;
      const a = this.a;
      for (let i = 0; i < n; i++) {
        z += a * (b[i] - z) + DN;
        b[i] -= z;
      }
      this.z = z;
    }
  }

  class BQ {
    constructor(t, f, g, q) {
      this.z1 = this.z2 = 0;
      this.flat = true;
      this.b0 = 1;
      this.b1 = this.b2 = this.a1 = this.a2 = 0;
      if (t) this.set(t, f, g, q);
    }
    set(t, f, g, q) {
      const w = (TAU * Math.min(f, SR * 0.45)) / SR,
        c = Math.cos(w),
        s = Math.sin(w),
        A = Math.pow(10, g / 40),
        al = s / (2 * q);
      let b0, b1, b2, a0, a1, a2;
      if (t === 'pk') {
        b0 = 1 + al * A;
        b1 = a1 = -2 * c;
        b2 = 1 - al * A;
        a0 = 1 + al / A;
        a2 = 1 - al / A;
      } else if (t === 'hp') {
        b0 = b2 = (1 + c) / 2;
        b1 = -(1 + c);
        a0 = 1 + al;
        a1 = -2 * c;
        a2 = 1 - al;
      } else if (t === 'lp') {
        b0 = b2 = (1 - c) / 2;
        b1 = 1 - c;
        a0 = 1 + al;
        a1 = -2 * c;
        a2 = 1 - al;
      } else {
        const k = 2 * Math.sqrt(A) * al,
          m = t === 'ls' ? 1 : -1;
        b0 = A * (A + 1 - m * (A - 1) * c + k);
        b1 = m * 2 * A * (A - 1 - m * (A + 1) * c);
        b2 = A * (A + 1 - m * (A - 1) * c - k);
        a0 = A + 1 + m * (A - 1) * c + k;
        a1 = -m * 2 * (A - 1 + m * (A + 1) * c);
        a2 = A + 1 + m * (A - 1) * c - k;
      }
      this.b0 = b0 / a0;
      this.b1 = b1 / a0;
      this.b2 = b2 / a0;
      this.a1 = a1 / a0;
      this.a2 = a2 / a0;
      this.flat = (t === 'pk' || t === 'ls' || t === 'hs') && Math.abs(g) < 0.05;
      return this;
    }
    run(b, n) {
      if (this.flat) return;
      let z1 = this.z1,
        z2 = this.z2;
      const { b0, b1, b2, a1, a2 } = this;
      for (let i = 0; i < n; i++) {
        const x = b[i],
          y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2 + DN;
        z2 = b2 * x - a2 * y;
        b[i] = y;
      }
      this.z1 = z1;
      this.z2 = z2;
    }
  }

  class DL {
    constructor(len) {
      let s = 16;
      while (s < len + 4) s <<= 1;
      this.b = new Float32Array(s);
      this.m = s - 1;
      this.w = 0;
    }
    put(x) {
      this.b[this.w] = x;
      this.w = (this.w + 1) & this.m;
    }
    get(d) {
      return this.b[(this.w - d) & this.m];
    }
    getf(d) {
      const i = d | 0,
        f = d - i,
        a = this.b[(this.w - i) & this.m];
      return a + f * (this.b[(this.w - i - 1) & this.m] - a);
    }
    ap(x, d, g) {
      const v = this.b[(this.w - d) & this.m],
        u = x - g * v;
      this.put(u);
      return v + g * u;
    }
  }

  /* Magnetic tape record path: highs are pre-emphasised so they saturate first. */
  class TapePrint {
    constructor(gen) {
      this.e = new LP1(2600);
      this.d = new LP1(2600);
      this.l1 = new LP1(gen ? 13000 : 19000);
      this.l2 = new LP1(gen ? 13000 : 19000);
      this.dc = new LP1(12);
      this.gen = gen;
      this.drop = 1;
      this.dt = 1;
    }
    run(b, n) {
      const E = 0.9,
        C = 0.72,
        B = 0.06;
      for (let i = 0; i < n; i++) {
        let x = b[i];
        x += E * (x - this.e.p(x));
        let y = C * (Math.tanh((x + B) / C) - Math.tanh(B / C));
        const l = this.d.p(y);
        y = (y + E * l) / (1 + E);
        if (this.gen) {
          // bounce wear: tiny oxide dropouts plus another layer of hiss
          if (Math.random() < 1.6 / SR) this.dt = 0.62 + Math.random() * 0.3;
          else if (Math.random() < 30 / SR) this.dt = 1;
          this.drop += (this.dt - this.drop) * 0.004;
          y = y * this.drop + (Math.random() - 0.5) * 0.0011;
        }
        y = this.l2.p(this.l1.p(y));
        b[i] = y - this.dc.p(y);
      }
    }
  }

  class Strip {
    constructor() {
      this.tone = new LP1(16500);
      this.bump = new BQ('pk', 72, 1.6, 0.8);
      this.lo = new BQ();
      this.mid = new BQ();
      this.hi = new BQ();
      this.dc = new LP1(14);
      this.env = 0;
      this.slow = 0;
      this.cg = 1;
      this.gr = 0;
      this.a = 0;
      this.hz = new LP1(5200);
    }
    set(t) {
      this.lo.set('ls', 110, t.bass, 0.7);
      this.mid.set('pk', 1600, t.mid, 0.65);
      this.hi.set('hs', 7000, t.treble, 0.7);
      this.a = t.comp;
    }
    run(b, n, hiss) {
      this.tone.run(b, n);
      this.bump.run(b, n);
      if (hiss)
        for (let i = 0; i < n; i++) {
          const w = (Math.random() - 0.5) * hiss;
          b[i] += w - 0.6 * this.hz.p(w);
        }
      this.lo.run(b, n);
      this.mid.run(b, n);
      this.hi.run(b, n);
      const a = this.a;
      if (a < 0.01) {
        this.gr *= 0.9;
        return;
      }
      const thr = -10 - 24 * a,
        slope = 0.35 + 0.42 * a,
        mk = db(slope * (-thr - 8) * 0.62);
      const at = 1 - Math.exp(-16 / (0.006 * SR)),
        rl = 1 - Math.exp(-16 / (0.14 * SR)),
        rs = 1 - Math.exp(-16 / (0.9 * SR));
      for (let k = 0; k < n; k += 16) {
        let pk = 0;
        for (let i = k; i < k + 16; i++) {
          const v = Math.abs(b[i]);
          if (v > pk) pk = v;
        }
        this.env += (pk - this.env) * (pk > this.env ? at : rl);
        this.slow += (this.env - this.slow) * rs;
        const lv = 20 * Math.log10(Math.max(this.env, this.slow * 0.8) + 1e-7) - thr; // opto cell: slow second release
        const ov = lv <= -5 ? 0 : lv >= 5 ? lv : ((lv + 5) * (lv + 5)) / 20;
        this.gr = ov * slope;
        const tg = db(-this.gr) * mk;
        let g = this.cg;
        const st = (tg - g) / 16;
        for (let i = k; i < k + 16; i++) {
          g += st;
          let y = b[i] * g;
          y += 0.22 * a * y * y;
          y /= 1 + 0.16 * a * Math.abs(y);
          b[i] = y - this.dc.p(y);
        }
        this.cg = tg;
      }
    }
  }

  class Plate {
    constructor() {
      const k = SR / 29761,
        D = (v) => Math.round(v * k);
      this.k = k;
      this.pre = new DL(SR * 0.05);
      this.bw = new LP1(9000);
      this.hp = new LP1(170);
      this.dn = [142, 107, 379, 277].map(D);
      this.df = this.dn.map((d) => new DL(d));
      this.n = {
        a1: D(672),
        d1: D(4453),
        a2: D(1800),
        d2: D(3720),
        b1: D(908),
        e1: D(4217),
        b2: D(2656),
        e2: D(3163),
      };
      this.A1 = new DL(D(672) + 40);
      this.D1 = new DL(D(4453));
      this.A2 = new DL(D(1800));
      this.D2 = new DL(D(3720));
      this.B1 = new DL(D(908) + 40);
      this.E1 = new DL(D(4217));
      this.B2 = new DL(D(2656));
      this.E2 = new DL(D(3163));
      this.la = new LP1(6500);
      this.lb = new LP1(6500);
      this.ph = 0;
      this.decay = 0.6;
      this.idle = 1e9;
      this.t = [266, 2974, 1913, 1996, 1990, 187, 1066, 353, 3627, 1228, 2673, 2111, 335, 121].map(D);
    }
    set(f) {
      this.decay = 0.35 + 0.53 * f.plateDecay;
      this.la.set(3500 + 6000 * f.plateTone);
      this.lb.set(3500 + 6000 * f.plateTone);
    }
    run(inp, out, n, g) {
      let e = 0;
      for (let i = 0; i < n; i++) e += Math.abs(inp[i]);
      if (e < 1e-6) {
        if (this.idle > SR * 8) return;
        this.idle += n;
      } else this.idle = 0;
      const N = this.n,
        T = this.t,
        dc = this.decay,
        pd = (0.012 * SR) | 0;
      for (let i = 0; i < n; i++) {
        this.pre.put(inp[i] + DN);
        let x = this.pre.get(pd);
        x -= this.hp.p(x);
        x = this.bw.p(x);
        x = this.df[0].ap(x, this.dn[0], 0.75);
        x = this.df[1].ap(x, this.dn[1], 0.75);
        x = this.df[2].ap(x, this.dn[2], 0.625);
        x = this.df[3].ap(x, this.dn[3], 0.625);
        this.ph += (TAU * 0.9) / SR;
        if (this.ph > TAU) this.ph -= TAU;
        const m = Math.sin(this.ph) * 9,
          m2 = Math.cos(this.ph) * 9;
        const fl = this.D2.get(N.d2),
          fr = this.E2.get(N.e2);
        let u = x + dc * fr,
          v = this.A1.getf(N.a1 + 12 + m),
          w = u + 0.7 * v;
        this.A1.put(w);
        this.D1.put(v - 0.7 * w);
        let y = this.la.p(this.D1.get(N.d1)) * dc;
        this.D2.put(this.A2.ap(y, N.a2, 0.5));
        u = x + dc * fl;
        v = this.B1.getf(N.b1 + 12 + m2);
        w = u + 0.7 * v;
        this.B1.put(w);
        this.E1.put(v - 0.7 * w);
        y = this.lb.p(this.E1.get(N.e1)) * dc;
        this.E2.put(this.B2.ap(y, N.b2, 0.5));
        out[i] +=
          g *
          0.5 *
          (this.E1.get(T[0]) +
            this.E1.get(T[1]) -
            this.B2.get(T[2]) +
            this.E2.get(T[3]) -
            this.D1.get(T[4]) -
            this.A2.get(T[5]) -
            this.D2.get(T[6]) +
            this.D1.get(T[7]) +
            this.D1.get(T[8]) -
            this.A2.get(T[9]) +
            this.D2.get(T[10]) -
            this.E1.get(T[11]) -
            this.B2.get(T[12]) -
            this.E2.get(T[13]));
      }
    }
  }

  /* Two dispersive springs: stretched all-pass chains give the downward chirp and drip. */
  class Spring {
    constructor() {
      this.s = [
        [0.037, 5, 0.62],
        [0.0465, 6, 0.58],
      ].map(([t, K, g]) => ({
        d: new DL(SR * 0.08),
        n: Math.round(t * SR),
        K,
        g,
        M: 26,
        st: new Float32Array(26 * K),
        k: 0,
        l: new LP1(4300),
        y: 0,
      }));
      this.il = new LP1(4600);
      this.ih = new LP1(160);
      this.o = new LP1(4200);
      this.fb = 0.66;
      this.idle = 1e9;
    }
    set(f) {
      this.fb = 0.42 + 0.42 * f.springTension;
    }
    run(inp, out, n, g) {
      let e = 0;
      for (let i = 0; i < n; i++) e += Math.abs(inp[i]);
      if (e < 1e-6) {
        if (this.idle > SR * 5) return;
        this.idle += n;
      } else this.idle = 0;
      for (let i = 0; i < n; i++) {
        let x = this.il.p(inp[i] + DN);
        x = Math.tanh((x - this.ih.p(x)) * 1.5);
        let o = 0;
        for (const s of this.s) {
          let v = x - this.fb * s.l.p(s.d.get(s.n));
          const S = s.st,
            K = s.K,
            a = s.g;
          let p = s.k;
          for (let m = 0; m < s.M; m++, p += K) {
            const q = S[p],
              u = v - a * q;
            S[p] = u;
            v = q + a * u;
          }
          s.k = (s.k + 1) % K;
          s.d.put(v);
          o += v;
        }
        out[i] += g * 0.55 * this.o.p(o);
      }
    }
  }

  class Echo {
    constructor(fbk) {
      this.d = new DL(SR * 1.1);
      this.l = new LP1(fbk ? 3300 : 5200);
      this.l2 = new LP1(fbk ? 6000 : 7500);
      this.h = new LP1(130);
      this.t = 0.3 * SR;
      this.tt = this.t;
      this.fb = 0;
      this.ph = 0;
      this.idle = 1e9;
    }
    set(sec, fb) {
      this.tt = sec * SR;
      this.fb = fb;
    }
    run(inp, out, n, g) {
      let e = 0;
      for (let i = 0; i < n; i++) e += Math.abs(inp[i]);
      if (e < 1e-6) {
        if (this.idle > SR * 25) {
          this.t = this.tt;
          return;
        }
        this.idle += n;
      } else this.idle = 0;
      for (let i = 0; i < n; i++) {
        this.t += (this.tt - this.t) * 0.00012;
        this.ph += (TAU * 0.85) / SR;
        if (this.ph > TAU) this.ph -= TAU;
        let y = this.d.getf(this.t + 14 * Math.sin(this.ph) + 1.2 * Math.sin(this.ph * 9));
        y = this.l2.p(this.l.p(y));
        y -= this.h.p(y);
        let x = inp[i] + y * this.fb + DN;
        this.d.put(0.8 * Math.tanh(x / 0.8));
        out[i] += g * y * 1.25;
      }
    }
  }

  /* One shared room. Every open mic hears every other player, later and duller with distance. */
  class Room {
    constructor() {
      this.r = Array.from({ length: NT }, () => new Float32Array(8192));
      this.w = 0;
      this.a = new Float32Array(NT * NT);
      this.dl = new Int32Array(NT * NT);
      this.mg = new Float32Array(NT);
      this.md = new Int32Array(NT);
      this.f = Array.from({ length: 8 }, () => new DL(SR * 0.07));
      this.fn = new Int32Array(8);
      this.fg = new Float32Array(8);
      this.fl = new Float32Array(8);
      this.er = new DL(SR * 0.05);
      this.et = [0.0053, 0.0091, 0.0137, 0.0179, 0.0236, 0.0311].map((t) => Math.round(t * SR));
      this.bl = Array.from({ length: NT }, () => new LP1(5000));
      this.bh = Array.from({ length: NT }, () => new LP1(70));
      this.damp = 0.5;
      this.mh = new LP1(45);
      this.ml = new LP1(11000);
      this.rev = new Float32Array(BLK);
      this.sum = new Float32Array(BLK);
      this.v = new Float32Array(8);
      this.amt = 0;
      this.idle = 1e9;
      this.act = new Uint8Array(NT);
      this.hold = new Int32Array(NT);
    }
    set(s) {
      const T = s.tracks,
        R = s.room;
      this.amt = R.bleed;
      const bf = R.baffles ? 0.42 : 1;
      for (let i = 0; i < NT; i++) {
        this.bl[i].set(R.baffles ? 2100 : 5200);
        for (let j = 0; j < NT; j++) {
          const d = Math.max(0.6, Math.hypot(T[i].x - T[j].x, T[i].y - T[j].y));
          this.a[i * NT + j] = i === j ? 0 : (0.5 * bf) / d;
          this.dl[i * NT + j] = Math.round((d / 343) * SR);
        }
        const d = Math.max(0.5, Math.hypot(T[i].x - R.mx, T[i].y - R.my));
        this.mg[i] = 0.95 / (0.6 + d);
        this.md[i] = Math.round((d / 343) * SR);
      }
      const sc = [0.62, 1, 1.45][R.size],
        rt = [0.28, 0.62, 1.25][R.size];
      this.damp = [0.42, 0.55, 0.68][R.size];
      [11.3, 13.7, 17.9, 19.3, 23.9, 27.1, 31.7, 37.3].forEach((m, i) => {
        const t = (m * sc) / 1000;
        this.fn[i] = Math.round(t * SR);
        this.fg[i] = Math.pow(10, (-3 * t) / rt);
      });
      this.revG = [0.32, 0.42, 0.5][R.size];
    }
    /* src: 8 source buffers; bleed: 8 outputs or null; mic: room-mic output or null */
    run(src, n, bleed, mic) {
      const M = 8191,
        w0 = this.w,
        S = this.sum,
        V = this.rev;
      S.fill(0);
      let any = false;
      for (let j = 0; j < NT; j++) {
        const r = this.r[j],
          b = src[j];
        let e = 0;
        for (let i = 0; i < n; i++) {
          const x = b[i];
          r[(w0 + i) & M] = x;
          S[i] += x;
          e += Math.abs(x);
        }
        if (e > 1e-5) {
          this.hold[j] = 8192;
          any = true;
        } else if (this.hold[j] > 0) this.hold[j] -= n;
        this.act[j] = this.hold[j] > 0 ? 1 : 0;
      }
      this.w = (w0 + n) & M;
      if (any) this.idle = 0;
      else this.idle += n;
      if (this.idle > SR * 2) {
        V.fill(0);
      } else {
        const v = this.v,
          f = this.f,
          fl = this.fl,
          d = this.damp;
        for (let i = 0; i < n; i++) {
          this.er.put(S[i] * 0.5 + DN);
          const e = this.et;
          const x =
            this.er.get(e[0]) * 0.7 -
            this.er.get(e[1]) * 0.6 +
            this.er.get(e[2]) * 0.5 +
            this.er.get(e[3]) * 0.42 -
            this.er.get(e[4]) * 0.34 +
            this.er.get(e[5]) * 0.28;
          let s = 0;
          for (let k = 0; k < 8; k++) {
            fl[k] += d * (f[k].get(this.fn[k]) - fl[k]);
            v[k] = fl[k] * this.fg[k];
            s += v[k];
          }
          s *= 0.25;
          let o = 0;
          for (let k = 0; k < 8; k++) {
            f[k].put(v[k] - s + (k & 1 ? -x : x) * 0.35);
            o += k & 2 ? -v[k] : v[k];
          }
          V[i] = (x * 0.5 + o * 0.8) * this.revG;
        }
      }
      if (bleed)
        for (let i = 0; i < NT; i++) {
          const b = bleed[i];
          b.fill(0);
          if (this.amt < 0.004) continue;
          const am = this.amt;
          for (let j = 0; j < NT; j++) {
            if (j === i || !this.act[j]) continue;
            const g = this.a[i * NT + j] * am,
              dl = this.dl[i * NT + j],
              r = this.r[j];
            for (let k = 0; k < n; k++) b[k] += g * r[(w0 + k - dl) & M];
          }
          for (let k = 0; k < n; k++) b[k] += V[k] * am * 0.22;
          this.bl[i].run(b, n);
          this.bh[i].hp(b, n);
        }
      if (mic) {
        mic.fill(0);
        for (let j = 0; j < NT; j++) {
          if (!this.act[j]) continue;
          const g = this.mg[j],
            dl = this.md[j],
            r = this.r[j];
          for (let k = 0; k < n; k++) mic[k] += g * r[(w0 + k - dl) & M];
        }
        for (let k = 0; k < n; k++) mic[k] += V[k] * 1.5;
        this.mh.hp(mic, n);
        this.ml.run(mic, n);
      }
    }
  }

  /* Disc-cutting chain: mono bass, warm EQ, slow glue compression, tube stage, limiter, surface noise. */
  class LPMaster {
    constructor() {
      this.f = [0, 1].map(() => ({
        ls: new BQ(),
        pr: new BQ(),
        hs: new BQ(),
        l: new LP1(16000),
        dc: new LP1(10),
        d: new DL(128),
      }));
      this.sh = new BQ('hp', 150, 0, 0.7);
      this.env = 0;
      this.cg = 1;
      this.pk = 0;
      this.hold = 0;
      this.lg = 1;
      this.rot = 0;
      this.ck = 0;
      this.cl = new LP1(5200);
      this.rl = new LP1(38);
      this.nl = new LP1(4500);
      this.pops = [0.13, 0.61, 0.64].map((p) => p * SR * 1.8);
      this.S = new Float32Array(BLK);
      this.tick = 0;
      this.set({ on: true, warm: 0.5, glue: 0.5, level: 0.5 });
      this.gr = 0;
    }
    set(p) {
      this.on = p.on;
      const w = p.warm;
      for (const f of this.f) {
        f.ls.set('ls', 115, 3.2 * w, 0.7);
        f.pr.set('pk', 3400, -1.6 * w, 0.7);
        f.hs.set('hs', 8500, -4.5 * w, 0.6);
        f.l.set(19000 - 6500 * w);
      }
      this.dr = 1 + 0.9 * w;
      this.as = 0.07 * w;
      this.thr = -13 - 11 * p.glue;
      this.sl = 0.18 + 0.42 * p.glue;
      this.mk = db(-this.thr * this.sl * 0.42 - 2);
      this.g = db(-3 + 17 * p.level);
    }
    run(L, R, n, crackle) {
      if (this.on) {
        const S = this.S,
          B = [L, R];
        for (let i = 0; i < n; i++) {
          const m = (L[i] + R[i]) * 0.5 * this.g;
          S[i] = (L[i] - R[i]) * 0.5 * this.g;
          L[i] = m;
        }
        this.sh.run(S, n);
        for (let i = 0; i < n; i++) {
          const m = L[i],
            s = S[i];
          L[i] = m + s;
          R[i] = m - s;
        }
        for (let c = 0; c < 2; c++) {
          const f = this.f[c];
          f.ls.run(B[c], n);
          f.pr.run(B[c], n);
          f.hs.run(B[c], n);
          f.l.run(B[c], n);
        }
        const at = 1 - Math.exp(-16 / (0.028 * SR)),
          rl = 1 - Math.exp(-16 / (0.32 * SR));
        for (let k = 0; k < n; k += 16) {
          const e = Math.min(k + 16, n);
          let p = 0;
          for (let i = k; i < e; i++) p += L[i] * L[i] + R[i] * R[i];
          p = Math.sqrt(p / (2 * (e - k))) * 1.3;
          this.env += (p - this.env) * (p > this.env ? at : rl);
          const lv = 20 * Math.log10(this.env + 1e-7) - this.thr,
            ov = lv <= -6 ? 0 : lv >= 6 ? lv : ((lv + 6) * (lv + 6)) / 24;
          this.gr = ov * this.sl;
          const tg = db(-this.gr) * this.mk,
            st = (tg - this.cg) / (e - k);
          let g = this.cg;
          const dr = this.dr,
            as = this.as,
            t0 = Math.tanh(as);
          for (let i = k; i < e; i++) {
            g += st;
            for (let c = 0; c < 2; c++) {
              const b = B[c];
              let y = (Math.tanh(b[i] * g * dr * 0.8 + as) - t0) / (dr * 0.8);
              b[i] = y - this.f[c].dc.p(y);
            }
            const a = Math.max(Math.abs(L[i]), Math.abs(R[i]));
            if (a >= this.pk) {
              this.pk = a;
              this.hold = 110;
            } else if (this.hold > 0) this.hold--;
            else this.pk *= 0.99985;
            const want = this.pk > 0.86 ? 0.86 / this.pk : 1;
            this.lg += (want - this.lg) * (want < this.lg ? 0.06 : 0.0008);
            for (let c = 0; c < 2; c++) {
              const d = this.f[c].d;
              d.put(B[c][i]);
              B[c][i] = clamp(d.get(100) * this.lg, -0.89, 0.89);
            }
          }
          this.cg = tg;
        }
      }
      if (crackle > 0)
        for (let i = 0; i < n; i++) {
          this.rot++;
          if (this.rot > SR * 1.8) this.rot = 0;
          if (Math.random() < 7 / SR)
            this.tick += (Math.random() < 0.5 ? -1 : 1) * Math.pow(Math.random(), 4) * 0.5;
          if (Math.random() < 90 / SR) this.tick += (Math.random() - 0.5) * 0.035;
          for (const p of this.pops) if (this.rot === (p | 0)) this.tick += 0.11;
          const c = this.cl.p(this.tick);
          this.tick *= 0.72;
          const h = this.nl.p(Math.random() - 0.5) * 0.004,
            r = this.rl.p(Math.random() - 0.5) * 0.05,
            z = (c * 0.7 + h + r) * crackle;
          L[i] = clamp(L[i] + z, -0.98, 0.98);
          R[i] = clamp(R[i] + z * 0.8, -0.98, 0.98);
        }
    }
  }

  class Engine {
    constructor(post) {
      this.post = post;
      const B = () => new Float32Array(BLK),
        A = () => Array.from({ length: NT }, B);
      this.tape = Array.from({ length: NT }, () => []);
      this.cov = Array.from({ length: NT }, () => new Uint8Array((MAXS >> CR) + 2));
      this.kind = new Array(NT).fill('mic');
      this.raw = A();
      this.live = A();
      this.emit = A();
      this.bleed = A();
      this.roomIn = A();
      this.pr = A();
      this.strips = Array.from({ length: NT }, () => new Strip());
      this.prints = Array.from({ length: NT }, () => new TapePrint(false));
      this.hist = new Float32Array(NT * 4);
      this.gl = new Float32Array(NT);
      this.gr = new Float32Array(NT);
      this.gf = new Float32Array(NT);
      this.pg = new Float32Array(NT).fill(1);
      this.cg = new Float32Array(NT);
      this.roomA = new Room();
      this.roomB = new Room();
      this.plate = new Plate();
      this.spring = new Spring();
      this.echo = new Echo(true);
      this.slap = new Echo(false);
      this.lp = new LPMaster();
      this.sp = B();
      this.ss = B();
      this.se = B();
      this.sl = B();
      this.fx = B();
      this.L = B();
      this.R = B();
      this.bus = B();
      this.mic = B();
      this.pos = 0;
      this.speed = 0;
      this.mode = 'stop';
      this.dir = 0;
      this.sh = 0;
      this.stopAt = Infinity;
      this.pa = new Float64Array(BLK + 1);
      this.wa = new Float64Array(BLK + 1);
      this.wow = new Float32Array(BLK);
      this.ph = [0, 1, 2, 3];
      this.dr = 0;
      this.rec = null;
      this.bounce = null;
      this.mix = null;
      this.deck = null;
      this.cal = null;
      this.lat = 0.03 * SR;
      this.mg = 0;
      this.mt = new Float32Array(NT + 2);
      this.mn = 0;
      this.dirty = new Map();
      this.s = null;
    }
    init(s) {
      this.s = s;
      this.all();
    }
    all() {
      const s = this.s;
      s.tracks.forEach((t, i) => {
        this.strips[i].set(t);
        this.kind[i] = t.kind || 'mic';
      });
      this.roomA.set(s);
      this.roomB.set(s);
      this.plate.set(s.fx);
      this.spring.set(s.fx);
      this.echo.set(0.08 + 0.55 * s.fx.echoTime, 1.02 * s.fx.echoRepeat);
      this.slap.set(0.06 + 0.12 * s.fx.slapTime, 0.04);
      this.lp.set(s.lp);
    }
    param(k, v) {
      const p = k.split('.');
      let o = this.s;
      for (let i = 0; i < p.length - 1; i++) o = o[p[i]];
      o[p[p.length - 1]] = v;
      const s = this.s;
      if (p[0] === 'tracks') {
        const i = +p[1];
        if (p[2] === 'x' || p[2] === 'y') {
          this.roomA.set(s);
          this.roomB.set(s);
        } else if (p[2] === 'kind') this.kind[i] = v;
        else this.strips[i].set(s.tracks[i]);
      } else if (p[0] === 'room') {
        this.roomA.set(s);
        this.roomB.set(s);
      } else if (p[0] === 'fx') {
        this.plate.set(s.fx);
        this.spring.set(s.fx);
        this.echo.set(0.08 + 0.55 * s.fx.echoTime, 1.02 * s.fx.echoRepeat);
        this.slap.set(0.06 + 0.12 * s.fx.slapTime, 0.04);
      } else if (p[0] === 'lp') this.lp.set(s.lp);
    }
    cmd(m) {
      switch (m.type) {
        case 'init':
          this.init(m.state);
          break;
        case 'reset':
          this.finish();
          this.tape = Array.from({ length: NT }, () => []);
          this.cov.forEach((c) => c.fill(0));
          this.mode = 'stop';
          this.speed = 0;
          this.pos = 0;
          this.deck = null;
          this.mix = null;
          this.bounce = null;
          this.dirty.clear();
          break;
        case 'p':
          this.param(m.k, m.v);
          break;
        case 'load':
          this.tape[m.t][m.c] = new Int16Array(m.buf);
          break;
        case 'cov':
          this.cov[m.t].set(m.a);
          break;
        case 'clear':
          this.tape[m.t] = [];
          this.cov[m.t].fill(0);
          break;
        case 'play':
          this.deck = null;
          if (this.rec && this.rec.to === Infinity) this.punchOut();
          else {
            this.mode = 'play';
            this.stopAt = Infinity;
          }
          break;
        case 'stop':
          this.stop();
          break;
        case 'rec':
          m.on ? this.punchIn() : this.punchOut();
          break;
        case 'wind':
          this.stop();
          this.deck = null;
          this.dir = m.dir;
          this.mode = 'wind';
          break;
        case 'locate':
          this.stop();
          this.speed = 0;
          this.mode = 'stop';
          this.pos = clamp(m.pos, 0, MAXS - 1);
          break;
        case 'bounce':
          this.finish();
          this.pos = m.from;
          this.stopAt = m.to;
          this.speed = this.s.deck.vari;
          this.mode = 'play';
          this.bounce = { src: m.src, dst: m.dst, fx: m.fx };
          this.prints[m.dst] = new TapePrint(true);
          this.kind[m.dst] = 'bounce';
          this.rec = this.newRec([{ t: m.dst, k: 'bounce' }], 0);
          break;
        case 'mix':
          this.finish();
          this.deck = null;
          this.pos = m.from;
          this.stopAt = m.to;
          this.mode = 'play';
          this.mix = {
            n: 0,
            L: new Int16Array(CH),
            R: new Int16Array(CH),
            c: 0,
            pr: [new TapePrint(false), new TapePrint(false)],
            end: 0,
          };
          break;
        case 'deck':
          this.stop();
          this.speed = 0;
          this.mode = 'stop';
          this.deck = {
            L: m.L.map((b) => new Int16Array(b)),
            R: m.R.map((b) => new Int16Array(b)),
            len: m.len,
            pos: m.pos || 0,
            fade: 0,
            stop: false,
          };
          break;
        case 'deckstop':
          if (this.deck) this.deck.stop = true;
          break;
        case 'lat':
          this.lat = m.v * SR;
          break;
        case 'cal':
          this.stop();
          this.cal = { n: 0, buf: new Float32Array(Math.round(SR * 2.6)) };
          break;
      }
    }
    newRec(list, lat) {
      const sp = this.speed || this.s.deck.vari;
      for (const l of list) this.hist.fill(0, l.t * 4, l.t * 4 + 4);
      return { from: Math.ceil(this.pos), to: Infinity, wp: this.pos - (lat + 2) * sp, sp, list };
    }
    punchIn() {
      const T = this.s.tracks,
        list = [];
      for (let t = 0; t < NT; t++)
        if (T[t].arm) {
          list.push({ t, k: T[t].src >= 100 ? 'room' : 'mic' });
        }
      if (!list.length) return;
      this.finish();
      this.deck = null;
      if (this.mode !== 'play') {
        this.speed = this.s.deck.vari;
        this.mode = 'play';
        this.stopAt = Infinity;
      }
      for (const l of list) {
        this.prints[l.t] = new TapePrint(false);
        this.kind[l.t] = l.k;
      }
      this.rec = this.newRec(list, this.lat);
      this.post({ e: 'rec', on: true });
    }
    punchOut() {
      const r = this.rec;
      if (r && r.to === Infinity) {
        r.to = Math.floor(this.pos);
        r.sp = this.speed || r.sp;
        this.post({ e: 'rec', on: false });
      }
    }
    stop() {
      this.punchOut();
      if (this.deck) this.deck.stop = true;
      if (this.mix) this.mix.end = 1;
      if (this.mode === 'wind') this.speed = 0;
      this.mode = 'stop';
      this.stopAt = Infinity;
    }
    finish() {
      const r = this.rec;
      if (!r) return;
      this.rec = null;
      if (r.to === Infinity) r.to = Math.floor(this.pos);
      for (const l of r.list) {
        this.flush(l.t);
        this.post({ e: 'cov', t: l.t, a: this.cov[l.t].slice() });
      }
      const b = this.bounce;
      this.bounce = null;
      this.post({ e: 'take', from: r.from, to: r.to, list: r.list, bounce: b });
    }
    flush(t) {
      const c = this.dirty.get(t);
      if (c === undefined) return;
      this.dirty.delete(t);
      const b = this.tape[t][c].slice().buffer;
      this.post({ e: 'chunk', t, c, buf: b }, [b]);
    }
    put(t, k, v) {
      const r = this.rec;
      if (k < r.from || k < 0 || k >= r.to + XF || k >= MAXS) return;
      let g = k - r.from < XF ? (k - r.from) / XF : 1;
      if (k > r.to) g = Math.min(g, 1 - (k - r.to) / XF);
      const c = k >> CB;
      if (this.dirty.get(t) !== c) {
        this.flush(t);
        if (!this.tape[t][c]) this.tape[t][c] = new Int16Array(CH);
        this.dirty.set(t, c);
      }
      const b = this.tape[t][c],
        o = k & CM;
      b[o] = clamp(Math.round(b[o] * (1 - g) + v * g * 32767 + Math.random() - Math.random()), -32768, 32767);
      if (k < r.to) this.cov[t][k >> CR] = 1;
    }
    read(t, P, off, out, n) {
      const tp = this.tape[t];
      for (let i = 0; i < n; i++) {
        const p = P[i] + (off ? off[i] : 0),
          k = Math.floor(p),
          f = p - k;
        if (k < 1) {
          out[i] = 0;
          continue;
        }
        const b = tp[k >> CB],
          o = k & CM;
        if (o >= 1 && o < CH - 2) {
          out[i] = b ? herm(b[o - 1], b[o], b[o + 1], b[o + 2], f) / 32768 : 0;
        } else {
          const q = (j) => {
            const z = tp[j >> CB];
            return z ? z[j & CM] : 0;
          };
          out[i] = herm(q(k - 1), q(k), q(k + 1), q(k + 2), f) / 32768;
        }
      }
    }

    process(inp, oL, oR, n) {
      const s = this.s;
      if (!s) {
        oL.fill(0);
        oR.fill(0);
        return;
      }
      if (this.cal) return this.calib(inp, oL, oR, n);
      const T = s.tracks,
        vari = s.deck.vari;
      // transport
      if (this.mode === 'wind') {
        this.sh += (this.dir * 26 - this.sh) * 0.012;
        this.pos += this.sh * n;
        if (this.pos <= 0 || this.pos >= MAXS - 1) {
          this.pos = clamp(this.pos, 0, MAXS - 1);
          this.mode = 'stop';
        }
        this.speed = 0;
      } else this.sh = 0;
      const tgt = this.mode === 'play' ? vari : 0,
        up = 1 / (0.14 * SR),
        dn = 1 / (0.2 * SR);
      let r = this.rec;
      for (let i = 0; i < n; i++) {
        this.pa[i] = this.pos;
        if (this.speed < tgt) this.speed = Math.min(tgt, this.speed + up);
        else if (this.speed > tgt) this.speed = Math.max(tgt, this.speed - dn);
        this.pos += this.speed;
        if (r) {
          this.wa[i] = r.wp;
          r.wp += r.to === Infinity ? this.speed : r.sp;
        }
      }
      if (r) this.wa[n] = r.wp;
      const w = s.deck.wow,
        P = this.ph;
      for (let i = 0; i < n; i++) {
        P[0] += (TAU * 0.55) / SR;
        P[1] += (TAU * 1.27) / SR;
        P[2] += (TAU * 7.9) / SR;
        P[3] += (TAU * 13.1) / SR;
        this.dr += ((Math.random() - 0.5) * 60 - this.dr) * 0.0004;
        this.wow[i] =
          w *
          (52 * Math.sin(P[0]) +
            17 * Math.sin(P[1]) +
            1.5 * Math.sin(P[2]) +
            0.5 * Math.sin(P[3]) +
            22 * this.dr);
      }
      for (let k = 0; k < 4; k++) if (P[k] > TAU) P[k] -= TAU;
      const rolling = this.speed > 0.0001;
      let solo = false;
      for (const t of T) if (t.solo) solo = true;
      const anyLive = T.some((t) => t.arm && t.src < 100),
        cans = s.deck.cans,
        recOn = r && !this.bounce && r.to === Infinity;
      // sources
      let bmic = false;
      for (let t = 0; t < NT; t++) {
        const tr = T[t],
          raw = this.raw[t],
          lv = this.live[t];
        if (rolling && this.tape[t].length) this.read(t, this.pa, this.wow, raw, n);
        else raw.fill(0);
        const isRoom = tr.src >= 100;
        if (tr.arm && isRoom) bmic = true;
        const c =
          tr.arm && inp && inp.length && tr.src !== 100
            ? inp[Math.min(isRoom ? 0 : tr.src, inp.length - 1)]
            : null;
        if (c) {
          const g = db(tr.gain);
          for (let i = 0; i < n; i++) lv[i] = c[i] * g;
        } else lv.fill(0);
        const input = tr.arm && (recOn || this.mode === 'stop'),
          pg = input ? 0 : 1;
        let g = this.pg[t];
        for (let i = 0; i < n; i++) {
          g += (pg - g) * 0.01;
          raw[i] = raw[i] * g + (cans && !isRoom ? lv[i] * (1 - g) : 0);
        }
        this.pg[t] = g;
        let m = 0;
        if (input && !isRoom) {
          for (let i = 0; i < n; i++) m += Math.abs(lv[i]);
          this.mt[t] += m;
        }
        const em = this.emit[t],
          k = this.kind[t];
        if (tr.booth || (k !== 'mic' && !input) || (isRoom && input)) em.fill(0);
        else em.set(raw);
      }
      this.roomA.run(this.emit, n, this.bleed, null);
      // console strips
      for (const b of [this.sp, this.ss, this.se, this.sl, this.fx, this.L, this.R, this.bus]) b.fill(0);
      const hiss = s.deck.hiss && rolling ? 0.0034 : 0,
        bn = this.bounce;
      for (let t = 0; t < NT; t++) {
        const tr = T[t],
          b = this.raw[t],
          bl = this.bleed[t],
          input = tr.arm && (recOn || this.mode === 'stop');
        const open =
          rolling && !tr.booth && this.kind[t] === 'mic' && this.cov[t][Math.max(0, this.pos | 0) >> CR]
            ? 1
            : 0;
        let g = this.cg[t];
        for (let i = 0; i < n; i++) {
          g += (open - g) * 0.003;
          b[i] += bl[i] * g;
        }
        this.cg[t] = g;
        this.strips[t].run(b, n, this.tape[t].length ? hiss : 0);
        if (!input) {
          let m = 0;
          for (let i = 0; i < n; i++) m += Math.abs(b[i]);
          this.mt[t] += m;
        }
        const inB = !bn || bn.src.includes(t),
          on = !tr.mute && (!solo || tr.solo) && inB,
          f = on ? faderGain(tr.fader) : 0,
          st = !s.master.mono;
        const gl = st && tr.pan > 0 ? 0 : 1,
          gr = st && tr.pan < 0 ? 0 : 1,
          k = st && tr.pan ? 1.19 : 1;
        const f0 = this.gf[t],
          f1 = f0 + (f - f0) * 0.3,
          l0 = this.gl[t],
          l1 = l0 + (gl * k - l0) * 0.2,
          r0 = this.gr[t],
          r1 = r0 + (gr * k - r0) * 0.2;
        const q = 1 / n,
          ps = tr.plate * tr.plate,
          sps = tr.spring * tr.spring,
          es = tr.echo * tr.echo,
          sls = tr.slap * tr.slap;
        for (let i = 0; i < n; i++) {
          const x = b[i] * (f0 + (f1 - f0) * i * q);
          this.bus[i] += x;
          this.L[i] += x * (l0 + (l1 - l0) * i * q);
          this.R[i] += x * (r0 + (r1 - r0) * i * q);
          this.sp[i] += x * ps;
          this.ss[i] += x * sps;
          this.se[i] += x * es;
          this.sl[i] += x * sls;
        }
        this.gf[t] = f1;
        this.gl[t] = l1;
        this.gr[t] = r1;
      }
      const F = s.fx;
      this.slap.run(this.sl, this.fx, n, F.slapReturn * 1.3);
      this.echo.run(this.se, this.fx, n, F.echoReturn * 1.2);
      this.plate.run(this.sp, this.fx, n, F.plateReturn * 1.1);
      this.spring.run(this.ss, this.fx, n, F.springReturn);
      // mix bus: transformer-style soft limit
      const mg = faderGain(s.master.fader),
        m0 = this.mg,
        m1 = m0 + (mg - m0) * 0.3;
      this.mg = m1;
      for (let i = 0; i < n; i++) {
        const g = m0 + ((m1 - m0) * i) / n;
        let l = (this.L[i] + this.fx[i]) * g,
          q = (this.R[i] + this.fx[i]) * g;
        this.bus[i] += bn && bn.fx ? this.fx[i] : 0;
        this.L[i] = 0.96 * Math.tanh(l / 0.96);
        this.R[i] = 0.96 * Math.tanh(q / 0.96);
      }
      // record heads
      if (bmic || (r && r.list.some((l) => l.k === 'room'))) {
        for (let t = 0; t < NT; t++) {
          const b = this.roomIn[t],
            tr = T[t];
          const lv = tr.arm && tr.src < 100 && (recOn || this.mode === 'stop' || r);
          if (tr.booth || (!lv && this.kind[t] !== 'mic') || (tr.arm && tr.src >= 100)) {
            b.fill(0);
            continue;
          }
          if (lv) b.set(this.live[t]);
          else if (this.tape[t].length && (r || rolling)) this.read(t, r ? this.wa : this.pa, null, b, n);
          else b.fill(0);
        }
        this.roomB.run(this.roomIn, n, null, this.mic);
      }
      for (let t = 0; t < NT; t++)
        if (T[t].arm && T[t].src >= 100) {
          const b = this.pr[t],
            g = db(T[t].gain);
          for (let i = 0; i < n; i++) b[i] = this.mic[i] * g * 0.6 + this.live[t][i];
          if (recOn || this.mode === 'stop') {
            let m = 0;
            for (let i = 0; i < n; i++) m += Math.abs(b[i]);
            this.mt[t] += m;
          }
        }
      if (r) {
        for (const l of r.list) {
          const b = this.pr[l.t];
          if (l.k === 'bounce') b.set(this.bus);
          else if (l.k === 'mic') b.set(this.live[l.t]);
          this.prints[l.t].run(b, n);
          const H = this.hist,
            h = l.t * 4;
          for (let i = 0; i < n; i++) {
            H[h] = H[h + 1];
            H[h + 1] = H[h + 2];
            H[h + 2] = H[h + 3];
            H[h + 3] = b[i];
            const p0 = this.wa[i],
              p1 = this.wa[i + 1],
              d = p1 - p0;
            if (d <= 0) continue;
            for (let k = Math.floor(p0) + 1; k <= p1; k++)
              this.put(l.t, k, herm(H[h], H[h + 1], H[h + 2], H[h + 3], (k - p0) / d));
          }
        }
        if (r.wp >= r.to + XF) this.finish();
      }
      // quarter-inch mix machine
      const mx = this.mix;
      if (mx) {
        const l = this.L,
          q = this.R;
        mx.pr[0].run(l, n);
        mx.pr[1].run(q, n);
        for (let i = 0; i < n; i++) {
          let g = 1;
          if (mx.end) {
            g = Math.max(0, 1 - mx.end / 2400);
            mx.end++;
          }
          mx.L[mx.n] = clamp(Math.round(l[i] * g * 32767 + Math.random() - Math.random()), -32768, 32767);
          mx.R[mx.n] = clamp(Math.round(q[i] * g * 32767 + Math.random() - Math.random()), -32768, 32767);
          mx.n++;
          if (mx.n === CH) this.mixFlush(mx, CH);
          if (mx.end > 2400) {
            const len = mx.c * CH + mx.n;
            if (mx.n) this.mixFlush(mx, mx.n);
            this.mix = null;
            this.post({ e: 'mix', len });
            break;
          }
        }
      }
      // finished-mix playback through the cutting chain
      const dk = this.deck;
      if (dk) {
        const l = this.L,
          q = this.R;
        for (let i = 0; i < n; i++) {
          if (dk.stop) dk.fade = Math.max(0, dk.fade - 0.0008);
          else dk.fade = Math.min(1, dk.fade + 0.002);
          const p = dk.pos;
          if (p < dk.len) {
            l[i] = (dk.L[p >> CB][p & CM] / 32768) * dk.fade;
            q[i] = (dk.R[p >> CB][p & CM] / 32768) * dk.fade;
          } else {
            l[i] = q[i] = 0;
          }
          dk.pos++;
        }
        this.lp.run(l, q, n, s.lp.crackle ? 0.9 * dk.fade : 0);
        if ((dk.stop && dk.fade === 0) || dk.pos > dk.len + SR * 0.5) {
          this.deck = null;
          this.post({ e: 'deckend' });
        }
      }
      let a = 0,
        b = 0;
      for (let i = 0; i < n; i++) {
        const l = this.L[i],
          q = this.R[i];
        a += Math.abs(l);
        b += Math.abs(q);
        oL[i] = l;
        oR[i] = q;
      }
      this.mt[8] += a;
      this.mt[9] += b;
      if (this.mode === 'play' && (this.pos >= this.stopAt || this.pos >= MAXS - 200)) this.stop();
      this.mn += n;
      if (this.mn >= SR / 32) {
        const m = new Float32Array(NT + 2);
        for (let i = 0; i < NT + 2; i++) m[i] = ((this.mt[i] / this.mn) * 1.11) / VU0;
        this.mt.fill(0);
        this.mn = 0;
        this.post({
          e: 'm',
          m,
          pos: this.pos,
          mode: this.mode,
          sp: this.mode === 'wind' ? this.sh : this.speed,
          rec: !!recOn,
          mix: !!this.mix,
          bounce: !!this.bounce,
          deck: this.deck ? this.deck.pos : -1,
          gr: Array.from(this.strips, (x) => (x.a > 0.01 ? x.gr : 0)),
        });
      }
    }
    mixFlush(mx, n) {
      const l = mx.L.slice(0, n).buffer,
        r = mx.R.slice(0, n).buffer;
      this.post({ e: 'mixchunk', c: mx.c, L: l, R: r }, [l, r]);
      mx.c++;
      mx.n = 0;
    }
    calib(inp, oL, oR, n) {
      const c = this.cal,
        L = SR * 0.5;
      for (let i = 0; i < n; i++) {
        if (c.n >= c.buf.length) {
          oL[i] = oR[i] = 0;
          continue;
        }
        const p = (c.n - SR * 0.2) % L;
        oL[i] = oR[i] =
          c.n > SR * 0.2 && c.n < SR * 2.2 && p < 240
            ? 0.7 * Math.sin((TAU * (800 + p * 12) * p) / SR) * Math.sin((Math.PI * p) / 240)
            : 0;
        c.buf[c.n] = inp && inp[0] ? inp[0][i] : 0;
        c.n++;
      }
      if (c.n >= c.buf.length) {
        this.cal = null;
        this.post({ e: 'cal', buf: c.buf });
      }
    }
  }

  G.LiveRoomDSP = { Engine, LPMaster, faderGain, SR, CH, CB, CR, MAXS, VU0, NT, XF };
  if (typeof G.registerProcessor === 'function')
    G.registerProcessor(
      'live-room',
      class extends G.AudioWorkletProcessor {
        constructor() {
          super();
          this.e = new Engine((m, t) => this.port.postMessage(m, t || []));
          this.port.onmessage = (e) => this.e.cmd(e.data);
        }
        process(i, o) {
          const c = o[0];
          this.e.process(i[0], c[0], c[1] || c[0], c[0].length);
          return true;
        }
      },
    );
})(globalThis);
