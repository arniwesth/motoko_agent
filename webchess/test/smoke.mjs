// Playwright smoke test: boots the real page in Chromium, plays e2e4 by clicking,
// waits for the engine reply, saves a screenshot.
// Run: node webchess/test/smoke.mjs   (from webchess/)
import { chromium } from '../../node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = 8123;
const BASE = `http://localhost:${PORT}`;

// start server
const server = spawn('python3', ['-m', 'http.server', String(PORT)], { cwd: process.cwd() });
const stop = () => { try { server.kill(); } catch {} };
process.on('exit', stop);

// wait for server
for (let i = 0; i < 30; i++) {
  try {
    const r = await fetch(BASE + '/index.html');
    if (r.ok) break;
  } catch {}
  await new Promise(r => setTimeout(r, 500));
}

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/usr/local/bin/chromium',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 700, height: 800 } });
page.on('pageerror', (e) => console.log('PAGE ERROR:', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE ERROR:', m.text()); });

try {
  await page.goto(BASE + '/index.html');

  // wait for engine ready (WASM boot + engine load can take a while)
  console.log('waiting for engine ready...');
  await page.waitForFunction(
    () => /ready/.test(document.getElementById('status').textContent),
    null, { timeout: 120000 }
  );
  console.log("engine ready");
  await page.waitForTimeout(2000);

  // play e2e4: click e2, then click e4
  await page.click('[data-square="e2"]');
  await page.waitForSelector('.sq.target', { timeout: 5000 });
  await page.click('[data-square="e4"]');
  console.log("played e2e4");
  await page.waitForTimeout(500);

  // board must change (e2 and e4 highlighted as last move)
  await page.waitForSelector('.sq.lastmove', { timeout: 5000 });

  // engine replies within 30 s: engine move squares stay highlighted
  const t0 = Date.now();
  for (;;) {
    const st = await page.evaluate(() => ({
      n: document.querySelectorAll('.sq.lastmove').length,
      mv: document.getElementById('movelist').textContent,
      s: document.getElementById('status').textContent,
    }));
    if (st.n === 2 && /Engine played/.test(st.s)) break;
    if (Date.now() - t0 > 28000) throw new Error('engine reply timed out: ' + JSON.stringify(st));
    await page.waitForTimeout(200);
  }
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log('engine replied in ' + secs + ' s');


  await page.screenshot({ path: 'test/screenshot.png', fullPage: true });
  console.log('screenshot saved');

  const end = await page.evaluate(() => ({
    moves: document.getElementById('movelist').textContent,
    status: document.getElementById('status').textContent,
  }));
  console.log('moves: ' + end.moves);
  if (!/e2e4/.test(end.moves)) throw new Error('e2e4 missing from move list');
  if (!/Engine played/.test(end.status)) throw new Error('engine reply not shown in status');
  console.log('SMOKE OK');
} catch (e) {
  await page.screenshot({ path: 'test/screenshot.png', fullPage: true }).catch(() => {});
  console.error('SMOKE FAIL:', e.message);
  console.error('last poll state:', await page.evaluate(() => window.__last).catch(() => 'n/a'));
  console.error('status:', await page.textContent('#status').catch(() => 'n/a'));
  console.error('movelist:', await page.textContent('#movelist').catch(() => 'n/a'));
  process.exitCode = 1;
} finally {
  await browser.close();
  stop();
}