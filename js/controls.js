/* Knobs, faders, switches, meters and reels. */
(function (G) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const h = (G.h = (tag, at, ...kids) => {
    const e = document.createElement(tag);
    for (const k in at || {}) {
      const v = at[k];
      if (v == null || v === false) continue;
      if (k === 'on') for (const n in v) e.addEventListener(n, v[n]);
      else if (k === 'html') e.innerHTML = v;
      else if (k in e && typeof v !== 'string' && k !== 'style') e[k] = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    e.append(...kids.flat().filter((x) => x != null));
    return e;
  });
  const svg = (G.svg = (tag, at, ...kids) => {
    const e = document.createElementNS(NS, tag);
    for (const k in at || {}) e.setAttribute(k, at[k]);
    e.append(...kids.flat());
    return e;
  });
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

  /* api.get(path), api.set(path,v), api.bind(path, el, fn) are supplied by the app */
  const UI = (G.UI = { api: null });
  const ticks = (() => {
    let d = '';
    for (let i = 0; i <= 10; i++) {
      const a = ((-135 + i * 27) * Math.PI) / 180,
        s = Math.sin(a),
        c = -Math.cos(a);
      d += `M${50 + s * 42} ${50 + c * 42}L${50 + s * 48} ${50 + c * 48}`;
    }
    return d;
  })();

  UI.knob = (o) => {
    const { path, label, min = 0, max = 1, def = min, fmt = (v) => v.toFixed(2), name = label, big } = o;
    const face = h('i', { class: 'knob-face' }),
      val = h('span', { class: 'knob-label' }, label);
    const k = h(
      'div',
      {
        class: 'knob',
        role: 'slider',
        tabindex: '0',
        'aria-label': name,
        'aria-valuemin': String(min),
        'aria-valuemax': String(max),
        'data-testid': 'knob-' + slug(o.id || path),
      },
      svg('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true' }, svg('path', { d: ticks })),
      face,
    );
    const box = h('div', { class: 'knob-box' + (big ? ' big' : '') + (o.cls ? ' ' + o.cls : '') }, k, val);
    let v = def,
      drag = null,
      t = 0;
    const show = () => {
      val.textContent = fmt(v);
      val.classList.add('live');
      clearTimeout(t);
      t = setTimeout(() => {
        val.textContent = label;
        val.classList.remove('live');
      }, 900);
    };
    const paint = (x) => {
      v = x;
      face.style.transform = `rotate(${-135 + (270 * (v - min)) / (max - min)}deg)`;
      k.setAttribute('aria-valuenow', v.toFixed(3));
      k.setAttribute('aria-valuetext', fmt(v));
    };
    const put = (x) => {
      x = clamp(x, min, max);
      if (o.detent != null && Math.abs(x - o.detent) < (max - min) * 0.018) x = o.detent;
      paint(x);
      UI.api.set(path, x);
      show();
    };
    k.addEventListener('pointerdown', (e) => {
      k.setPointerCapture(e.pointerId);
      drag = { y: e.clientY, x: e.clientX, v };
      k.focus({ preventScroll: true });
      e.preventDefault();
      show();
    });
    k.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const d = drag.y - e.clientY + (e.clientX - drag.x) * 0.6;
      put(drag.v + (d * (max - min)) / (e.shiftKey ? 900 : 190));
    });
    const up = () => {
      drag = null;
    };
    k.addEventListener('pointerup', up);
    k.addEventListener('pointercancel', up);
    k.addEventListener('dblclick', () => put(def));
    k.addEventListener(
      'wheel',
      (e) => {
        if (document.activeElement !== k) return;
        e.preventDefault();
        put(v - (Math.sign(e.deltaY) * (max - min)) / 60);
      },
      { passive: false },
    );
    k.addEventListener('keydown', (e) => {
      const s = (max - min) / (e.shiftKey ? 100 : 25),
        m = { ArrowUp: s, ArrowRight: s, ArrowDown: -s, ArrowLeft: -s }[e.key];
      if (m) {
        put(v + m);
        e.preventDefault();
      } else if (e.key === 'Home') put(min);
      else if (e.key === 'End') put(max);
    });
    UI.api.bind(path, box, paint);
    return box;
  };

  const dB = (p) =>
    p <= 0.005
      ? 'Off'
      : (p >= 0.75
          ? '+' + ((p - 0.75) * 40).toFixed(1)
          : (-60 * Math.pow(1 - p / 0.75, 1.5)).toFixed(1)
        ).replace('+0.0', '0') + ' dB';
  UI.fader = (path, name, def = 0.75) => {
    const cap = h('i', { class: 'fader-cap' }),
      marks = [
        [1, '10'],
        [0.875, '5'],
        [0.75, '0'],
        [0.607, '5'],
        [0.523, '10'],
        [0.389, '20'],
        [0.278, '30'],
        [0, '∞'],
      ];
    const f = h(
      'div',
      {
        class: 'fader',
        role: 'slider',
        tabindex: '0',
        'aria-orientation': 'vertical',
        'aria-label': name,
        'aria-valuemin': '0',
        'aria-valuemax': '1',
        'data-testid': 'fader-' + slug(path),
      },
      h(
        'div',
        { class: 'fader-scale', 'aria-hidden': 'true' },
        marks.map(([p, t]) => h('span', { style: `bottom:${p * 100}%` }, t)),
      ),
      h('i', { class: 'fader-slot' }),
      cap,
    );
    let v = def,
      d = null;
    const paint = (x) => {
        v = x;
        f.style.setProperty('--p', x);
        f.setAttribute('aria-valuenow', x.toFixed(3));
        f.setAttribute('aria-valuetext', dB(x));
      },
      put = (x) => {
        x = clamp(x, 0, 1);
        paint(x);
        UI.api.set(path, x);
      };
    f.addEventListener('pointerdown', (e) => {
      f.setPointerCapture(e.pointerId);
      const r = f.getBoundingClientRect(),
        ch = cap.offsetHeight,
        run = r.height - ch;
      if (e.target !== cap) put((r.bottom - ch / 2 - e.clientY) / run);
      d = { y: e.clientY, v, run };
      f.classList.add('held');
      e.preventDefault();
    });
    f.addEventListener('pointermove', (e) => {
      if (d) put(d.v + (d.y - e.clientY) / d.run);
    });
    const up = () => {
      d = null;
      f.classList.remove('held');
    };
    f.addEventListener('pointerup', up);
    f.addEventListener('pointercancel', up);
    f.addEventListener('dblclick', () => put(def));
    f.addEventListener('keydown', (e) => {
      const m = { ArrowUp: 0.02, ArrowDown: -0.02, PageUp: 0.1, PageDown: -0.1 }[e.key];
      if (m) {
        put(v + m);
        e.preventDefault();
      }
    });
    UI.api.bind(path, f, paint);
    return f;
  };

  UI.toggle = (path, label, o = {}) => {
    const b = h(
      'button',
      {
        type: 'button',
        class: 'toggle',
        'aria-pressed': 'false',
        'aria-label': o.name || label,
        'data-testid': 'toggle-' + slug(path),
      },
      h('i', { class: 'bat', 'aria-hidden': 'true' }),
      h('span', {}, label),
    );
    let v;
    b.onclick = () => {
      const n = !v;
      if (o.before && o.before(n) === false) return;
      UI.api.set(path, n);
    };
    UI.api.bind(path, b, (x) => {
      v = o.inv ? !x : x;
      v = !!x;
      b.setAttribute('aria-pressed', String(v));
    });
    return b;
  };
  UI.lamp = (path, text, name, cls, before) => {
    const b = h(
      'button',
      {
        type: 'button',
        class: 'lampkey ' + cls,
        'aria-pressed': 'false',
        'aria-label': name,
        'data-testid': 'button-' + slug(path),
      },
      text,
    );
    let v;
    b.onclick = async () => {
      if (before && (await before(!v)) === false) return;
      UI.api.set(path, !v);
    };
    UI.api.bind(path, b, (x) => {
      v = x;
      b.setAttribute('aria-pressed', String(!!x));
    });
    return b;
  };
  UI.choice = (path, name, opts) => {
    const box = h(
      'div',
      { class: 'choice', role: 'group', 'aria-label': name },
      opts.map(([v, t, long]) =>
        h(
          'button',
          {
            type: 'button',
            'data-v': String(v),
            'aria-label': long || t,
            'data-testid': `choice-${slug(path)}-${slug(String(v))}`,
            on: { click: () => UI.api.set(path, v) },
          },
          t,
        ),
      ),
    );
    UI.api.bind(path, box, (x) => {
      for (const b of box.children) b.setAttribute('aria-pressed', String(b.dataset.v === String(x)));
    });
    return box;
  };

  /* VU meter: deflection is linear in voltage, 0 VU at 71 % of the arc, 300 ms ballistics */
  const MARK = [
    [-20, 0.071, '20'],
    [-10, 0.22, '10'],
    [-7, 0.317, '7'],
    [-5, 0.4, '5'],
    [-3, 0.5, '3'],
    [-2, 0.564, ''],
    [-1, 0.633, '1'],
    [0, 0.71, '0'],
    [1, 0.797, ''],
    [2, 0.894, ''],
    [3, 1, '3'],
  ];
  const pol = (r, p) => {
    const a = ((-46 + 92 * p) * Math.PI) / 180;
    return [60 + r * Math.sin(a), 82 - r * Math.cos(a)];
  };
  UI.vu = (label) => {
    const arc = (r, a, b) => {
      const p = pol(r, a),
        q = pol(r, b);
      return `M${p[0]} ${p[1]}A${r} ${r} 0 0 1 ${q[0]} ${q[1]}`;
    };
    const g = [
      svg('path', { d: arc(54, 0, 0.71), class: 'vu-arc' }),
      svg('path', { d: arc(54, 0.71, 1), class: 'vu-arc red' }),
    ];
    for (const [d, p, t] of MARK) {
      const a = pol(54, p),
        b = pol(d === 0 || t ? 60 : 58, p);
      g.push(
        svg('path', { d: `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`, class: 'vu-tick' + (d >= 0 ? ' red' : '') }),
      );
      if (t) {
        const q = pol(65.5, p);
        g.push(svg('text', { x: q[0], y: q[1] + 2, class: 'vu-num' + (d >= 0 ? ' red' : '') }, t));
      }
    }
    g.push(svg('text', { x: 60, y: 52, class: 'vu-name' }, 'VU'));
    const nd = svg('path', { d: 'M60 82L60 25', class: 'vu-needle' });
    const s = svg(
      'svg',
      { viewBox: '0 0 120 70', 'aria-hidden': 'true' },
      g,
      nd,
      svg('circle', { cx: 60, cy: 74, r: 10, class: 'vu-hub' }),
    );
    const e = h('div', { class: 'vu', role: 'img', 'aria-label': label + ' level meter' }, s);
    let x = 0,
      vel = 0,
      last = -1;
    e.tick = (target, dt) => {
      const w = 15.5,
        t = Math.min(1.12, 0.71 * target);
      for (let k = 0; k < 2; k++) {
        vel += ((w * w * (t - x) - 2 * 0.82 * w * vel) * dt) / 2;
        x += (vel * dt) / 2;
      }
      if (x > 1.07) {
        x = 1.07;
        vel = 0;
      }
      if (x < -0.02) {
        x = -0.02;
        vel = 0;
      }
      if (Math.abs(x - last) > 0.002) {
        nd.setAttribute('transform', `rotate(${(-46 + 92 * x).toFixed(2)} 60 82)`);
        last = x;
      }
    };
    e.tick(0, 0.01);
    return e;
  };

  /* Tape machine drawing */
  UI.reels = () => {
    const reel = (cx, cy) => {
      const R = 108;
      let d = '';
      for (let i = 0; i < 5; i++) {
        const a0 = i * 72 - 25,
          a1 = i * 72 + 25,
          P = (r, a) => {
            const t = (a * Math.PI) / 180;
            return `${(r * Math.sin(t)).toFixed(1)} ${(-r * Math.cos(t)).toFixed(1)}`;
          };
        d += `M${P(88, a0)}A88 88 0 0 1 ${P(88, a1)}Q${P(92, a1 + 3)} ${P(84, a1 + 1)}L${P(42, a1 - 7)}A42 42 0 0 0 ${P(42, a0 + 7)}L${P(84, a0 - 1)}Q${P(92, a0 - 3)} ${P(88, a0)}Z`;
      }
      const pack = svg('circle', { r: 80, class: 'pack' }),
        pack2 = svg('circle', { r: 70, class: 'pack-line' }),
        screws = [0, 1, 2, 3, 4].map((i) => {
          const t = ((i * 72 + 36) * Math.PI) / 180;
          return svg('circle', { cx: 27 * Math.sin(t), cy: -27 * Math.cos(t), r: 2.4, class: 'screw' });
        });
      const spin = svg(
        'g',
        {},
        svg('path', {
          'fill-rule': 'evenodd',
          d: `M0 -${R}A${R} ${R} 0 1 1 0 ${R}A${R} ${R} 0 1 1 0 -${R}Z` + d,
          class: 'flange',
        }),
        svg('circle', { r: 36, class: 'hub' }),
        screws,
        svg('path', { d: 'M-8 0H8M0 -8V8', class: 'slot' }),
      );
      const sheen = svg('path', {
        d: `M-20 -106A108 108 0 0 1 50 -95L22 -40A46 46 0 0 0 -8 -45Z`,
        class: 'sheen',
      });
      return {
        g: svg(
          'g',
          { transform: `translate(${cx} ${cy})` },
          svg('circle', { r: R + 2, cy: 5, class: 'reel-shadow' }),
          svg('circle', { r: 104, class: 'reel-well' }),
          pack,
          pack2,
          spin,
          sheen,
          svg('circle', { r: 7, class: 'spindle' }),
        ),
        spin,
        pack,
        pack2,
      };
    };
    const A = reel(122, 122),
      B = reel(378, 122),
      tape = svg('path', { class: 'tape' });
    const s = svg(
      'svg',
      { viewBox: '0 0 500 300', role: 'img', 'aria-label': 'Reel-to-reel tape machine', class: 'reels' },
      svg(
        'defs',
        {},
        (() => {
          const g = svg('linearGradient', { id: 'alu', x1: 0, y1: 0, x2: 1, y2: 1 });
          for (const [o, c] of [
            [0, '#e9e7e2'],
            [0.35, '#a5a39d'],
            [0.55, '#d6d3cc'],
            [1, '#86847f'],
          ])
            g.append(svg('stop', { offset: o, 'stop-color': c }));
          return g;
        })(),
      ),
      tape,
      A.g,
      B.g,
      svg(
        'g',
        { class: 'heads' },
        svg('rect', { x: 176, y: 252, width: 148, height: 42, rx: 5, class: 'headblock' }),
        [
          ['ERASE', 201],
          ['REC', 250],
          ['PLAY', 299],
        ].map(([t, x]) => svg('text', { x, y: 286 }, t)),
        [201, 250, 299].map((x) =>
          svg('rect', { x: x - 10, y: 257, width: 20, height: 14, rx: 2, class: 'head' }),
        ),
      ),
      [
        [60, 262],
        [140, 262],
        [360, 262],
        [440, 262],
      ].map(([x, y]) =>
        svg(
          'g',
          {},
          svg('circle', { cx: x, cy: y, r: 9, class: 'guide' }),
          svg('circle', { cx: x, cy: y, r: 3, class: 'screw' }),
        ),
      ),
    );
    let a = 0,
      b = 0;
    s.tick = (pos, speed, dt, len, SR) => {
      const f = clamp(pos / len, 0, 1),
        r = (q) => Math.sqrt(42 * 42 + q * (92 * 92 - 42 * 42)),
        ra = r(1 - f),
        rb = r(f),
        v = speed * 300 * dt;
      a -= v / ra;
      b -= v / rb;
      A.spin.setAttribute('transform', `rotate(${((a * 57.3) % 360).toFixed(1)})`);
      B.spin.setAttribute('transform', `rotate(${((b * 57.3) % 360).toFixed(1)})`);
      A.pack.setAttribute('r', ra);
      B.pack.setAttribute('r', rb);
      A.pack2.setAttribute('r', ra - 9);
      B.pack2.setAttribute('r', Math.max(43, rb - 9));
      tape.setAttribute(
        'd',
        `M${122 - ra} 122L51 262Q60 275 72 271L140 271L360 271L428 271Q440 275 449 262L${378 + rb} 122`,
      );
    };
    s.tick(0, 0, 0, 1, 1);
    return s;
  };
})(window);
