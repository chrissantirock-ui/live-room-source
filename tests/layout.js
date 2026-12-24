require('fs').mkdirSync('tests/output', { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({
    headless: true,
    channel: 'chromium',
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const errs = [],
    id = (x) => `[data-testid="${x}"]`,
    only = process.argv[2];
  for (const [n, v] of [
    ['d', { width: 1440, height: 900 }],
    ['l', { width: 1180, height: 820 }],
    ['t', { width: 820, height: 1180 }],
    ['m', { width: 375, height: 812 }],
    ['s', { width: 320, height: 568 }],
  ]) {
    if (only && n != only) continue;
    const c = await b.newContext({
      viewport: v,
      hasTouch: n != 'd',
      isMobile: n != 'd' && n != 'l',
      permissions: ['microphone'],
      deviceScaleFactor: n == 'm' || n == 's' ? 2 : 1,
    });
    const p = await c.newPage();
    p.on('pageerror', (e) => errs.push(n + String(e)));
    p.on('console', (m) => m.type() == 'error' && errs.push(n + m.text()));
    const D = (s) => p.screenshot({ path: `tests/output/v-${n}-${s}.png` }),
      W = (t) => p.waitForTimeout(t),
      say = () => p.textContent('#say');
    await p.goto((process.env.URL || 'http://127.0.0.1:8123/') + '?qa');
    await p.click(id('button-band'));
    await p.waitForFunction(() => __qa.S(), null, { timeout: 60000 });
    await W(500);
    // mix ride
    await p.click(id('button-mixdown'));
    await p.click(id('button-roll-mix'));
    await W(1800);
    const fb = await p.locator(id('fader-tracks-1-fader')).boundingBox(),
      fm = await p.locator(id('fader-master-fader')).boundingBox(),
      bar = await p.locator('#transport').boundingBox(),
      vu = await p.locator('.strip .vu').first().boundingBox();
    console.log(
      n,
      'fader fully visible',
      fb.y > 0 && fb.y + fb.height <= bar.y,
      'meters top',
      Math.round(vu.y),
    );
    await D('mix');
    const lev = () =>
      p.evaluate(() => [__qa.S().tracks[1].fader, __qa.S().master.fader].map((x) => +x.toFixed(2)));
    const a = await lev();
    if (n == 'd') {
      await p.mouse.move(fm.x + fm.width / 2, fm.y + fm.height * 0.4);
      await p.mouse.down();
      await p.mouse.move(fm.x + fm.width / 2, fm.y + fm.height * 0.95, { steps: 15 });
      await W(900);
      console.log('mix meter after pulling master', await p.evaluate(() => [...__qa.live().m].slice(8)));
      await p.mouse.up();
    } else {
      const s = await c.newCDPSession(p),
        pt = (q, k, i) => ({ x: q.x + q.width / 2, y: q.y + q.height * k, id: i });
      await s.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [pt(fb, 0.4, 1), pt(fm, 0.3, 2)],
      });
      for (let k = 1; k <= 10; k++)
        await s.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [pt(fb, 0.4 + 0.04 * k, 1), pt(fm, 0.3 + 0.03 * k, 2)],
        });
      await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    console.log(n, 'ride', a, '->', await lev());
    await p.click(id('transport-stop'));
    await W(900);
    console.log(await say(), '| view', await p.evaluate(() => document.body.dataset.view));
    await D('master');
    console.log(
      n,
      'choice overflow',
      await p.evaluate(
        () =>
          [...document.querySelectorAll('.choice')].filter((e) => e.scrollWidth > e.clientWidth + 1).length,
      ),
      'page',
      await p.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    );
    if (n != 'd' && n != 'l') {
      await p.click(id('tab-room'));
      await W(200);
      await D('room');
      await p.click(id('tab-console'));
      await p.evaluate(() => scrollTo(0, 9999));
      await W(200);
      await D('detail');
    }
    if (n == 'd') {
      await p.click(id('tab-console'));
      await D('console');
      // plan drag
      const pl = await p.locator('.player').nth(2).boundingBox();
      const pos = () =>
        p.evaluate(() =>
          JSON.stringify(
            __qa.S().tracks[2].x !== undefined ? [__qa.S().tracks[2].x, __qa.S().tracks[2].y] : __qa.S().room,
          ),
        );
      const p0 = await pos();
      await p.mouse.move(pl.x + pl.width / 2, pl.y + 15);
      await p.mouse.down();
      await p.mouse.move(pl.x + 80, pl.y + 60, { steps: 6 });
      await p.mouse.up();
      console.log('drag moved', p0, await pos());
      // varispeed
      await p.click(id('transport-zero'));
      await W(200);
      const kv = await p.locator('#deck .knob').first().boundingBox();
      await p.mouse.move(kv.x + 20, kv.y + 20);
      await p.mouse.down();
      await p.mouse.move(kv.x + 20, kv.y - 280, { steps: 10 });
      await p.mouse.up();
      await p.click(id('transport-play'));
      await W(600);
      const q0 = await p.evaluate(() => [__qa.live().pos, __qa.ctx().currentTime]);
      await W(2000);
      const q1 = await p.evaluate(() => [__qa.live().pos, __qa.ctx().currentTime]);
      console.log(
        'vari',
        await p.evaluate(() => __qa.S().deck.vari),
        'measured',
        ((q1[0] - q0[0]) / 48000 / (q1[1] - q0[1])).toFixed(3),
      );
      await p.click(id('button-mark'));
      await p.click(id('transport-stop'));
      await W(500);
      await p.click(id('transport-zero'));
      await W(200);
      await p.click(id('button-cue'));
      await W(400);
      console.log('cue', await p.evaluate(() => [__qa.live().pos, __qa.S().mark]));
      // room mic on 8
      await p.click(id('transport-zero'));
      await p.click(id('button-tracks-7-arm'));
      await p.click(id('transport-rec'));
      await W(2500);
      console.log('roommic rec', await p.evaluate(() => [__qa.live().rec, __qa.live().m[7]]));
      await p.click(id('transport-stop'));
      await W(900);
      console.log(await p.evaluate(() => [__qa.S().tracks[7].takes, __qa.S().tracks[7].kind]));
      // erase
      await p.click(id('tab-sheet'));
      await p.locator('.ink').nth(5).click();
      await D('erase');
      await p.click('#dlg .hot');
      await W(500);
      console.log('erased', await p.evaluate(() => !__qa.cov()[5] || !__qa.cov()[5].some((x) => x)));
      await p.click(id('tab-console'));
      // sync
      await p.click(id('button-sync'));
      await D('sync');
      await p.click(id('button-run-sync'));
      await W(4500);
      console.log('sync:', await p.textContent('#dlg'));
      await p.locator('#dlg .key').first().click();
      await p.click(id('button-help'));
      await D('help');
      await p.locator('#dlg .hot').click();
    }
    await c.close();
  }
  console.log('errors', errs);
  if (errs.length) process.exitCode = 1;
  await b.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
