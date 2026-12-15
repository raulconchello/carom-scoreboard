#!/usr/bin/env node
// Regenerates the committed images in src/static/ with headless Chromium:
//   icon.svg, favicon.ico, apple-touch-icon.png, icons/icon-{192,512}.png,
//   icons/icon-maskable-{192,512}.png, and one 1200×630 sharing image per language,
//   og/<lang>.png, from src/images/og-image.html and the strings in src/i18n/<lang>.json.
// Run it after changing the artwork or any string shown in the sharing images
// (seo.appName, about.title, the stat labels and the scoreboard words in the phone).
// The output only depends on the input files and the installed fonts.
//
//   node scripts/render-images.mjs              everything (= npm run images)
//   node scripts/render-images.mjs og [es,ar]   only the sharing images (of some languages)
//   node scripts/render-images.mjs icons        only the icons
//
// Needs Playwright (see scripts/playwright.mjs for PLAYWRIGHT_MODULE / CHROMIUM_PATH) and,
// for the sharing images, the Noto fonts: Noto Sans, Noto Sans Arabic and Noto Sans CJK.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChromium } from './playwright.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATIC = path.join(ROOT, 'src', 'static');
const site = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'site.json'), 'utf8'));
const [what = 'all', only = ''] = process.argv.slice(2);
if (!['all', 'og', 'icons'].includes(what)) { console.error('usage: render-images.mjs [all|og|icons] [lang,lang…]'); process.exit(2); }
const OG_LANGS = only ? only.split(',') : site.languages;
for (const l of OG_LANGS) if (!site.languages.includes(l)) { console.error(`unknown language "${l}"`); process.exit(2); }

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

/* ---------------- Sharing images ---------------- */
// Font for each script, after Noto Sans (Latin, Greek, Vietnamese, digits).
const SCRIPT_FONT = { ko: 'Noto Sans CJK KR', ja: 'Noto Sans CJK JP', zh: 'Noto Sans CJK SC', ar: 'Noto Sans Arabic' };
const LINE_HEIGHT = { ar: 1.3, ko: 1.18, ja: 1.18, zh: 1.18, vi: 1.16 };
const fontsOf = l => ['Noto Sans', SCRIPT_FONT[l]].filter(Boolean);
const keepNumbers = s => s.replace(/(\d) /g, '$1\u00a0');   // "3 băng" never split over two lines
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function ogHtml(l) {
  const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'i18n', `${l}.json`), 'utf8'));
  const avg = x => new Intl.NumberFormat(d.meta.numLocale, { minimumFractionDigits: 3, maximumFractionDigits: 3 }).format(x);
  const [before, after = ''] = d.js.missBtn.split('{name}');
  const text = {
    lang: d.meta.hreflang, dir: d.meta.dir, lineHeight: String(LINE_HEIGHT[l] || 1.05),
    appName: keepNumbers(d.seo.appName), tagline: keepNumbers(d.about.title),
    statRun: d.js.statRun, statHigh: d.js.statHigh, statAvg: d.js.statAvg, statInn: d.js.statInn, rowInnings: d.js.rowInnings,
    targetChip: d.ui.targetChip, inningChip: d.ui.inningChip, player1: d.js.player1, player2: d.js.player2,
    playing: d.js.playing, plusSmall: d.js.plusSmall, avg1: avg(24 / 17), avg2: avg(19 / 16),
  };
  const blocks = {
    fonts: [...fontsOf(l), 'sans-serif'].map(f => (f.includes(' ') ? `"${f}"` : f)).join(','),
    miss: `${esc(before)}<b dir="auto">${esc(d.js.player2)}</b>${esc(after)}`,
  };
  const template = fs.readFileSync(path.join(ROOT, 'src', 'images', 'og-image.html'), 'utf8');
  const html = template.replace(/\{\{\{(\w+)\}\}\}|\{\{(\w+)\}\}/g, (m, block, key) => {
    if (block) return blocks[block];
    if (key === 'fonts') return blocks.fonts;
    if (!(key in text)) throw new Error(`og-image.html: unknown {{${key}}}`);
    return esc(text[key]);
  });
  const shown = [d.seo.appName, d.about.title, d.js.missBtn, d.js.player1, d.js.player2, d.js.playing, d.js.plusSmall, d.js.statRun,
    d.js.statHigh, d.js.statAvg, d.js.statInn, d.js.rowInnings, d.ui.targetChip, d.ui.inningChip, text.avg1, text.avg2].join('');
  return { html, shown };
}

// Missing glyphs would show up as empty boxes: check every character against the fonts'
// character sets (fontconfig). Warns only; skipped where fc-list is not available.
const charsets = new Map();
function charset(family) {
  if (!charsets.has(family)) {
    let ranges = null;
    try {
      const out = execFileSync('fc-list', ['--format=%{charset}\n', `${family}:style=Regular`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      ranges = out.split(/\s+/).filter(Boolean).map(r => r.split('-').map(h => parseInt(h, 16))).map(([a, b = a]) => [a, b]);
      if (!ranges.length) console.warn(`warning: font "${family}" is not installed`);
    } catch { /* no fontconfig */ }
    charsets.set(family, ranges);
  }
  return charsets.get(family);
}
function missingGlyphs(l, shown) {
  const sets = fontsOf(l).map(charset);
  if (sets.some(s => s === null)) return null;
  const chars = [...new Set(shown.replace(/[\s{}\u2066-\u2069]/g, ''))];
  return chars.filter(c => !sets.some(s => s.some(([a, b]) => c.codePointAt(0) >= a && c.codePointAt(0) <= b)));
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

  if (what !== 'og') {
    out('icon.svg', iconSvg({ size: 512 }).replace(/ width="512" height="512"/, '') + '\n');
    for (const s of [192, 512]) {
      out(`icons/icon-${s}.png`, await png(iconSvg({ size: s }), s));
      out(`icons/icon-maskable-${s}.png`, await png(iconSvg({ size: s, rounded: false, scale: 0.86 }), s));
    }
    out('apple-touch-icon.png', await png(iconSvg({ size: 180, rounded: false, scale: 0.94 }), 180));
    const favicons = [];
    for (const s of [32, 48]) favicons.push({ size: s, data: await png(iconSvg({ size: s }), s) });
    out('favicon.ico', ico(favicons));
  }

  if (what !== 'icons') {
    await page.setViewportSize({ width: 1200, height: 630 });
    for (const l of OG_LANGS) {
      const { html, shown } = ogHtml(l);
      const missing = missingGlyphs(l, shown);
      if (missing === null) console.warn(`warning: og/${l}.png: fc-list not found, glyphs not checked (look at the image)`);
      else if (missing.length) console.warn(`warning: og/${l}.png: no installed font has ${missing.map(c => `${c} (U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')})`).join(', ')}`);
      await page.setContent(html, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForSelector('body[data-ready]');
      out(`og/${l}.png`, await page.screenshot({ clip: { x: 0, y: 0, width: 1200, height: 630 } }));
    }
  }
} finally {
  await browser.close();
}
