// Serve this page with Vite and run it in headless Chromium: node tests/browser/run.mjs
// Twice in one browser profile: the second visit reads NARs from the Cache API.
// QUERY='?wisp=ws://localhost:5173/wisp-local/' adds HTTPS through a Wisp relay (the playground's
// dev server has one); QUERY='?only=hello' runs one case. PAGE=linux.html checks Alpine and Debian
// instead (the second visit then finds what the first installed, in IndexedDB).
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.PORT || 5391);
const server = await createServer({ root, server: { port, strictPort: true }, logLevel: 'error', configFile: false });
await server.listen();
const profile = mkdtempSync(`${tmpdir()}/lifo-nix-chrome-`);
const ctx = await chromium.launchPersistentContext(profile, { headless: true });
try {
  for (const visit of ['first visit (cold cache)', 'second visit (Cache API)']) {
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log('pageerror:', e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') console.log('console.error:', m.text().slice(0, 300));
      else if (process.env.VERBOSE && m.text().startsWith('[lifo-linux]')) console.log(m.text());
    });
    const t0 = Date.now();
    await page.goto(`http://localhost:${port}/${process.env.PAGE ?? ''}${process.env.QUERY ?? ''}`);
    await page.waitForFunction(() => (window).__nixResults, null, { timeout: Number(process.env.TIMEOUT_MS) || 300_000 });
    const results = await page.evaluate(() => (window).__nixResults);
    console.log(`== ${visit}: ${Date.now() - t0} ms from page load\n${results.map((r) => JSON.stringify(r)).join('\n')}`);
    console.log('browser:', await page.evaluate(() => navigator.userAgent));
    await page.close();
  }
} finally {
  await ctx.close();
  await server.close();
}
