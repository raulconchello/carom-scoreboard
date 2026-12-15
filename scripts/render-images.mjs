#!/usr/bin/env node
// Regenerates the committed images in src/static/ with headless Chromium:
//   icon.svg, favicon.ico, apple-touch-icon.png, icons/icon-{192,512}.png,
//   icons/icon-maskable-{192,512}.png and og-image.png (from src/images/og-image.html).
// Only needed when the artwork changes; the build just copies these files.
// Needs Playwright (see scripts/playwright.mjs for PLAYWRIGHT_MODULE / CHROMIUM_PATH).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchChromium } from './playwright.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATIC = path.join(ROOT, 'src', 'static');

// The app icon: three carom balls on cloth blue. `rounded` gives the transparent-corner
// "any" icon; full-bleed variants are for maskable icons and iOS. `scale` shrinks the
// balls towards the centre (maskable icons must keep content inside the middle 80%).
function iconSvg({ rounded = true, scale = 1, size = 512 } = {}) {
  const balls = [
    { id: 'r', cx: 256, cy: 180, hi: '#ffb19f', mid: '#e0412d', lo: '#99220f' },
    { id: 'w', cx: 170, cy: 328, hi: '#ffffff', mid: '#f3efe2', lo: '#cbc3ad' },
    { id: 'y', cx: 342, cy: 328, hi: '#fff3b0', mid: '#f5c12e', lo: '#c38c0c' },
  ];
  const r = 84;
  const grads = balls.map(b => `<radialGradient id="g${b.id}" cx="35%" cy="30%" r="70%"><stop offset="0" stop-color="${b.hi}"/><stop offset=".55" stop-color="${b.mid}"/><stop offset="1" stop-color="${b.lo}"/></radialGradient>`).join('');
  const shapes = balls.map(b =>
    `<ellipse cx="${b.cx + 10}" cy="${b.cy + r - 6}" rx="${r * 0.82}" ry="${r * 0.26}" fill="#063b52" opacity=".45"/>` +
    `<circle cx="${b.cx}" cy="${b.cy}" r="${r}" fill="url(#g${b.id})"/>`).join('');
  const t = `translate(256 256) scale(${scale}) translate(-256 -256)`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${size}" height="${size}">` +
    `<defs><linearGradient id="cloth" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22b4ec"/><stop offset="1" stop-color="#0d78a6"/></linearGradient>${grads}</defs>` +
    `<rect width="512" height="512"${rounded ? ' rx="112"' : ''} fill="url(#cloth)"/>` +
    `<g transform="${t}">${shapes}</g></svg>`;
}

// ICO file holding PNG images (supported by every current browser).
function ico(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, e); header.writeUInt8(size >= 256 ? 0 : size, e + 1);
    header.writeUInt8(0, e + 2); header.writeUInt8(0, e + 3);
    header.writeUInt16LE(1, e + 4); header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(data.length, e + 8); header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...pngs.map(p => p.data)]);
}

const browser = await launchChromium();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  async function png(svg, size) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${svg}</body></html>`);
    return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  }
  const out = (rel, data) => {
    fs.mkdirSync(path.dirname(path.join(STATIC, rel)), { recursive: true });
    fs.writeFileSync(path.join(STATIC, rel), data);
    console.log(`wrote src/static/${rel} (${data.length} bytes)`);
  };

  out('icon.svg', iconSvg({ size: 512 }).replace(/ width="512" height="512"/, '') + '\n');
  for (const s of [192, 512]) {
    out(`icons/icon-${s}.png`, await png(iconSvg({ size: s }), s));
    out(`icons/icon-maskable-${s}.png`, await png(iconSvg({ size: s, rounded: false, scale: 0.86 }), s));
  }
  out('apple-touch-icon.png', await png(iconSvg({ size: 180, rounded: false, scale: 0.94 }), 180));
  const favicons = [];
  for (const s of [32, 48]) favicons.push({ size: s, data: await png(iconSvg({ size: s }), s) });
  out('favicon.ico', ico(favicons));

  await page.setViewportSize({ width: 1200, height: 630 });
  await page.goto(pathToFileURL(path.join(ROOT, 'src', 'images', 'og-image.html')).href);
  await page.evaluate(() => document.fonts.ready);
  out('og-image.png', await page.screenshot({ clip: { x: 0, y: 0, width: 1200, height: 630 } }));
} finally {
  await browser.close();
}
