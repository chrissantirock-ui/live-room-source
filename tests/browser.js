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
  const errs = [];
  const mk = async (o) => {
    const c = await b.newContext({ permissions: ['microphone'], ...o });
    const p = await c.newPage();
    p.on('pageerror', (e) => errs.push(String(e)));
    p.on('console', (m) => m.type() == 'error' && errs.push(m.text()));
    await p.goto((process.env.URL || 'http://127.0.0.1:8123/') + '?qa');
    return p;
  };
  const id = (x) => `[data-testid="${x}"]`;
  const D = (p, s) => p.screenshot({ path: `tests/output/${s}.png` });
  const st = (p) =>
    p.evaluate(() => {
      const l = __qa.live(),
        s = __qa.S();
      return {
        pos: +(l.pos / 48000).toFixed(2),
        mode: l.mode,
        rec: l.rec,
        mix: l.mix,
        bounce: l.bounce,
        deck: l.deck,
        m: [...l.m].map((x) => +x.toFixed(2)),
        takes: s && s.tracks.map((t) => t.takes),
        kind: s && s.tracks.map((t) => t.kind),
        mixes: s && s.mixes.length,
        say: document.querySelector('#say').textContent,
      };
    });
  const p = await mk({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  await p.waitForTimeout(500);
  await D(p, 'd-shelf');
  await p.click(id('button-band'));
  await p.waitForFunction(() => __qa.S(), null, { timeout: 60000 });
  await p.waitForTimeout(500);
  await p.click(id('transport-play'));
  await p.waitForTimeout(5000);
  console.log('play', await st(p));
  await D(p, 'd-console');
  await p.screenshot({ path: 'tests/output/d-full.png', fullPage: true });
  await p.click(id('transport-stop'));
  await p.waitForTimeout(400);
  // overdub on 7 and punch
  await p.click(id('transport-zero'));
  await p.click(id('button-tracks-6-arm'));
  await p.waitForTimeout(700);
  console.log('armed', await st(p));
  await p.click(id('transport-rec'));
  await p.waitForTimeout(3000);
  console.log('recording', await st(p));
  await p.click(id('transport-stop'));
  await p.waitForTimeout(800);
  await p.click(id('transport-zero'));
  await p.click(id('transport-play'));
  await p.waitForTimeout(800);
  await p.keyboard.press('r');
  await p.waitForTimeout(700);
  const mid = await st(p);
  await p.keyboard.press('r');
  await p.waitForTimeout(500);
  console.log('punch in/out', mid.rec, await st(p));
  await p.click(id('transport-stop'));
  await p.waitForTimeout(700);
  await p.click(id('button-tracks-6-arm'));
  // bounce 3 tracks to 7
  await p.click(id('button-bounce'));
  for (const n of [3, 4]) await p.check(id('bounce-src-' + n));
  await p.selectOption(id('bounce-dst'), '6');
  await D(p, 'd-bounce');
  await p.evaluate(() => {});
  await p.click(id('button-roll-bounce'));
  await p.waitForTimeout(3000);
  console.log('bouncing', await st(p));
  await p.click(id('transport-stop'));
  await p.waitForTimeout(900);
  console.log('bounced', await st(p), await p.evaluate(() => __qa.S().tracks[6]));
  // mix, ride fader
  await p.click(id('button-mixdown'));
  await p.click(id('button-roll-mix'));
  await p.waitForTimeout(2500);
  const f = await p.locator(id('fader-tracks-1-fader')).boundingBox();
  await p.mouse.move(f.x + f.width / 2, f.y + f.height * 0.35);
  const f0 = await p.evaluate(() => __qa.S().tracks[1].fader);
  await p.mouse.down();
  await p.mouse.move(f.x + f.width / 2, f.y + f.height * 0.8, { steps: 20 });
  await p.mouse.up();
  console.log('mix', f0, await p.evaluate(() => __qa.S().tracks[1].fader), await st(p));
  await p.waitForTimeout(2500);
  await p.click(id('transport-stop'));
  await p.waitForTimeout(900);
  console.log('mixed', await st(p));
  await p.click(id('button-mixplay'));
  await p.waitForTimeout(2500);
  console.log('deck', await st(p));
  await D(p, 'd-master');
  await p.click(id('button-mixplay'));
  await p.waitForTimeout(500);
  await p.click(id('button-export'));
  await p.waitForSelector(id('button-save-wav'));
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click(id('button-save-wav'))]);
  await dl.saveAs('tests/output/export.wav');
  console.log('dl', dl.suggestedFilename());
  await p.click('dialog .key');
  await p.click(id('tab-sheet'));
  await p.waitForTimeout(300);
  await D(p, 'd-sheet');
  // reload + offline persistence
  await p.waitForTimeout(1200);
  await p.context().setOffline(true);
  await p.reload();
  await p.waitForTimeout(800);
  const sp = await p.locator('.spine').first();
  console.log('offline shelf', await sp.innerText());
  await sp.click();
  await p.waitForTimeout(1500);
  await p.click(id('tab-console'));
  await p.click(id('transport-play'));
  await p.waitForTimeout(2500);
  console.log('reopened', await st(p));
  for (const [n, v] of [
    ['m', { width: 375, height: 812 }],
    ['t', { width: 820, height: 1180 }],
    ['l', { width: 1180, height: 820 }],
  ]) {
    const q = await mk({
      viewport: v,
      hasTouch: true,
      isMobile: n != 'l',
      deviceScaleFactor: n == 'm' ? 2 : 1,
    });
    await q.waitForTimeout(400);
    await D(q, n + '-shelf');
    await q.click(id('button-band'));
    await q.waitForFunction(() => __qa.S(), null, { timeout: 60000 });
    await q.waitForTimeout(300);
    await q.click(id('transport-play'));
    await q.waitForTimeout(2500);
    await D(q, n + '-console');
    await q.screenshot({ path: `tests/output/${n}-full.png`, fullPage: true });
    console.log(n, 'overflow', await q.evaluate(() => [document.documentElement.scrollWidth, innerWidth]));
    if (n != 'l')
      for (const w of ['room', 'fx']) {
        await q.click(id('tab-' + w));
        await q.waitForTimeout(200);
        await D(q, n + '-' + w);
      }
    for (const w of ['sheet', 'master']) {
      await q.click(id('tab-' + w));
      await q.waitForTimeout(200);
      await D(q, n + '-' + w);
      console.log(w, await q.evaluate(() => [document.documentElement.scrollWidth, innerWidth]));
    }
  }
  console.log('errors', errs);
  if (errs.length) process.exitCode = 1;
  await b.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
