// Finds Playwright for the optional dev scripts (image rendering and the smoke test).
// The site itself never needs it. Set PLAYWRIGHT_MODULE to the path of an installed
// "playwright" package if it is not resolvable from here, and CHROMIUM_PATH to use a
// system Chromium instead of the browser Playwright downloads.
import { createRequire } from 'node:module';

export function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = [process.env.PLAYWRIGHT_MODULE, 'playwright', 'playwright-core'].filter(Boolean);
  for (const c of candidates) {
    try { return require(c); } catch {}
  }
  throw new Error('Playwright not found. Install it (for example `npm i -g playwright`) or set PLAYWRIGHT_MODULE=/path/to/node_modules/playwright');
}

export async function launchChromium(extra = {}) {
  const { chromium } = loadPlaywright();
  const opts = { headless: true, ...extra };
  if (process.env.CHROMIUM_PATH) opts.executablePath = process.env.CHROMIUM_PATH;
  return chromium.launch(opts);
}
