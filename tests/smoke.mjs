#!/usr/bin/env node
// Smoke test for the built site in dist/ (run `node scripts/build.mjs` first).
//
//   node tests/smoke.mjs
//
// Needs Playwright with Chromium (see scripts/playwright.mjs: PLAYWRIGHT_MODULE, CHROMIUM_PATH).
// Serves dist/ on 127.0.0.1 with a random port and stops the server at the end.
// GoatCounter is never contacted: count.js and the endpoint are replaced by local fakes.
// Set SCREENSHOTS_DIR=/some/folder to save screenshots of every language.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../scripts/serve.mjs';
import { launchChromium } from '../scripts/playwright.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.env.OUT_DIR ? path.resolve(process.env.OUT_DIR) : path.join(ROOT, 'dist');
const site = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'site.json'), 'utf8'));
const LANGS = site.languages;
const DEFAULT = site.defaultLanguage;
const D = Object.fromEntries(LANGS.map(l => [l, JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'i18n', `${l}.json`), 'utf8'))]));
const SHOTS = process.env.SCREENSHOTS_DIR || '';
const SITE_URL = site.url.replace(/\/+$/, '');
const dirOf = l => (l === DEFAULT ? '' : `${l}/`);
const urlOf = l => `${SITE_URL}/${dirOf(l)}`;
const FLOW_LANGS = (process.env.FLOW_LANGS || 'es,en,ar,ko').split(',');

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('dist/ is missing: run `node scripts/build.mjs` first.');
  process.exit(2);
}
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

/* ---------------- Tiny test harness ---------------- */
let passed = 0;
const failures = [];
let group = '';
function check(ok, name, detail = '') {
  if (ok) { passed++; return true; }
  failures.push(`${group} › ${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  return false;
}
const eq = (a, b, name) => check(a === b, name, `got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);
function section(name) { group = name; console.log(`• ${name}`); }

// Mirror of the app's t(): plural forms + {placeholders}, with the page's number format.
function tr(lang, key, vars) {
  const d = D[lang];
  let s = d.js[key];
  if (typeof s === 'object') s = s[new Intl.PluralRules(d.meta.locale).select(vars.n)] ?? s.other;
  const nf = new Intl.NumberFormat(d.meta.numLocale);
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? (typeof vars[k] === 'number' ? nf.format(vars[k]) : vars[k]) : m)) : s;
}
const strip = s => String(s ?? '').replace(/[\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
const htmlUnescape = s => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/* ---------------- 1. Static output ---------------- */
section('static files');
const read = rel => fs.readFileSync(path.join(DIST, rel), 'utf8');
const pngSize = file => { const b = fs.readFileSync(file); return b.toString('ascii', 1, 4) === 'PNG' ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null; };
for (const l of LANGS) {
  const d = D[l];
  const html = read(`${dirOf(l)}index.html`);
  const attr = (re) => { const m = html.match(re); return m ? htmlUnescape(m[1]) : null; };
  eq(attr(/<html lang="([^"]+)"/), d.meta.hreflang, `${l}: <html lang>`);
  eq(attr(/<html lang="[^"]+" dir="([^"]+)"/), d.meta.dir, `${l}: <html dir>`);
  eq(attr(/<title>([^<]+)<\/title>/), d.seo.title, `${l}: <title>`);
  eq(attr(/<meta name="description" content="([^"]+)"/), d.seo.description, `${l}: meta description`);
  eq(attr(/<link rel="canonical" href="([^"]+)"/), urlOf(l), `${l}: canonical`);
  const alts = [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map(m => [m[1], m[2]]);
  eq(alts.length, LANGS.length + 1, `${l}: hreflang count`);
  for (const x of LANGS) check(alts.some(([h, u]) => h === D[x].meta.hreflang && u === urlOf(x)), `${l}: hreflang ${x}`);
  check(alts.some(([h, u]) => h === 'x-default' && u === urlOf(DEFAULT)), `${l}: hreflang x-default`);
  eq(attr(/<meta property="og:locale" content="([^"]+)"/), d.meta.ogLocale, `${l}: og:locale`);
  const og = `${SITE_URL}/og/${l}.png`;
  eq(attr(/<meta property="og:image" content="([^"]+)"/), og, `${l}: og:image is the page's own image`);
  eq(attr(/<meta name="twitter:image" content="([^"]+)"/), og, `${l}: twitter:image`);
  eq(JSON.stringify(pngSize(path.join(DIST, 'og', `${l}.png`))), '[1200,630]', `${l}: og/${l}.png is 1200×630`);
  check(fs.statSync(path.join(DIST, 'og', `${l}.png`)).size < 600 * 1024, `${l}: og/${l}.png is under 600 KB (WhatsApp)`);
  eq(attr(/<meta name="robots" content="([^"]+)"/), 'max-image-preview:large', `${l}: robots meta allows large image previews`);
  check(!/user-scalable=no|maximum-scale/.test(attr(/<meta name="viewport" content="([^"]+)"/) || ''), `${l}: viewport allows zooming`);
  eq(attr(/<meta name="twitter:card" content="([^"]+)"/), 'summary_large_image', `${l}: twitter:card`);
  const ld = attr(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  let graph = [];
  try { const j = JSON.parse(ld); graph = j['@context'] === 'https://schema.org' ? j['@graph'] : []; } catch {}
  const node = type => graph.find(x => x['@type'] === type);
  const app = node('WebApplication'), faq = node('FAQPage'), website = node('WebSite');
  check(app && app.name === d.seo.appName && app.url === urlOf(l) && app.inLanguage === d.meta.hreflang && app.offers.price === '0' &&
    app.applicationCategory === 'SportsApplication' && app.isAccessibleForFree === true && app.image === og, `${l}: JSON-LD WebApplication`);
  check(!app || !('aggregateRating' in app || 'review' in app), `${l}: JSON-LD has no ratings or reviews`);
  check(faq && faq['@id'] === urlOf(l) && faq.inLanguage === d.meta.hreflang && faq.mainEntity.length === d.about.faq.length &&
    faq.mainEntity.every((q, i) => q['@type'] === 'Question' && strip(q.name) === strip(d.about.faq[i].q) && strip(q.acceptedAnswer.text) === strip(d.about.faq[i].a)),
    `${l}: JSON-LD FAQPage matches the visible FAQ`);
  check(website && website.url === urlOf(DEFAULT), `${l}: JSON-LD WebSite`);
  check(html.includes(`>${d.seo.h1.replace(/&/g, '&amp;')}</h1>`), `${l}: h1`);
  check(d.about.faq.every(f => htmlUnescape(html).includes(f.q)), `${l}: FAQ in the HTML`);
  check(!/\{\{|\}\}/.test(html.replace(/<script[\s\S]*?<\/script>/g, '')), `${l}: no template leftovers`);
  check(!/<div class="overlay" id="setupOv" hidden>/.test(html), `${l}: setup sheet visible without JavaScript`);

  const man = JSON.parse(read(`${dirOf(l)}manifest.webmanifest`));
  eq(man.name, d.seo.appName, `${l}: manifest name`);
  eq(man.short_name, d.seo.shortName, `${l}: manifest short_name`);
  eq(man.lang, d.meta.hreflang, `${l}: manifest lang`);
  eq(man.start_url, './', `${l}: manifest start_url`);
  eq(new URL(man.scope, urlOf(l)).href, `${SITE_URL}/`, `${l}: manifest scope is the site root`);
  for (const ic of man.icons) {
    const file = path.join(DIST, dirOf(l), ic.src);
    const dims = fs.existsSync(file) ? pngSize(file) : null;
    check(dims && `${dims[0]}x${dims[1]}` === ic.sizes, `${l}: manifest icon ${ic.src} ${ic.sizes}`);
  }
  check(man.icons.some(i => i.purpose === 'maskable') && man.icons.some(i => i.sizes === '512x512'), `${l}: maskable + 512 icons`);
}
{
  const sm = read('sitemap.xml');
  const urls = [...sm.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(m => m[1]);
  eq(urls.length, LANGS.length, 'sitemap: one <url> per language');
  for (const l of LANGS) {
    const u = urls.find(x => x.includes(`<loc>${urlOf(l)}</loc>`));
    check(u && (u.match(/<xhtml:link rel="alternate"/g) || []).length === LANGS.length + 1 && /<lastmod>\d{4}-\d\d-\d\d<\/lastmod>/.test(u), `sitemap: ${l} with alternates`);
  }
  const robots = read('robots.txt');
  check(/User-agent: \*\nAllow: \//.test(robots) && robots.includes(`Sitemap: ${SITE_URL}/sitemap.xml`), 'robots.txt');
  eq(read('CNAME').trim(), new URL(SITE_URL).host, 'CNAME');
  const sw = read('sw.js');
  check(/const CACHE = 'carom-v\d+'/.test(sw), 'sw.js: cache name');
  check(LANGS.every(l => sw.includes(`"${dirOf(l) || './'}"`) && sw.includes(`"${dirOf(l)}manifest.webmanifest"`)), 'sw.js: precaches every language page and manifest');
  const nf = read('404.html');
  check(nf.includes('noindex') && LANGS.every(l => htmlUnescape(nf).includes(D[l].notFound.title)), '404.html');
  eq(JSON.stringify(pngSize(path.join(DIST, 'apple-touch-icon.png'))), '[180,180]', 'apple-touch-icon.png is 180×180');
  check(fs.existsSync(path.join(DIST, 'favicon.ico')) && fs.existsSync(path.join(DIST, 'icon.svg')), 'favicon.ico + icon.svg');
  check(!/"og\//.test(sw), 'sw.js: sharing images are not precached');
  for (const k of ['title', 'description']) {
    const seen = LANGS.map(l => D[l].seo[k]);
    check(new Set(seen).size === LANGS.length, `every language has its own seo.${k}`);
  }
  // No personal data in the published files.
  const all = fs.readdirSync(DIST, { recursive: true }).filter(f => /\.(html|js|json|webmanifest|xml|txt|svg)$/.test(f) || f === 'CNAME');
  const leaks = all.filter(f => /[\w.+-]+@[\w-]+\.[\w.]+|\b(?:\d{1,3}\.){3}\d{1,3}\b|\/home\/|tailscale|\.ts\.net/i.test(read(f)));
  check(!leaks.length, 'no e-mails, IP addresses or local paths in dist/', leaks.join(', '));
}

/* ---------------- Browser helpers ---------------- */
const server = createServer(DIST);
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const browser = await launchChromium();

// Fake count.js: same API as GoatCounter's, sends to the data-goatcounter endpoint with keepalive fetch.
const FAKE_COUNT_JS = `(function () {
  var s = document.querySelector('script[data-goatcounter]');
  var endpoint = s && s.getAttribute('data-goatcounter');
  window.goatcounter = window.goatcounter || {};
  window.goatcounter.count = function (v) {
    v = v || {};
    var q = '?p=' + encodeURIComponent(v.path || location.pathname) + '&t=' + encodeURIComponent(v.title || document.title) + (v.event ? '&e=true' : '') + '&s=' + screen.width;
    fetch(endpoint + q, { mode: 'no-cors', keepalive: true }).catch(function () {});
  };
  window.goatcounter.count();
})();`;

async function newContext({ languages, analytics = 'fake', ...opts } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'en-US', ...opts });
  ctx.hits = [];
  if (analytics === 'fake') await ctx.route('https://gc.zgo.at/**', r => r.fulfill({ contentType: 'text/javascript', body: FAKE_COUNT_JS }));
  else await ctx.route('https://gc.zgo.at/**', r => r.abort('blockedbyclient'));
  await ctx.route(/goatcounter\.com\//, r => { ctx.hits.push(decodeURIComponent(r.request().url())); r.fulfill({ status: 204, body: '' }); });
  if (languages) await ctx.addInitScript(l => Object.defineProperty(Navigator.prototype, 'languages', { get: () => l }), languages);
  return ctx;
}
async function openPage(ctx, l, { url } = {}) {
  const page = await ctx.newPage();
  page.errors = [];
  page.on('console', m => { if (m.type() === 'error') page.errors.push(m.text()); });
  page.on('pageerror', e => page.errors.push(String(e)));
  // Dialogs are accepted (or dismissed once after page.dismissNext = true); a prompt answers page.promptValue
  // (or keeps its default). page.dialogs keeps their messages.
  page.dialogs = [];
  page.on('dialog', d => {
    page.dialogs.push(d.message());
    if (page.dismissNext) { page.dismissNext = false; return d.dismiss(); }
    return d.accept(d.type() === 'prompt' ? (page.promptValue ?? d.defaultValue()) : undefined);
  });
  await page.goto(url || `${BASE}/${dirOf(l)}`);
  await page.waitForLoadState('load');
  return page;
}
const text = (page, sel) => page.locator(sel).first().textContent().then(strip);
const visible = (page, sel) => page.locator(sel).first().isVisible();
async function shot(page, name, { quiet, ...opts } = {}) {
  if (!SHOTS) return;
  if (quiet) await page.$eval('#toast', e => { e.style.transition = 'none'; e.classList.remove('show'); });   // no passing toast
  await page.waitForTimeout(250);                            // let the colour transitions finish
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), ...opts });
}
// Everything visible must fit in the 360 px viewport, and no label may be cut off.
async function layoutProblems(page) {
  return page.evaluate(() => {
    const vw = innerWidth, vh = innerHeight, bad = [];
    const name = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '');
    if (document.documentElement.scrollWidth > vw + 1) bad.push(`page is ${document.documentElement.scrollWidth}px wide`);
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === 'hidden' || el.closest('[hidden]') || el.closest('.series') || el.closest('select')) continue;
      if (el.closest('.toast') && !el.closest('.toast').classList.contains('show')) continue;
      if (r.right > vw + 1 || r.left < -1) bad.push(`${name(el)} sticks out [${Math.round(r.left)}…${Math.round(r.right)}]`);
      if (el.matches('button, .chip, dt, dd, .turn, .lbl, h1, h2, h3, .toast, .banner, .left, .of, label, select') && !el.matches('.name') &&
          el.scrollWidth > el.clientWidth + 1) bad.push(`${name(el)} text is cut (${el.scrollWidth} > ${el.clientWidth}): ${el.textContent.trim().slice(0, 40)}`);
    }
    const miss = document.querySelector('#missBtn');
    if (miss && !miss.closest('[hidden]') && document.querySelector('#setupOv').hidden && miss.getBoundingClientRect().bottom > vh + 1) bad.push('miss button is below the screen');
    return bad;
  });
}
// An open sheet either fills the whole screen (phones: nothing of the board behind it) or stays below the top bar
// (tablets, computers): never 0 < top of the sheet < bottom of the bar. And it is always fully on screen.
async function sheetProblems(page) {
  return page.evaluate(() => {
    const bad = [], bar = document.querySelector('.bar').getBoundingClientRect();
    for (const ov of document.querySelectorAll('.overlay')) {
      if (ov.hidden) continue;
      const r = ov.querySelector('.sheet').getBoundingClientRect(), id = '#' + ov.id;
      const covers = r.top <= 0.5 && r.left <= 0.5 && r.right >= innerWidth - 0.5 && r.bottom >= innerHeight - 0.5;
      if (!covers && r.top < bar.bottom - 0.5) bad.push(`${id} sheet starts at ${Math.round(r.top)} px, inside the top bar (bottom ${Math.round(bar.bottom)} px)`);
      if (r.top < -0.5 || r.bottom > innerHeight + 0.5 || r.left < -0.5 || r.right > innerWidth + 0.5) bad.push(`${id} sheet not fully on screen`);
      if (covers && getComputedStyle(ov.querySelector('.sheet')).backgroundColor.endsWith(', 0)')) bad.push(`${id} full-screen sheet is see-through`);
    }
    return bad;
  });
}
// Every item of the top bar must sit inside the bar's content box (padding included in the check).
async function barProblems(page) {
  return page.evaluate(() => {
    const bar = document.querySelector('.bar'), cs = getComputedStyle(bar), r = bar.getBoundingClientRect();
    const left = r.left + parseFloat(cs.paddingLeft) - 0.5, right = r.right - parseFloat(cs.paddingRight) + 0.5;
    return [...bar.children].filter(el => {
      const e = el.getBoundingClientRect();
      return e.width && (e.left < left || e.right > right);
    }).map(el => `${el.id || el.className} [${Math.round(el.getBoundingClientRect().left)}…${Math.round(el.getBoundingClientRect().right)}] outside [${Math.round(left)}…${Math.round(right)}]`);
  });
}
async function startGame(page, { names, target, limit, equal, starter } = {}) {
  if (names) { await page.fill('#n0', names[0]); await page.fill('#n1', names[1]); }
  if (target) await page.click(`#targetChips button[data-v="${target}"]`);
  if (limit !== undefined) await page.click(`#limitChips button[data-v="${limit}"]`);
  if (equal !== undefined) await page.click(`#equalChips button[data-v="${equal ? 1 : 0}"]`);
  if (starter !== undefined) await page.click(`#starterChips button[data-v="${starter}"]`);
  await page.click('#startBtn');
}
const plus = (page, n = 1) => (async () => { for (let i = 0; i < n; i++) await page.click('#plusBtn'); })();
const scores = page => page.$$eval('.panel .num', els => els.map(e => +e.textContent));
const activeIndex = page => page.$$eval('.panel', els => els.findIndex(e => e.classList.contains('active')));
const state = page => page.evaluate(() => JSON.parse(localStorage.getItem('carambola.v1')));
// Puts a saved game in localStorage and reloads, as if it had been played on this device.
async function seedState(page, s) {
  await page.evaluate(s => localStorage.setItem('carambola.v1', JSON.stringify(s)), s);
  await page.reload();
  await page.waitForLoadState('load');
}
const panelRects = page => page.$$eval('.panel', ps => ps.map(p => { const r = p.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(','); }).join(' | '));
// The scoreboard controls can always be tapped: the centre of +1, Miss and Undo (points only: each player's +1,
// −1 and Undo) and points just inside each of their edges hit the button itself. Also: no horizontal overflow,
// the last-inning banner fully visible and on top, and the score never running into the stats.
const CLASSIC_CONTROLS = ['#plusBtn', '#missBtn', '#undoBtn'];
const POINTS_CONTROLS = ['.panel:nth-child(1) .pplus', '.panel:nth-child(2) .pplus', '.panel:nth-child(1) .minus', '.panel:nth-child(2) .minus', '#undoBtn'];
async function hitProblems(page, sels = CLASSIC_CONTROLS) {
  return page.evaluate(sels => {
    const bad = [];
    for (const a of document.getAnimations()) a.finish();      // the score's pulse

    const who = el => el ? (el.id ? '#' + el.id : el.className ? '.' + String(el.className).split(' ')[0] : el.tagName) : 'nothing';
    for (const sel of sels) {
      const el = document.querySelector(sel), r = el.getBoundingClientRect();
      if (!r.width || !r.height) { bad.push(`${sel} is not shown`); continue; }
      if (r.top < -0.5 || r.left < -0.5 || r.bottom > innerHeight + 0.5 || r.right > innerWidth + 0.5) bad.push(`${sel} is not fully on screen`);
      const pts = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 4, r.top + r.height / 2], [r.right - 4, r.top + r.height / 2],
                   [r.left + r.width / 2, r.top + 4], [r.left + r.width / 2, r.bottom - 4]];
      for (const [x, y] of pts) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || hit.closest('button') !== el) bad.push(`${sel} at ${Math.round(x)},${Math.round(y)} hits ${who(hit && (hit.closest('button') || hit))}`);
      }
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) bad.push(`page is ${document.documentElement.scrollWidth}px wide`);
    const ban = document.querySelector('#banner');
    if (!ban.hidden) {
      const r = ban.getBoundingClientRect();
      if (r.top < -0.5 || r.left < -0.5 || r.bottom > innerHeight + 0.5 || r.right > innerWidth + 0.5) bad.push('banner not fully on screen');
      for (const [x, y] of [[r.left + 8, r.top + 4], [r.right - 8, r.top + 4], [r.left + 8, r.bottom - 4], [r.right - 8, r.bottom - 4], [r.left + r.width / 2, r.top + r.height / 2]]) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || !ban.contains(hit)) bad.push(`banner covered at ${Math.round(x)},${Math.round(y)} by ${who(hit)}`);
      }
      if (ban.scrollHeight > ban.clientHeight + 1 || ban.scrollWidth > ban.clientWidth + 1) bad.push('banner text cut');
    }
    for (const p of document.querySelectorAll('.panel')) {
      const pr = p.getBoundingClientRect(), name = p.querySelector('.name').textContent;
      const score = [p.querySelector('.num'), p.querySelector('.of')].map(e => e.getBoundingClientRect());
      for (const d of p.querySelectorAll('.stats > div')) {
        const s = d.getBoundingClientRect();
        if (s.width && score.some(b => b.left < s.right && b.right > s.left && b.top < s.bottom && b.bottom > s.top)) bad.push(`score runs into the stats (${name})`);
      }
      for (const el of p.querySelectorAll('.p-head, .big, .num, .stats, .progress, .pplus')) {
        const r = el.getBoundingClientRect();
        if (r.width && (r.top < pr.top - 1 || r.bottom > pr.bottom + 1 || r.left < pr.left - 1 || r.right > pr.right + 1)) bad.push(`${el.className} sticks out of the panel (${name})`);
      }
      // Points only: the +1 at the bottom of the panel never covers the score.
      const pp = p.querySelector('.pplus').getBoundingClientRect();
      if (pp.width && score.some(b => b.bottom > pp.top + 1)) bad.push(`score runs into the +1 button (${name})`);
    }
    return bad;
  }, sels);
}
// Sizes of the controls: miss about as tall as +1 (at least 88 px), undo clearly smaller.
// Points only: each player's +1 at least 88 px tall and as wide as the panel.
async function sizeProblems(page) {
  return page.evaluate(() => {
    const bad = [], r = s => document.querySelector(s).getBoundingClientRect();
    if (document.body.classList.contains('pts')) {
      for (const p of document.querySelectorAll('.panel')) {
        const b = p.querySelector('.pplus').getBoundingClientRect(), pr = p.getBoundingClientRect();
        if (b.height < 88 - 0.5) bad.push(`player +1 is ${Math.round(b.height)} px tall`);
        if (b.width < pr.width - 40) bad.push(`player +1 is ${Math.round(b.width)} px wide in a ${Math.round(pr.width)} px panel`);
      }
      return bad;
    }
    const plus = r('#plusBtn'), miss = r('#missBtn'), undo = r('#undoBtn');
    if (miss.height < 88 - 0.5) bad.push(`miss is ${Math.round(miss.height)} px tall`);
    if (miss.height < plus.height * 0.75) bad.push(`miss (${Math.round(miss.height)} px) much lower than +1 (${Math.round(plus.height)} px)`);
    if (undo.width * undo.height > miss.width * miss.height / 3) bad.push('undo is not clearly smaller than miss');
    if (undo.height >= miss.height) bad.push('undo as tall as miss');
    return bad;
  });
}

/* ---------------- 2. Every language page ---------------- */
const LONG = ['Maximiliano Gutiérrez Lo', 'Wolfgang Schmidtke-Moser'];   // 24 characters, the input maximum
for (const l of LANGS) {
  section(`page ${l}`);
  const d = D[l];
  const ctx = await newContext();
  const page = await openPage(ctx, l);
  eq(await page.evaluate(() => document.documentElement.lang), d.meta.hreflang, 'html lang');
  eq(await page.evaluate(() => document.documentElement.dir), d.meta.dir, 'html dir');
  check(await visible(page, '#setupOv'), 'setup sheet open on first visit');
  check(await visible(page, 'h1.brand'), 'h1 visible');
  check(await page.locator('.about').count() === 1 && await page.locator('.about h2').first().isVisible(), 'about/FAQ section rendered');
  check(await visible(page, '.privacy'), 'privacy note visible');
  check(await visible(page, '.report a'), 'bug report link visible');
  eq(await text(page, '.report a'), strip(d.ui.reportBug), 'bug report link text');
  eq(await page.$eval('.report a', a => a.getAttribute('href')), site.bugReportUrl, 'bug report link target');
  eq(await page.$eval('#langSel', s => s.selectedOptions[0].dataset.lang), l, 'language switcher shows this language');
  eq(await text(page, '#setupTitle'), strip(d.js.newGame), 'setup title');
  check(!(await visible(page, '#setupX')) && !(await visible(page, '#closeSetup')), 'first visit: no way to close the setup sheet');
  eq(await page.$eval('#n0', e => e.placeholder + '|' + e.maxLength), `${d.js.player1}|24`, 'name field: default name as placeholder, 24 characters');
  const bar1 = await barProblems(page);
  check(!bar1.length, 'top bar fits inside its padding at 360 px (new game)', bar1.join('; '));
  const problems1 = await layoutProblems(page);
  check(!problems1.length, 'setup sheet fits 360 px', problems1.join('; '));
  const sh1 = await sheetProblems(page);
  check(!sh1.length, 'setup sheet: full screen, never across the top bar', sh1.join('; '));
  await shot(page, `${l}-1-setup`);
  await page.locator('.about').scrollIntoViewIfNeeded();
  await shot(page, `${l}-2-about`);

  await startGame(page, { names: LONG, limit: 30 });
  check(!(await visible(page, '#setupOv')), 'game starts');
  await plus(page, 3);
  await page.click('#missBtn');
  await plus(page, 12);
  const bar2 = await barProblems(page);
  check(!bar2.length, 'top bar fits inside its padding at 360 px', bar2.join('; '));
  const problems2 = await layoutProblems(page);
  check(!problems2.length, 'scoreboard fits 360 px with long names', problems2.join('; '));
  await shot(page, `${l}-3-board`);
  // Play to the end and check the game-over sheet.
  await plus(page, 8);                      // player 2 reaches 20: game over (opponent of the breaker)
  check(await visible(page, '#overOv'), 'game over sheet');
  const problems3 = await layoutProblems(page);
  check(!problems3.length, 'game-over sheet fits 360 px', problems3.join('; '));
  const sh3 = await sheetProblems(page);
  check(!sh3.length, 'game-over sheet: full screen, never across the top bar', sh3.join('; '));
  await shot(page, `${l}-4-over`);
  await page.click('#rematchBtn');
  await page.click('#menuBtn');
  check(await visible(page, '#histBox'), 'history shown in settings');
  const problems4 = await layoutProblems(page);
  check(!problems4.length, 'settings sheet with history fits 360 px', problems4.join('; '));
  const body = await page.evaluate(() => document.body.innerText);
  check(!/\[[a-zA-Z]+\]/.test(body), 'no missing-translation markers on screen');
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 3. Full game flow (es, en, ar, ko) ---------------- */
for (const l of FLOW_LANGS) {
  section(`game flow ${l}`);
  const d = D[l];
  const t = (k, v) => strip(tr(l, k, v));      // same whitespace normalisation as text()
  const ctx = await newContext();
  const page = await openPage(ctx, l);
  const A = l === 'ar' ? 'سامي' : l === 'ko' ? '민수' : 'Ana', B = l === 'ar' ? 'Lina' : l === 'ko' ? '지훈' : 'Bea';

  // Names are optional, but two typed names must differ.
  await page.fill('#n0', A);
  await page.fill('#n1', A.toUpperCase());
  await page.click('#startBtn');
  eq(await text(page, '#nameErr'), t('errSame'), 'names must differ');
  check(await page.$eval('#n1', e => e.classList.contains('bad')), 'second name flagged');
  check(await visible(page, '#setupOv') && !(await state(page))?.gameId, 'no game started yet');
  eq(await text(page, '#starterChips button[data-v="0"]'), A, 'who-breaks chip shows the name');

  // Start: target 10, equal innings on, no limit, first player breaks.
  await page.fill('#n1', B);
  await startGame(page, { target: 10, limit: 0, equal: true, starter: 0 });
  check(!(await visible(page, '#setupOv')), 'game started');
  eq(await text(page, '#toast'), t('breaksToast', { name: A }), 'toast: who breaks');
  eq(await activeIndex(page), 0, 'breaker at the table');
  eq(await text(page, '#metaVal'), '10', 'target chip');
  eq(await text(page, '.panel:nth-child(1) .left'), t('left', { n: 10 }), 'points to go');

  await plus(page, 3);
  eq((await scores(page)).join(), '3,0', 'three caroms');
  eq(await text(page, '.panel:nth-child(1) .run'), '3', 'current run');
  eq(await text(page, '#missBtn'), strip(t('missBtn').replace('{name}', B)), 'miss button names the opponent');
  await page.click('#missBtn');
  eq(await activeIndex(page), 1, 'miss: opponent at the table');
  await plus(page, 2);
  await page.click('#missBtn');
  eq(await text(page, '#innVal'), '2', 'inning 2');
  eq(await text(page, '.panel:nth-child(1) .avg'), (1.5).toLocaleString(d.meta.numLocale, { minimumFractionDigits: 3, maximumFractionDigits: 3 }), 'average formatted for the locale');

  // Undo the miss, then do it again.
  await page.click('#undoBtn');
  eq(await activeIndex(page), 1, 'undo miss: back to the opponent');
  eq(await text(page, '#toast'), t('undoMiss', { name: B }), 'toast: undo miss');
  eq(await text(page, '.panel:nth-child(2) .run'), '2', 'run restored after undo');
  await page.click('#missBtn');

  // −1 correction on the first player.
  await page.click('.panel:nth-child(1) .minus');
  eq((await scores(page)).join(), '2,2', '−1 correction');
  eq(await text(page, '#toast'), t('minusToast', { name: A }), 'toast: −1');

  // Reload keeps everything.
  await page.reload();
  await page.waitForLoadState('load');
  check(!(await visible(page, '#setupOv')), 'reload: straight back to the scoreboard');
  eq((await scores(page)).join(), '2,2', 'reload keeps the score');
  eq(await activeIndex(page), 0, 'reload keeps who is at the table');
  eq(await text(page, '#innVal'), '2', 'reload keeps the inning');
  eq(await page.$eval('.panel:nth-child(1) .series', e => [...e.children].map(c => c.textContent).join()), '2,0', 'runs per inning');

  // The breaker reaches the target: the opponent gets a last inning (equal innings).
  await plus(page, 8);
  eq((await scores(page)).join(), '10,2', 'breaker reaches the target');
  check(!(await visible(page, '#overOv')), 'not over yet: equal innings');
  eq(await activeIndex(page), 1, 'opponent plays the last inning');
  eq(await text(page, '#banner'), strip(t('bannerFinal', { name: B, n: 8 })), 'last-inning banner');
  const lastMiss = strip(`${d.js.missBtn.split(' · ')[0]} · ${d.js.gameOverBtn.split(' · ')[0]}`);
  eq(await text(page, '#missBtn'), lastMiss, 'miss button: a miss now ends the game');
  if (d.meta.dir === 'rtl') {
    const pos = await page.$eval('.panel:nth-child(1)', p => ({ ball: p.querySelector('.ball').getBoundingClientRect().left, name: p.querySelector('.name').getBoundingClientRect().left, minus: p.querySelector('.minus').getBoundingClientRect().left }));
    check(pos.ball > pos.name && pos.name > pos.minus, 'RTL: ball, name and −1 are mirrored', JSON.stringify(pos));
    const big = await page.$eval('.panel:nth-child(1) .big', b => ({ num: b.querySelector('.num').getBoundingClientRect().left, of: b.querySelector('.of').getBoundingClientRect().left }));
    check(big.num < big.of, 'RTL: score reads "10/10" left to right', JSON.stringify(big));
    const plusFirst = await page.$eval('#plusBtn .pl', s => {
      const r = document.createRange(), x = i => { r.setStart(s.firstChild, i); r.setEnd(s.firstChild, i + 1); return r.getBoundingClientRect().left; };
      return x(0) < x(1);
    });
    check(plusFirst, 'RTL: "+1" is not shown as "1+"');
    const sc = await page.$eval('.panel:nth-child(1) .series', e => ({ left: e.scrollLeft, max: e.scrollWidth - e.clientWidth }));
    check(sc.max <= 0 || Math.abs(sc.left) >= sc.max - 1, 'RTL: runs scrolled to the latest inning', JSON.stringify(sc));
  }
  await shot(page, `${l}-flow-final-inning`);
  await plus(page, 3);
  await page.click('#missBtn');
  check(await visible(page, '#overOv'), 'game over after the last inning');
  eq(await text(page, '#overTitle'), strip(t('wins', { name: A })), 'winner title');
  eq(await text(page, '#overScore'), '10 – 5', 'final score');
  check((await text(page, '#overSub')).startsWith(strip(t('innings', { n: 2 }))), 'innings in the summary', await text(page, '#overSub'));
  const st = await state(page);
  check(st.history.length === 1 && st.history[0].winner === 0, 'game saved in history');
  await shot(page, `${l}-flow-over`);

  // Rematch: the other player breaks; history shows the head-to-head.
  await page.click('#rematchBtn');
  check(!(await visible(page, '#overOv')), 'rematch closes the summary');
  eq((await scores(page)).join(), '0,0', 'rematch resets the score');
  eq(await activeIndex(page), 1, 'rematch: the other player breaks');
  eq(await text(page, '#toast'), strip(t('rematchToast', { name: B })), 'toast: rematch');
  await page.click('#menuBtn');
  eq(await text(page, '#setupTitle'), t('newGame'), 'settings before the first point: new game');
  eq(await text(page, '#histTally'), strip(`${A} ${new Intl.NumberFormat(d.meta.numLocale).format(1)} – ${new Intl.NumberFormat(d.meta.numLocale).format(0)} ${B}`), 'head-to-head tally');

  // Analytics: fixed event names and numbers only, never the players' names.
  await page.waitForTimeout(200);
  const ev = ctx.hits.filter(h => h.includes('&e=true'));
  check(ev.some(h => h.includes('p=game-start/target-10/limit-none/equal-on')), 'event: game started', ev.join(' '));
  check(ev.some(h => /p=game-end\/innings-1-10\/minutes-0-9\/win/.test(h)), 'event: game finished', ev.join(' '));
  check(ev.some(h => h.includes('p=rematch')), 'event: rematch');
  check(ctx.hits.some(h => !h.includes('&e=true') && h.includes(`p=/${dirOf(l)}`)), 'page view counted');
  check(!ctx.hits.some(h => h.includes(A) || h.includes(B) || h.includes(A.toUpperCase())), 'no player names sent');

  // Switching language keeps the game and the open settings sheet.
  const to = l === 'en' ? 'de' : 'en';
  await page.fill('#n0', `${A}x`);
  await page.selectOption('#langSel', { value: await page.$eval(`#langSel option[data-lang="${to}"]`, o => o.value) });
  await page.waitForURL(`${BASE}/${dirOf(to)}`);
  await page.waitForLoadState('load');
  eq(await page.evaluate(() => document.documentElement.lang), D[to].meta.hreflang, `switched to ${to}`);
  eq(await page.evaluate(() => localStorage.getItem('carom.lang')), to, 'language choice remembered');
  check(await visible(page, '#setupOv'), 'settings sheet still open after switching');
  eq(await page.inputValue('#n0'), `${A}x`, 'typed name carried over');
  eq((await state(page)).history.length, 1, 'history kept after switching');
  await page.click('#closeSetup');
  eq(await activeIndex(page), 1, 'game kept after switching');
  check(ctx.hits.some(h => h.includes(`p=language-switch/${l}-to-${to}`)), 'event: language switched');
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 4. Innings limit and equal innings off ---------------- */
{
  section('rules: innings limit, equal innings off');
  const ctx = await newContext();
  await ctx.clock.install();
  const page = await openPage(ctx, 'en');
  await startGame(page, { names: ['Ann', 'Bob'], target: 10, limit: 25, equal: false });
  // 24 full rounds of misses, then the last one (a second miss within 600 ms is ignored as a double tap).
  for (let i = 0; i < 48; i++) { await page.click('#missBtn'); await page.clock.fastForward(700); }
  eq(await text(page, '#innVal'), '25/25', 'inning chip shows the limit');
  eq(await text(page, '#banner'), tr('en', 'bannerLimit', { limit: 25 }), 'last-inning banner');
  eq(await text(page, '#missBtn'), strip(tr('en', 'missBtn').replace('{name}', 'Bob')), 'miss button: the opponent still plays');
  await plus(page, 2);
  await page.click('#missBtn');
  await page.clock.fastForward(700);
  check(!(await visible(page, '#overOv')), 'opponent still plays the last inning');
  eq(await text(page, '#missBtn'), `${D.en.js.missBtn.split(' · ')[0]} · ${D.en.js.gameOverBtn.split(' · ')[0]}`, 'miss button: the last miss ends the game');
  await page.click('#missBtn');
  check(await visible(page, '#overOv'), 'game over at the innings limit');
  eq(await text(page, '#overTitle'), tr('en', 'wins', { name: 'Ann' }), 'leader wins at the limit');
  await page.click('#overNewBtn');
  await startGame(page, { target: 10, limit: 0, equal: false, starter: 0 });
  await plus(page, 10);
  check(await visible(page, '#overOv'), 'equal innings off: the breaker wins at once');
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 4a. Layout at phone, landscape, tablet and desktop sizes ---------------- */
// The dock (+1, undo, miss) is never covered, the last-inning banner is always fully visible, nothing
// overflows sideways and the panels keep their size from one inning to the next.
const VIEWPORTS = [[360, 780], [412, 780], [412, 915], [390, 664], [375, 548], [360, 640], [844, 390], [780, 360], [820, 1180], [1280, 800]];
const LAYOUT_LANGS = (process.env.LAYOUT_LANGS || 'en,de,el,ar,ja').split(',');
for (const [w, h] of VIEWPORTS) for (const l of LAYOUT_LANGS) {
  section(`layout ${l} ${w}×${h}`);
  const ctx = await newContext({ viewport: { width: w, height: h }, isMobile: w < 1000, deviceScaleFactor: w < 800 ? 2 : 1 });
  const page = await openPage(ctx, l);
  const tag = `layout-${l}-${w}x${h}`;
  const sp = await layoutProblems(page);
  check(!sp.length, 'setup sheet fits', sp.join('; '));
  const ssp = await sheetProblems(page);
  check(!ssp.length, 'setup sheet: full screen or below the top bar', ssp.join('; '));
  await shot(page, `${tag}-1-setup`, { quiet: true });
  await startGame(page, { names: LONG, target: 10, limit: 0, equal: true, starter: 0 });
  const rects = new Set([await panelRects(page)]);
  const probs = [];
  for (const step of ['+++x', '++x', '+x', '++++x']) {         // two full innings, each player at the table in turn
    for (const e of step) { await page.click(e === '+' ? '#plusBtn' : '#missBtn'); rects.add(await panelRects(page)); }
    probs.push(...await hitProblems(page));
  }
  eq(rects.size, 1, 'panels keep their size and place between innings');
  check(!probs.length, 'controls never covered, nothing sideways', [...new Set(probs)].join('; '));
  const zp = await sizeProblems(page);
  check(!zp.length, 'miss as big as +1, undo smaller', zp.join('; '));
  const lp = await layoutProblems(page);
  check(!lp.length, 'scoreboard fits', lp.join('; '));
  await shot(page, `${tag}-2-mid-game`, { quiet: true });
  await plus(page, 6);                                       // the breaker reaches 10: last inning for the other player
  check(await visible(page, '#banner'), 'last-inning banner shown');
  const bp = await hitProblems(page);
  check(!bp.length, 'last inning: banner fully visible and not covered, controls free', bp.join('; '));
  await shot(page, `${tag}-3-last-inning`, { quiet: true });
  await plus(page, 2);
  await page.click('#missBtn');
  check(await visible(page, '#overOv'), 'game over');
  const op = await layoutProblems(page);
  check(!op.length, 'game-over sheet fits', op.join('; '));
  const osp = await sheetProblems(page);
  check(!osp.length, 'game-over sheet: full screen or below the top bar', osp.join('; '));
  await shot(page, `${tag}-4-game-over`, { quiet: true });
  await page.click('#overX');
  const ap = await hitProblems(page);
  check(!ap.length, 'board after the game: controls free', ap.join('; '));
  await page.click('#missBtn');                              // "Game over · see the result"
  await page.click('#rematchBtn');
  await page.click('#menuBtn');
  await page.locator('#histBox').scrollIntoViewIfNeeded();
  const hp = await layoutProblems(page);
  check(!hp.length, 'settings with history fits', hp.join('; '));
  const hsp = await sheetProblems(page);
  check(!hsp.length, 'settings sheet: full screen or below the top bar', hsp.join('; '));
  await shot(page, `${tag}-5-history`, { quiet: true });
  // Straight rail to 200: three-digit scores and averages never run into each other.
  await seedState(page, { cfg: { names: LONG, target: [200, 200], limit: 0, equal: true, starter: 0 },
    events: [...'+'.repeat(155), 'x', ...'+'.repeat(188), 'x', '+'], gameId: 'g200', startedAt: Date.now(), history: [] });
  const tp = await hitProblems(page);
  check(!tp.length, 'three-digit scores: no overlap, controls free', tp.join('; '));
  await shot(page, `${tag}-6-three-digits`, { quiet: true });

  // Points only: a +1 per player in each panel, −1 and undo; the panels never move.
  await seedState(page, { cfg: { mode: 'points', names: LONG, target: [15, 15], limit: 0, equal: true, starter: 0 },
    events: [], gameId: 'gp', startedAt: Date.now(), history: [] });
  const prects = new Set([await panelRects(page)]);
  const pprobs = [...await hitProblems(page, POINTS_CONTROLS)];
  for (const sel of ['.panel:nth-child(1) .pplus', '.panel:nth-child(2) .pplus', '.panel:nth-child(1) .pplus', '.panel:nth-child(1) .minus', '#undoBtn', '.panel:nth-child(2) .pplus']) {
    await page.click(sel); prects.add(await panelRects(page));
  }
  for (let i = 0; i < 6; i++) { await page.click(`.panel:nth-child(${i % 2 + 1}) .pplus`); prects.add(await panelRects(page)); }
  pprobs.push(...await hitProblems(page, POINTS_CONTROLS));
  eq(prects.size, 1, 'points only: panels keep their size and place');
  check(!pprobs.length, 'points only: both +1, −1 and undo never covered, nothing sideways', [...new Set(pprobs)].join('; '));
  const pz = await sizeProblems(page);
  check(!pz.length, 'points only: each +1 at least 88 px tall and panel wide', pz.join('; '));
  eq(await page.evaluate(() => ['#plusBtn', '#missBtn', '#innChip', '.panel .stats', '.panel .series'].map(s => getComputedStyle(document.querySelector(s)).display).join()),
    'none,none,none,none,none', 'points only: no dock +1, miss, inning chip or innings stats');
  eq(await page.$$eval('.panel.active', e => e.length), 0, 'points only: nobody highlighted at the table');
  const plp = await layoutProblems(page);
  check(!plp.length, 'points only: scoreboard fits', plp.join('; '));
  await shot(page, `${tag}-7-points`, { quiet: true });
  for (let i = 0; i < 20 && !(await visible(page, '#overOv')); i++) await page.click('.panel:nth-child(1) .pplus');
  check(await visible(page, '#overOv'), 'points only: game over');
  const pop = await layoutProblems(page);
  check(!pop.length, 'points only: game-over sheet fits', pop.join('; '));
  await shot(page, `${tag}-8-points-over`, { quiet: true });
  await page.click('#overX');
  const pap = await hitProblems(page, [...POINTS_CONTROLS, '#missBtn']);
  check(!pap.length, 'points only, game over: "see the result", −1 and undo free', pap.join('; '));
  eq(await panelRects(page), [...prects][0], 'points only: panels unchanged at game over');
  await shot(page, `${tag}-9-points-board-over`, { quiet: true });

  // No limit, with innings: three-digit scores, no "/target", "to go" or progress, "∞" in the top bar.
  const hiddenScoreParts = () => page.$$eval('.panel .of, .panel .left, .panel .progress', e => e.every(x => !x.getClientRects().length));
  await seedState(page, { cfg: { names: LONG, target: [0, 0], limit: 0, equal: true, starter: 0 },
    events: [...'+'.repeat(104), 'x', ...'+'.repeat(97)], gameId: 'gn', startedAt: Date.now(), history: [] });
  const nrects = new Set([await panelRects(page)]);
  for (let i = 0; i < 5; i++) { await page.click('#plusBtn'); nrects.add(await panelRects(page)); }   // 97 → 102: three digits on both sides
  const np = await hitProblems(page);
  check(!np.length, 'no limit: three-digit scores, no overlap, controls free', np.join('; '));
  eq(nrects.size, 1, 'no limit: panels keep their size and place');
  check(await hiddenScoreParts(), 'no limit: no "/target", "to go" or progress bar');
  eq(await text(page, '#metaVal'), '∞', 'no limit: ∞ in the top bar');
  const nbp = await barProblems(page);
  check(!nbp.length, 'no limit: top bar fits', nbp.join('; '));
  const nlp = await layoutProblems(page);
  check(!nlp.length, 'no limit: scoreboard fits', nlp.join('; '));
  await shot(page, `${tag}-10-no-limit`, { quiet: true });
  // The settings during the game: End game, then the summary.
  await page.click('#menuBtn');
  check(await visible(page, '#endBtn'), 'settings during a game: End game');
  await page.locator('#endBtn').scrollIntoViewIfNeeded();
  const elp = await layoutProblems(page);
  check(!elp.length, 'settings with End game fits', elp.join('; '));
  await shot(page, `${tag}-11-end-game`, { quiet: true });
  await page.click('#endBtn');
  check(await visible(page, '#overOv'), 'End game: game over');
  const eop = [...await layoutProblems(page), ...await sheetProblems(page)];
  check(!eop.length, 'End game: the summary fits, full screen or below the top bar', eop.join('; '));
  await shot(page, `${tag}-12-ended`, { quiet: true });
  // No limit, points only: three-digit scores in the panels with their +1.
  await seedState(page, { cfg: { mode: 'points', names: LONG, target: [0, 0], limit: 0, equal: true, starter: 0 },
    events: [...Array(123).fill('+0'), ...Array(99).fill('+1')], gameId: 'gpn', startedAt: Date.now(), history: [] });
  const pnrects = new Set([await panelRects(page)]);
  for (let i = 0; i < 3; i++) { await page.click('.panel:nth-child(2) .pplus'); pnrects.add(await panelRects(page)); }
  const pnp = [...await hitProblems(page, POINTS_CONTROLS), ...await sizeProblems(page)];
  check(!pnp.length, 'points only, no limit: three digits, both +1, −1 and undo free', pnp.join('; '));
  eq(pnrects.size, 1, 'points only, no limit: panels keep their size and place');
  check(await hiddenScoreParts(), 'points only, no limit: no "/target", "to go" or progress bar');
  await shot(page, `${tag}-13-points-no-limit`, { quiet: true });
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 4b. Settings in the middle of a game ---------------- */
{
  section('settings mid-game: the past is never rewritten');
  const ctx = await newContext();
  const page = await openPage(ctx, 'en');
  await startGame(page, { names: ['Ann', 'Bob'], target: 20, limit: 30, equal: true, starter: 0 });
  await plus(page, 12); await page.click('#missBtn');        // Ann 12
  await plus(page, 5); await page.click('#missBtn');         // Bob 5
  await plus(page, 2);                                       // Ann 14, inning 2
  const before = await state(page);
  await page.click('#menuBtn');
  eq(await text(page, '#setupTitle'), tr('en', 'settings'), 'settings title');
  eq(await page.$$eval('#setupBtns .btn', bs => bs.filter(b => !b.hidden).map(b => b.id + (b.classList.contains('primary') ? '*' : '')).join()),
    'applyBtn*,endBtn,startBtn,closeSetup', 'Save changes is the main button, then End game and Start a new game');
  check(await page.$eval('#endBtn', b => b.classList.contains('danger') && !b.classList.contains('primary')), 'End game: a secondary button, styled as a warning');
  check(await page.$$eval('#starterChips button', bs => bs.every(b => b.disabled)), 'who breaks is locked during a game');
  check(await visible(page, '#setupX'), '✕ shown');
  await page.click('#targetChips button[data-v="10"]');      // Ann already had 12 in the first inning
  await page.click('#applyBtn');
  check(await visible(page, '#setupOv'), 'target below the score: the sheet stays open');
  check(await visible(page, '#targetField #cfgErr'), 'error shown under the target');
  eq(await text(page, '#cfgErr'), D.en.ui.tooLow, 'error text');
  const kept = await state(page);
  check(JSON.stringify(kept.cfg) === JSON.stringify(before.cfg) && kept.events.length === before.events.length, 'nothing saved, no event lost');
  await page.fill('#targetIn', '13');                         // reached in the middle of the current run
  await page.click('#applyBtn');
  check(await visible(page, '#targetField #cfgErr'), 'target reached earlier in the current run: refused');
  await page.click('#targetChips button[data-v="20"]');
  check(!(await visible(page, '#cfgErr')), 'error hidden once the setting changes');
  await page.fill('#limitIn', '1');
  await page.click('#applyBtn');
  check(await visible(page, '#limitField #cfgErr'), 'innings limit below the inning being played: refused, error under the limit');
  await page.click('#limitChips button[data-v="40"]');
  await page.click('#targetChips button[data-v="25"]');
  await page.click('#applyBtn');
  check(!(await visible(page, '#setupOv')), 'a valid change is saved');
  eq(await text(page, '#toast'), tr('en', 'saved'), 'toast: saved');
  const after = await state(page);
  eq(`${JSON.stringify(after.cfg.target)} ${after.cfg.limit}`, '[25,25] 40', 'new target and limit');
  eq((await scores(page)).join(), '14,5', 'score kept');
  eq(after.history.length, 0, 'a save during the game writes nothing to the history');
  await plus(page, 11);                                      // Ann 25: last inning for Bob
  await plus(page, 2);                                       // Bob 7
  await page.click('#menuBtn');
  await page.click('#equalChips button[data-v="0"]');
  await page.click('#applyBtn');
  check(await visible(page, '#equalField #cfgErr'), 'equal innings off after the opponent scored in his last inning: refused');
  await page.click('#setupX');
  check(!(await visible(page, '#setupOv')), '✕ closes the sheet');
  eq((await scores(page)).join(), '25,7', 'game untouched');
  eq((await state(page)).history.length, 0, 'still nothing in the history');
  await page.click('#missBtn');
  check(await visible(page, '#overOv'), 'game over');
  await page.click('#overNewBtn');
  check(await page.$$eval('#starterChips button', bs => bs.every(b => !b.disabled)), 'who breaks can be chosen for a new game');
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 4c. Sheets ---------------- */
{
  section('sheets: close, scroll, sticky start (phone: full screen)');
  const ctx = await newContext({ viewport: { width: 360, height: 640 } });
  const page = await openPage(ctx, 'en');
  const startInView = () => page.$eval('#startBtn', b => { const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
  const fills = sel => page.$eval(`${sel} .sheet`, s => { const r = s.getBoundingClientRect(); return r.top === 0 && r.left === 0 && r.right === innerWidth && r.bottom === innerHeight; });
  check(await fills('#setupOv'), 'phone: the setup sheet fills the screen');
  check(await startInView(), 'first visit: Start visible without scrolling');
  await page.$eval('#setupOv .sheet', s => { s.scrollTop = 250; });
  check(await startInView(), 'first visit: Start stays in sight while the form scrolls');
  await page.keyboard.press('Escape');
  await page.mouse.click(180, 8);
  check(await visible(page, '#setupOv'), 'first visit: Escape and a tap at the top keep the setup sheet');
  eq(await page.evaluate(() => [document.documentElement, document.body, document.querySelector('.sheet')].map(e => getComputedStyle(e).overscrollBehaviorY).join()),
    'none,none,contain', 'no pull-to-refresh on the page, sheets contain their scrolling');
  await startGame(page, { names: ['Ann', 'Bob'] });
  await plus(page, 2);
  await page.click('#menuBtn');
  check(await page.$eval('#setupBtns', b => getComputedStyle(b).position) !== 'sticky', 'with a game the buttons are not sticky');
  eq(await page.$eval('#setupX', b => b.getAttribute('aria-label')), D.en.ui.back, '✕ labelled "Back to the scoreboard"');
  check(await page.$eval('#setupX', b => { const r = b.getBoundingClientRect(); return r.width >= 44 && r.height >= 44; }), '✕ at least 44 px');
  check(await fills('#setupOv'), 'phone: the settings fill the screen (nothing of the board behind)');
  await page.mouse.click(180, 8);
  check(await visible(page, '#setupOv'), 'phone: no backdrop to tap, the sheet stays');
  await page.$eval('#setupOv .sheet', s => { s.scrollTop = 500; });
  await page.keyboard.press('Escape');
  check(!(await visible(page, '#setupOv')), 'Escape closes the settings');
  await page.click('#menuBtn');
  eq(await page.$eval('#setupOv .sheet', s => s.scrollTop), 0, 'reopened at the top');
  await page.click('#setupX');
  check(!(await visible(page, '#setupOv')), '✕ closes the settings');
  eq((await scores(page)).join(), '2,0', 'closing keeps the game');
  await plus(page, 18);                                      // Ann 20: last inning for Bob
  await page.click('#missBtn');
  check(await visible(page, '#overOv') && await visible(page, '#overX'), 'game-over sheet with ✕');
  check(await fills('#overOv'), 'phone: the game-over sheet fills the screen');
  check(await page.$eval('#overX', x => { const r = x.getBoundingClientRect(), s = x.closest('.sheet').getBoundingClientRect(); return r.top >= s.top && r.right <= s.right && r.top < 30; }), '✕ in the top corner');
  await page.click('#overX');
  check(!(await visible(page, '#overOv')), '✕ closes the game-over sheet');
  await page.click('#missBtn');
  await page.keyboard.press('Escape');
  check(!(await visible(page, '#overOv')), 'Escape closes the game-over sheet');
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}
for (const [w, h] of [[820, 1180], [1280, 800]]) {
  section(`sheets ${w}×${h}: a card below the top bar, backdrop`);
  const ctx = await newContext({ viewport: { width: w, height: h }, isMobile: w < 1000, deviceScaleFactor: 1 });
  const page = await openPage(ctx, 'en');
  const card = sel => page.$eval(`${sel} .sheet`, s => { const r = s.getBoundingClientRect(), b = document.querySelector('.bar').getBoundingClientRect();
    return r.top >= b.bottom && r.bottom <= innerHeight && r.left > 0 && r.right < innerWidth && Math.abs((r.left + r.right) / 2 - innerWidth / 2) < 1; });
  check(await card('#setupOv'), 'setup sheet: a centred card below the top bar');
  await page.mouse.click(w / 2, 20);
  check(await visible(page, '#setupOv'), 'first visit: a tap on the backdrop keeps the setup sheet');
  await startGame(page, { names: ['Ann', 'Bob'], target: 10, equal: false });
  await plus(page, 2);
  await page.click('#menuBtn');
  check(await card('#setupOv'), 'settings: a centred card below the top bar');
  await page.mouse.click(w / 2, 20);
  check(!(await visible(page, '#setupOv')), 'a tap on the backdrop closes the settings');
  await plus(page, 8);
  check(await visible(page, '#overOv') && await card('#overOv'), 'game-over sheet: a centred card below the top bar');
  await page.mouse.click(w / 2, 20);
  check(!(await visible(page, '#overOv')), 'a tap on the backdrop closes the game-over sheet');
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 4d. Controls ---------------- */
{
  section('controls: miss double tap, keyboard, +1 label, score pulse');
  const ctx = await newContext();
  await ctx.clock.install();
  const page = await openPage(ctx, 'en');
  const ev = () => state(page).then(s => s.events.join(''));
  const pulsing = () => page.evaluate(() => document.getAnimations().some(a => a.effect && a.effect.target && a.effect.target.classList.contains('num')));
  await startGame(page, { names: ['Ann', 'Bob'], target: 30 });
  eq(await text(page, '#plusSub'), D.en.js.plusSmall, '+1 says "carom" before the first point');
  eq(await page.$eval('#plusBall', b => b.className), 'ball w', '+1 shows the white ball');
  await plus(page, 3);
  eq(await text(page, '#plusSub'), `${D.en.js.statRun} 3`, '+1 shows the run');
  eq(`${await text(page, '#missBtn .mw')}|${await text(page, '#missBtn .ms')}`, `${D.en.js.missBtn.split(' · ')[0]}|${D.en.js.missBtn.split(' · ')[1].replace('{name}', 'Bob')}`,
    'miss: the miss word large, who shoots next on a second line');
  check(await page.$eval('#missBtn', b => { const w = b.querySelector('.mw'), m = b.querySelector('.ms');
    return parseFloat(getComputedStyle(w).fontSize) > parseFloat(getComputedStyle(m).fontSize) * 1.4 && w.getBoundingClientRect().bottom <= m.getBoundingClientRect().top + 1; }),
    'miss: second line smaller and under the miss word');
  check(await page.$eval('#missBtn', b => getComputedStyle(b).backgroundImage !== getComputedStyle(document.querySelector('#plusBtn')).backgroundImage), 'miss styled differently from +1');
  check(await pulsing(), 'the score pulses on +1');
  check(!(await visible(page, '.panel.active .turn')), 'no visible "at table" badge');
  eq(await page.$eval('.panel.active .at', e => e.textContent), D.en.js.playing, '"at table" kept for screen readers');
  await page.click('#missBtn');
  await page.click('#missBtn');
  eq(await ev(), '+++x', 'a second miss within 600 ms is ignored');
  eq(await page.$eval('#plusBall', b => b.className), 'ball y', '+1 shows the yellow ball');
  await page.clock.fastForward(700);
  await page.click('#missBtn');
  eq(await ev(), '+++xx', 'a miss after 600 ms counts');
  await page.clock.fastForward(700);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  eq(await ev(), '+++xxx', 'keyboard: the second Enter within 600 ms is ignored');
  await page.keyboard.press(' ');
  await page.keyboard.press('+');
  await page.click('#plusBtn');
  await page.click('#plusBtn');
  eq(await ev(), '+++xxx++++', '+1 is never ignored, however fast');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('z');
  eq(await ev(), '+++xxx++', 'Backspace and z undo');
  await page.keyboard.press('f');
  eq(await ev(), '+++xxx++x', 'f is a miss (right after a point)');
  await page.click('#undoBtn');
  await page.click('#missBtn');
  eq(await ev(), '+++xxx++x', 'undo then miss: counts again');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(300);
  await page.click('#plusBtn');
  check(!(await pulsing()), 'no pulse with reduced motion');
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 4e. Game duration ---------------- */
{
  section('game duration');
  const ctx = await newContext();
  await ctx.clock.install({ time: new Date('2026-03-01T18:00:00') });
  const page = await openPage(ctx, 'en');
  const unit = (u, n) => new Intl.NumberFormat('en', { style: 'unit', unit: u, unitDisplay: 'short' }).format(n);
  const hm = (h, m) => new Intl.ListFormat('en', { type: 'unit', style: 'narrow' }).format([unit('hour', h), unit('minute', m)]);
  await startGame(page, { names: ['Ann', 'Bob'], target: 10, equal: false });
  await plus(page, 9);
  await page.clock.fastForward('01:25:00');
  await plus(page, 1);
  check(await visible(page, '#overOv'), 'game over');
  eq(await text(page, '#overSub'), `${tr('en', 'innings', { n: 1 })} · ${hm(1, 25)}`, '85 minutes shown as hours and minutes');
  const s1 = await state(page);
  check(s1.history[0].mins === 85 && s1.history[0].at === s1.endedAt, 'history keeps the duration and the end time', JSON.stringify(s1.history[0]));
  check(await visible(page, '.panel.won .turn'), 'WINNER badge on the winner');
  await page.clock.fastForward('05:00:00');
  await page.reload();
  await page.waitForLoadState('load');
  check(await visible(page, '#overOv'), 'reopened on the summary');
  eq(await text(page, '#overSub'), `${tr('en', 'innings', { n: 1 })} · ${hm(1, 25)}`, 'five hours later: still the game\'s own duration');
  await page.click('#overUndoBtn');
  eq((await state(page)).endedAt, null, 'undo clears the end time');
  await page.clock.fastForward('00:10:00');
  await plus(page, 1);
  eq(await text(page, '#overSub'), `${tr('en', 'innings', { n: 1 })} · ${hm(6, 35)}`, 'finished again after undo: new end time');
  await page.click('#rematchBtn');
  await page.clock.fastForward('00:25:00');
  await plus(page, 10);
  eq(await text(page, '#overSub'), `${tr('en', 'innings', { n: 1 })} · ${unit('minute', 25)}`, 'under an hour: minutes');
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 4f. Handicap ---------------- */
{
  section('handicap: a target per player');
  const ctx = await newContext();
  const page = await openPage(ctx, 'en');
  await page.fill('#n0', 'Ann'); await page.fill('#n1', 'Bob');
  check(!(await visible(page, '#t0')) && await visible(page, '#targetIn'), 'handicap off: one target for both');
  await page.click('#targetChips button[data-v="30"]');
  await page.click('#hcBtn');
  eq(await page.$eval('#hcBtn', b => b.getAttribute('aria-pressed')), 'true', 'handicap chip pressed');
  check(await visible(page, '#t0') && await visible(page, '#t1') && !(await visible(page, '#targetIn')), 'handicap on: one target per player');
  eq(`${await page.inputValue('#t0')}/${await page.inputValue('#t1')}`, '30/30', 'both start from the chosen target');
  eq(await page.$eval('#t1', e => e.getAttribute('aria-labelledby').split(' ').map(id => document.getElementById(id).textContent.trim()).join(' ')),
    `${D.en.ui.targetLabel} ${D.en.ui.yellowBall}`, 'per-player targets are labelled');
  await page.fill('#t1', '');
  await page.click('#startBtn');
  check(await visible(page, '#setupOv') && await page.$eval('#t1', e => e.classList.contains('bad')), 'both targets are needed');
  await page.fill('#t0', '5'); await page.fill('#t1', '3');
  await page.click('#startBtn');
  check(!(await visible(page, '#setupOv')), 'handicap game started');
  eq(await text(page, '#metaVal'), '5 · 3', 'top chip shows both targets');
  eq(await page.$$eval('.panel .of', e => e.map(x => x.textContent).join()), '/5,/3', 'each panel shows its own target');
  eq(JSON.stringify((await state(page)).cfg.target), '[5,3]', 'targets saved per player');
  await plus(page, 5);                                       // Ann makes her 5: Bob gets his last inning
  eq(await text(page, '#banner'), tr('en', 'bannerFinal', { name: 'Bob', n: 3 }), 'banner: Bob needs his own target');
  eq(await text(page, '.panel:nth-child(2) .left'), tr('en', 'left', { n: 3 }), 'Bob: 3 to go');
  await plus(page, 3);
  check(await visible(page, '#overOv'), 'Bob reaches his target: game over');
  eq(await text(page, '#overTitle'), tr('en', 'tie'), 'both made their own target in the same innings: tie');
  eq(await page.$$eval('.panel .progress i', e => e.map(i => i.style.width).join()), '100%,100%', 'progress against each player\'s own target');
  await page.click('#overNewBtn');                           // Bob breaks this time
  await page.fill('#t0', '10'); await page.fill('#t1', '4');
  await page.fill('#limitIn', '2');
  await page.click('#startBtn');
  await plus(page, 2); await page.click('#missBtn');         // Bob 2
  await plus(page, 3); await page.click('#missBtn');         // Ann 3
  await plus(page, 1); await page.click('#missBtn');         // Bob 3, inning 2 of 2
  eq(await text(page, '#banner'), tr('en', 'bannerLimit', { limit: 2 }), 'innings limit banner');
  await plus(page, 2); await page.click('#missBtn');         // Ann 5
  check(await visible(page, '#overOv'), 'game over at the innings limit');
  eq(await text(page, '#overTitle'), tr('en', 'wins', { name: 'Bob' }), 'at the limit the larger share of one\'s own target wins (3 of 4 beats 5 of 10)');
  eq(await text(page, '#overScore'), '5 – 3', 'final score');
  eq(await page.$$eval('.panel .progress i', e => e.map(i => i.style.width).join()), '50%,75%', 'progress bars against each target');
  eq(JSON.stringify((await state(page)).history.map(h => h.target)), '[[5,3],[10,4]]', 'history keeps both targets');
  await page.click('#overNewBtn');
  await page.click('#hcBtn');
  check(!(await visible(page, '#t0')), 'handicap off hides the per-player targets');
  await page.click('#targetChips button[data-v="15"]');
  await page.click('#startBtn');
  eq(JSON.stringify((await state(page)).cfg.target), '[15,15]', 'handicap off: the same target for both');
  eq(await text(page, '#metaVal'), '15', 'top chip: one target');
  await page.waitForTimeout(150);
  const ev = ctx.hits.filter(h => h.includes('&e=true'));
  check(ev.some(h => h.includes('p=game-start/target-handicap/limit-none/equal-on')) && ev.some(h => h.includes('p=game-start/target-handicap/limit-custom/equal-on')),
    'event: handicap games bucketed as target-handicap', ev.join(' '));
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 4g. Names ---------------- */
{
  section('names: quick start, default names, rename');
  const ctx = await newContext();
  const page = await openPage(ctx, 'de');
  const d = D.de, names = () => page.$$eval('.panel .name', e => e.map(x => x.textContent).join('|'));
  await page.click('#startBtn');
  check(!(await visible(page, '#setupOv')), 'starts without names');
  eq(await names(), `${d.js.player1}|${d.js.player2}`, 'default names');
  eq(await text(page, '#toast'), strip(tr('de', 'breaksToast', { name: d.js.player1 })), 'toast with the default name');
  await plus(page, 20);
  await page.click('#missBtn');
  check(await visible(page, '#overOv'), 'game over');
  const s1 = await state(page);
  check(s1.history.length === 0 && JSON.stringify(s1.cfg.names) === '["",""]', 'two default names: kept out of the head-to-head history');
  await page.click('#overNewBtn');
  await page.fill('#n1', d.js.player1.toUpperCase());
  await page.click('#startBtn');
  check(await visible(page, '#nameErr') && await page.$eval('#n1', e => e.classList.contains('bad')), 'a typed name equal to the other player\'s default name is refused');
  await page.fill('#n1', '');
  await page.fill('#n0', 'Lena');
  await page.click('#startBtn');
  eq(await names(), `Lena|${d.js.player2}`, 'only the empty name falls back');
  page.promptValue = '   ';
  await page.click('.panel:nth-child(1) .name');
  eq(await text(page, '#toast'), tr('de', 'errOne'), 'rename: an empty name is refused');
  page.promptValue = d.js.player2.toLowerCase();
  await page.click('.panel:nth-child(1) .name');
  eq(await text(page, '#toast'), tr('de', 'errSame'), 'rename: the other player\'s name is refused');
  eq(await names(), `Lena|${d.js.player2}`, 'names unchanged after refused renames');
  page.promptValue = 'Maximiliano Gutiérrez López';
  await page.click('.panel:nth-child(2) .name');
  eq(await names(), 'Lena|Maximiliano Gutiérrez Ló', 'rename: cut to 24 characters');
  page.promptValue = undefined;
  await plus(page, 20);                                       // Maximiliano broke (alternated): he reaches 20
  await page.click('#missBtn');                               // Lena's last inning ends
  check(await visible(page, '#overOv'), 'game over');
  eq((await state(page)).history.length, 1, 'a game with a typed name is recorded');
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 4h. Share ---------------- */
for (const [l, has] of [['es', true], ['en', true], ['en', false]]) {
  section(`share ${l} (navigator.share ${has ? 'available' : 'missing'})`);
  const ctx = await newContext();
  await ctx.addInitScript(has => {
    if (has) Object.defineProperty(Navigator.prototype, 'share', { configurable: true, value: async data => { window.__shared = data; } });
    else delete Navigator.prototype.share;
  }, has);
  const page = await openPage(ctx, l);
  await startGame(page, { names: ['Ann', 'Bob'], target: 10, equal: true, starter: 0 });
  await plus(page, 3); await page.click('#missBtn');
  await plus(page, 2); await page.click('#missBtn');
  await plus(page, 7); await page.click('#missBtn');         // Ann 10; Bob's last inning: a miss
  check(await visible(page, '#overOv'), 'game over');
  eq(await visible(page, '#shareBtn'), has, has ? 'Share button shown' : 'no Share button without navigator.share');
  if (has) {
    eq(await text(page, '#shareBtn'), D[l].ui.share, 'Share label');
    await page.click('#shareBtn');
    const avg = x => x.toLocaleString(D[l].meta.numLocale, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
    const expected = [
      `Ann 10 – 2 Bob · ${tr(l, 'innings', { n: 2 })}`,
      `${D[l].js.rowAvg} ${avg(5)} – ${avg(1)} · ${D[l].js.rowHigh} 7 – 2`,
      'Ann: 3 7', 'Bob: 2 0', `caromscoreboard.com/${dirOf(l)}`].join('\n');
    eq(await page.evaluate(() => window.__shared && window.__shared.text), expected, 'shared text');
    await page.waitForTimeout(150);
    check(ctx.hits.some(h => /[?&]p=share&/.test(h) && h.includes('&e=true')), 'event: share (nothing else)', ctx.hits.join(' '));
    check(!ctx.hits.some(h => h.includes('Ann') || h.includes('Bob')), 'no names sent');
  }
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 4i. History averages ---------------- */
{
  section('history: averages');
  const ctx = await newContext();
  const page = await openPage(ctx, 'en');
  const h = (id, names, score, inn, winner, at) => ({ id, at, names, score, inn, high: [5, 5], winner, target: [20, 20] });
  await seedState(page, {
    cfg: { names: ['Ana', 'Bea'], target: [20, 20], limit: 0, equal: true, starter: 0 }, events: ['+'], gameId: 'now', startedAt: Date.now(), history: [
      h('g1', ['Ana', 'Bea'], [20, 10], [8, 8], 0, 1e12), h('g2', ['Bea', 'Ana'], [20, 14], [10, 10], 0, 1e12 + 1), h('g3', ['Ana', 'Carl'], [5, 20], [5, 5], 1, 1e12 + 2),
      { ...h('g4', ['Ana', 'Bea'], [30, 12], [0, 0], 0, 1e12 + 3), mode: 'points' }] });
  await page.click('#menuBtn');
  eq(await text(page, '#histTally'), 'Ana 2 – 1 Bea', 'tally (points-only games count)');
  eq(await text(page, '#histAvg'), `${D.en.js.rowAvg} · Ana 1.889 – 1.667 Bea`, 'each player\'s average over their games against each other (games with innings only)');
  eq(await page.$$eval('#histList .ha', e => e.map(x => x.textContent).join(' | ')),
    `${D.en.js.rowAvg} 1.000 – 4.000 | ${D.en.js.rowAvg} 2.000 – 1.400 | ${D.en.js.rowAvg} 2.500 – 1.250`, 'each row: both averages');
  eq(await page.$eval('#histList li', li => `${li.querySelector('.hl span').textContent}|${li.querySelectorAll('.ha').length}`).then(strip),
    strip(`${new Date(1e12 + 3).toLocaleDateString('en', { day: 'numeric', month: 'short' })} · ${D.en.ui.modePoints}|0`), 'points-only row: no innings, no averages');
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 4j. Saves from the previous version ---------------- */
{
  section('old saved state');
  const ctx = await newContext();
  const page = await openPage(ctx, 'en');
  const end = Date.now() - 2 * 3600e3;
  await seedState(page, {
    cfg: { names: ['Ann', 'Bob'], target: 15, limit: 0, equal: true, starter: 0 }, events: [...'+'.repeat(15), 'x'], gameId: 'old1', startedAt: end - 30 * 60000,
    overClosed: false, history: [{ id: 'old1', at: end, names: ['Ann', 'Bob'], score: [15, 0], inn: [1, 1], high: [15, 0], winner: 0, target: 15 }] });
  check(await visible(page, '#overOv'), 'finished game: summary shown');
  eq(await text(page, '#overSub'), `${tr('en', 'innings', { n: 1 })} · ${new Intl.NumberFormat('en', { style: 'unit', unit: 'minute', unitDisplay: 'short' }).format(30)}`, 'duration taken from the stored end of the game');
  eq(await page.$$eval('.panel .of', e => e.map(x => x.textContent).join()), '/15,/15', 'a single target becomes one per player');
  const s = await state(page);
  check(JSON.stringify(s.cfg.target) === '[15,15]' && JSON.stringify(s.history[0].target) === '[15,15]' && s.endedAt === end, 'saved again in the new format', JSON.stringify(s));
  check(s.cfg.mode === 'innings' && s.history[0].mode === 'innings', 'old games and history are games with innings', JSON.stringify(s));
  await seedState(page, { cfg: { names: ['Ann', 'Bob'], target: 25, limit: 30, equal: true, starter: 1 }, events: ['+', '+', 'x', '+'], gameId: 'old2', startedAt: Date.now(), history: [] });
  eq((await scores(page)).join(), '1,2', 'game in progress restored');
  await plus(page, 1);
  eq((await scores(page)).join(), '2,2', 'and goes on');
  eq(await text(page, '#metaVal'), '25', 'target');
  check(await visible(page, '#missBtn') && await visible(page, '#innChip') && !(await page.evaluate(() => document.body.classList.contains('pts'))), 'old game in progress: the board with innings');
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 4k. Points only ---------------- */
{
  section('points only: a +1 per player, no turns');
  const ctx = await newContext();
  await ctx.clock.install();
  await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'share', { configurable: true, value: async data => { window.__shared = data; } }));
  const page = await openPage(ctx, 'en');
  const d = D.en, ev = () => state(page).then(s => s.events.join(' '));
  const fields = () => page.$$eval('#starterField, #limitField, #equalField', e => e.map(x => !x.hidden).join());
  eq(await page.$$eval('#modeField', e => e.length), 1, 'scoring field in the settings');
  check(await page.$eval('#modeField', f => f.compareDocumentPosition(document.querySelector('#starterField')) & Node.DOCUMENT_POSITION_FOLLOWING), 'scoring comes before who breaks');
  eq(await page.$$eval('#modeChips button', bs => bs.map(b => `${b.textContent}:${b.getAttribute('aria-pressed')}`).join()),
    `${d.ui.modeInnings}:true,${d.ui.modePoints}:false`, 'two chips, with innings by default');
  eq(await text(page, '#modeField .help'), d.ui.modeHelp, 'help text');
  await page.click('#modeChips button[data-v="points"]');
  eq(await fields(), 'false,false,false', 'points only: who breaks, innings limit and equal innings hidden');
  check(await visible(page, '#targetField') && await visible(page, '#hcBtn'), 'target and handicap kept');
  await page.click('#modeChips button[data-v="innings"]');
  eq(await fields(), 'true,true,true', 'with innings: the fields are back');
  await page.click('#modeChips button[data-v="points"]');
  await startGame(page, { names: ['Ann', 'Bob'], target: 10 });
  eq((await state(page)).cfg.mode, 'points', 'mode saved with the game');
  check(!(await page.$eval('#toast', e => e.classList.contains('show'))), 'no "breaks" toast: nobody breaks');
  check(!(await visible(page, '#plusBtn')) && !(await visible(page, '#missBtn')) && !(await visible(page, '#innChip')), 'no shared +1, no miss, no inning chip');
  check(await visible(page, '.panel:nth-child(1) .pplus') && await visible(page, '.panel:nth-child(2) .pplus'), 'a +1 in each panel');
  eq(await page.$$eval('.pplus', bs => bs.map(b => b.querySelector('.ball').className + '|' + b.textContent.trim()).join(' / ')), 'ball w|+1 Ann / ball y|+1 Bob', 'each +1 has the ball and says whose it is');
  eq(await text(page, '#metaVal'), '10', 'target in the top bar');
  for (const p of [0, 0, 0, 1, 1]) await page.click(`.panel:nth-child(${p + 1}) .pplus`);
  eq((await scores(page)).join(), '3,2', 'points for each player');
  eq(await ev(), '+0 +0 +0 +1 +1', 'events per player');
  eq(await text(page, '.panel:nth-child(1) .left'), tr('en', 'left', { n: 7 }), 'points to go');
  eq(await page.$$eval('.panel .progress i', e => e.map(i => i.style.width).join()), '30%,20%', 'progress bars');
  eq(await page.$$eval('.panel.active', e => e.length), 0, 'nobody at the table');
  await page.click('.panel:nth-child(1) .minus');
  eq((await scores(page)).join(), '2,2', '−1');
  eq(await text(page, '#toast'), tr('en', 'minusToast', { name: 'Ann' }), 'toast: −1');
  await page.click('#undoBtn');
  eq((await scores(page)).join(), '3,2', 'undo the −1');
  eq(await text(page, '#toast'), tr('en', 'undoMinus', { name: 'Ann' }), 'toast: undo −1');
  await page.click('#undoBtn');
  eq(await text(page, '#toast'), tr('en', 'undoPlus', { name: 'Bob' }), 'toast: undo a point names its player');
  eq((await scores(page)).join(), '3,1', 'undo the last point');
  // Keyboard: 1 / 2 and the arrows; the shortcuts with innings do nothing here, undo still works.
  for (const k of ['1', '2', 'ArrowLeft', 'ArrowRight', ' ', '+', 'Enter', 'f']) await page.keyboard.press(k);
  eq((await scores(page)).join(), '5,3', 'keys 1 and 2, ← and →: a point for player 1 and 2; space, +, Enter and f: nothing');
  await page.keyboard.press('Backspace');
  eq((await scores(page)).join(), '5,2', 'Backspace undoes');
  // Settings during the game: the mode is locked, a target below the score is refused.
  await page.click('#menuBtn');
  check(await page.$$eval('#modeChips button', bs => bs.every(b => b.disabled)), 'mode locked during a game');
  eq(await fields(), 'false,false,false', 'settings mid-game: no innings fields');
  await page.click('#targetChips button[data-v="50"]');
  await page.$eval('#targetIn', e => e.focus());
  await page.fill('#targetIn', '4');
  await page.click('#applyBtn');
  check(await visible(page, '#targetField #cfgErr'), 'target below the score: refused');
  await page.click('#targetChips button[data-v="10"]');
  await page.click('#applyBtn');
  eq((await state(page)).cfg.mode, 'points', 'saved: still points only');
  // Ann reaches 10: game over at once.
  await page.clock.fastForward('00:25:00');
  for (let i = 0; i < 5; i++) await page.click('.panel:nth-child(1) .pplus');
  check(await visible(page, '#overOv'), 'first to the target wins');
  eq(await text(page, '#overTitle'), tr('en', 'wins', { name: 'Ann' }), 'winner');
  eq(await text(page, '#overScore'), '10 – 2', 'final score');
  const min25 = new Intl.NumberFormat('en', { style: 'unit', unit: 'minute', unitDisplay: 'short' }).format(25);
  eq(await text(page, '#overSub'), `${d.ui.modePoints} · ${min25}`, 'summary: the mode and the duration, no innings');
  eq(await page.$$eval('#overStats tbody tr th', e => e.map(x => x.textContent).join()), d.js.rowPoints, 'summary table: points only');
  await page.click('#shareBtn');
  eq(await page.evaluate(() => window.__shared && window.__shared.text), `Ann 10 – 2 Bob · ${min25}\ncaromscoreboard.com/`, 'shared text: names, score, minutes and the site');
  const h1 = (await state(page)).history;
  check(h1.length === 1 && h1[0].mode === 'points' && h1[0].winner === 0, 'history: the game, as points only', JSON.stringify(h1));
  check(await page.$$eval('.panel .pplus', bs => bs.every(b => b.disabled)), 'no more points after the end');
  // Undo after the game is over, finish again.
  await page.click('#overUndoBtn');
  check(!(await visible(page, '#overOv')), 'undo after the end: back to the game');
  eq((await scores(page)).join(), '9,2', 'the winning point undone');
  eq((await state(page)).history.length, 0, 'and taken out of the history');
  await page.keyboard.press('1');
  check(await visible(page, '#overOv'), 'finished again');
  await page.click('#overX');
  eq(await text(page, '#missBtn'), strip(d.js.gameOverBtn), '"Game over · see the result" under the panels');
  await page.click('#missBtn');
  check(await visible(page, '#overOv'), 'reopens the summary');
  // Rematch keeps the mode.
  await page.click('#rematchBtn');
  eq(`${(await state(page)).cfg.mode} ${(await scores(page)).join()}`, 'points 0,0', 'rematch: points only again');
  eq(await text(page, '#toast'), d.ui.rematch, 'toast: rematch');
  await page.click('#menuBtn');
  eq(await page.$$eval('#modeChips button', bs => bs.map(b => b.getAttribute('aria-pressed') + (b.disabled ? '-locked' : '')).join()), 'false,true', 'the setup remembers points only (free before the first point)');
  eq(await text(page, '#histAvg'), '', 'no average line from points-only games');
  eq(await page.$$eval('#histList .ha', e => e.length), 0, 'no averages in points-only rows');
  // Handicap: the first to reach their own target wins.
  await page.click('#hcBtn');
  await page.fill('#t0', '5'); await page.fill('#t1', '3');
  await page.click('#startBtn');
  eq(await text(page, '#metaVal'), '5 · 3', 'handicap: both targets in the top bar');
  for (const p of [0, 0, 0, 0, 1, 1, 1]) await page.click(`.panel:nth-child(${p + 1}) .pplus`);
  check(await visible(page, '#overOv'), 'handicap: Bob reaches his 3');
  eq(await text(page, '#overTitle'), tr('en', 'wins', { name: 'Bob' }), 'handicap: Bob wins with fewer points (3 of 3 before 4 of 5)');
  await page.waitForTimeout(150);
  const hits = ctx.hits.filter(h => h.includes('&e=true'));
  check(hits.some(h => /p=game-start\/target-10\/mode-points&/.test(h)) && hits.some(h => /p=game-start\/target-handicap\/mode-points&/.test(h)), 'event: game-start with mode-points', hits.join(' '));
  check(hits.some(h => /p=game-end\/mode-points\/minutes-20-29\/win&/.test(h)), 'event: game-end with mode-points', hits.join(' '));
  check(!hits.some(h => h.includes('Ann') || h.includes('Bob')), 'no names sent');
  // A new game with innings: everything as before.
  await page.click('#overNewBtn');
  await page.click('#modeChips button[data-v="innings"]');
  await page.click('#startBtn');
  check(await visible(page, '#plusBtn') && await visible(page, '#missBtn') && !(await visible(page, '.pplus')), 'back to innings: the dock again');
  await page.waitForTimeout(150);
  check(ctx.hits.some(h => /p=game-start\/target-\w+\/limit-\w+\/equal-\w+\/mode-innings&/.test(h)), 'event: game-start with mode-innings');
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}
for (const l of ['ar', 'de']) {
  section(`points only ${l}: keyboard`);
  const ctx = await newContext({ viewport: { width: 844, height: 390 } });
  const page = await openPage(ctx, l);
  await seedState(page, { cfg: { mode: 'points', names: ['', ''], target: [20, 20], limit: 0, equal: true, starter: 0 }, events: [], gameId: 'k', startedAt: Date.now(), history: [] });
  const white = await page.$eval('.panel:nth-child(1)', p => p.getBoundingClientRect().left);
  const yellow = await page.$eval('.panel:nth-child(2)', p => p.getBoundingClientRect().left);
  check(l === 'ar' ? white > yellow : white < yellow, `${l}: white on the start side`);
  await page.keyboard.press('ArrowRight');
  eq((await scores(page)).join(), l === 'ar' ? '1,0' : '0,1', `${l}: → scores for the panel on the right`);
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
  eq((await scores(page)).join(), l === 'ar' ? '1,2' : '2,1', `${l}: ← scores for the panel on the left`);
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 4l. No limit and End game ---------------- */
{
  section('no limit: target ∞, End game');
  const ctx = await newContext();
  await ctx.clock.install();
  await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'share', { configurable: true, value: async data => { window.__shared = data; } }));
  const page = await openPage(ctx, 'en');
  const d = D.en, ev = () => state(page).then(s => s.events.join(' '));
  const fields = () => page.evaluate(() => ['#hcRow', '#limitField', '#equalField'].map(s => !document.querySelector(s).closest('[hidden]')).join());
  const noLimit = '#targetChips button[data-v="0"]', pressed = sel => page.$eval(sel, b => b.getAttribute('aria-pressed'));
  const scoreParts = () => page.$$eval('.panel .of, .panel .left, .panel .progress', e => e.filter(x => x.getClientRects().length).length);
  const min = n => new Intl.NumberFormat('en', { style: 'unit', unit: 'minute', unitDisplay: 'short' }).format(n);
  // Setup: a "No limit" chip among the targets; what can't apply is hidden.
  eq(await text(page, noLimit), d.ui.noLimit, 'target chips: No limit');
  await page.click(noLimit);
  eq(await pressed(noLimit), 'true', 'No limit chosen');
  eq(await fields(), 'false,true,false', 'no limit: no handicap and no equal innings; the innings limit stays');
  await page.click('#targetChips button[data-v="20"]');
  eq(await fields(), 'true,true,true', 'a number again: handicap and equal innings are back');
  await page.click('#hcBtn');
  await page.click(noLimit);
  check(await pressed('#hcBtn') === 'false' && !(await visible(page, '#t0')), 'No limit turns the handicap off');
  await page.click('#modeChips button[data-v="points"]');
  eq(await fields(), 'false,false,false', 'points only + no limit: no handicap, no innings fields');
  eq(await pressed(noLimit), 'true', 'points only: No limit there too');
  await page.click('#modeChips button[data-v="innings"]');

  // With innings: the game goes on past any score.
  await startGame(page, { names: ['Ann', 'Bob'], limit: 0, starter: 0 });
  eq(JSON.stringify((await state(page)).cfg.target), '[0,0]', 'no limit saved as target 0');
  eq(await text(page, '#metaChip'), `${d.ui.targetChip} ∞`, 'top bar: "Target ∞"');
  eq(await scoreParts(), 0, 'no "/target", "to go" or progress bar');
  await plus(page, 30);
  check(!(await visible(page, '#overOv')), 'past any usual target: the game goes on');
  await page.click('#missBtn');
  await plus(page, 2);                                       // Bob 2
  await page.clock.fastForward('00:40:00');
  // End game: cancelled, then confirmed.
  await page.click('#menuBtn');
  eq(await text(page, '#endBtn'), d.js.endGame, 'End game in the settings during a game');
  page.dismissNext = true;
  await page.click('#endBtn');
  eq(page.dialogs.at(-1), d.js.confirmEnd, 'End game asks first');
  check(await visible(page, '#setupOv') && !(await visible(page, '#overOv')), 'cancelled: the settings stay open');
  eq(await ev(), [...'+'.repeat(30), 'x', '+', '+'].join(' '), 'cancelled: nothing added');
  await page.click('#endBtn');
  check(!(await visible(page, '#setupOv')) && await visible(page, '#overOv'), 'confirmed: the summary');
  eq((await ev()).split(' ').at(-1), 'e', "an 'e' at the end of the log");
  eq(await text(page, '#overTitle'), tr('en', 'wins', { name: 'Ann' }), 'the higher score wins');
  eq(await text(page, '#overScore'), '30 – 2', 'final score');
  eq(await text(page, '#overSub'), `${tr('en', 'innings', { n: 1 })} · ${min(40)}`, 'innings and duration');
  eq(await page.$$eval('#overStats tbody tr', e => e.length), 4, 'summary: points, innings, average and high run');
  const h1 = (await state(page)).history;
  check(h1.length === 1 && h1[0].winner === 0 && JSON.stringify(h1[0].target) === '[0,0]' && h1[0].mode === 'innings', 'history: the game', JSON.stringify(h1));
  await page.click('#shareBtn');
  eq(await page.evaluate(() => window.__shared && window.__shared.text), [`Ann 30 – 2 Bob · ${tr('en', 'innings', { n: 1 })} · ${min(40)}`,
    `${d.js.rowAvg} 30.000 – 2.000 · ${d.js.rowHigh} 30 – 2`, 'Ann: 30', 'Bob: 2', 'caromscoreboard.com/'].join('\n'), 'shared text');
  // Undo takes the end back.
  await page.click('#overUndoBtn');
  check(!(await visible(page, '#overOv')), 'undo after End game: back to the game');
  check(!(await ev()).split(' ').includes('e'), "the 'e' is gone");
  eq((await state(page)).history.length, 0, 'and the game left the history');
  check(!(await page.$eval('#toast', e => e.classList.contains('show'))), 'no undo toast for End game');
  await plus(page, 1);
  eq((await scores(page)).join(), '30,3', 'the game goes on');
  await page.click('#menuBtn');
  await page.click('#endBtn');
  check(await visible(page, '#overOv'), 'ended again');
  // Rematch keeps no limit.
  await page.click('#rematchBtn');
  eq(`${JSON.stringify((await state(page)).cfg.target)} ${await text(page, '#metaVal')}`, '[0,0] ∞', 'rematch: no limit again');
  await page.click('#menuBtn');
  eq(await pressed(noLimit), 'true', 'the setup remembers No limit');
  check(!(await visible(page, '#endBtn')), 'no End game before the first point');
  await page.click('#setupX');
  // The same score at the end: a tie.
  await plus(page, 3); await page.click('#missBtn');         // Bob broke the rematch: 3
  await plus(page, 3);                                       // Ann 3
  await page.click('#menuBtn');
  await page.click('#endBtn');
  eq(await text(page, '#overTitle'), tr('en', 'tie'), 'equal score: a tie');
  eq((await state(page)).history.at(-1).winner, -1, 'history: a tie');

  // No limit with an innings limit: the limit still ends the game, the one with more points wins.
  await page.click('#overNewBtn');
  eq(await pressed(noLimit), 'true', 'new game: still no limit');
  await page.fill('#limitIn', '2');
  await page.click('#starterChips button[data-v="0"]');
  await page.click('#startBtn');
  eq(await text(page, '#innVal'), '1/2', 'inning chip with the limit');
  await plus(page, 5); await page.click('#missBtn');         // Ann 5
  await plus(page, 3); await page.click('#missBtn');         // Bob 3
  await plus(page, 2); await page.click('#missBtn');         // Ann 7, inning 2 of 2
  eq(await text(page, '#banner'), tr('en', 'bannerLimit', { limit: 2 }), 'last-inning banner');
  await plus(page, 6);                                       // Bob 9
  check(!(await visible(page, '#overOv')), 'no target: points never end it');
  await page.click('#missBtn');
  check(await visible(page, '#overOv'), 'the innings limit ends it');
  eq(await text(page, '#overTitle'), tr('en', 'wins', { name: 'Bob' }), 'more points wins');

  // Mid-game, a number → no limit is always possible, even in the opponent's last inning (equal innings).
  await page.click('#overNewBtn');
  await page.click('#targetChips button[data-v="10"]');
  await page.click('#limitChips button[data-v="0"]');
  await page.click('#equalChips button[data-v="1"]');
  await page.click('#starterChips button[data-v="0"]');
  await page.click('#startBtn');
  await plus(page, 10);                                      // Ann 10: last inning for Bob
  await plus(page, 2);                                       // Bob 2
  check(await visible(page, '#banner'), "Bob's last inning");
  await page.click('#menuBtn');
  await page.click(noLimit);
  eq(await fields(), 'false,true,false', 'mid-game: no limit hides the handicap and equal innings');
  await page.click('#applyBtn');
  check(!(await visible(page, '#setupOv')), 'switching to no limit is allowed');
  eq(await text(page, '#toast'), tr('en', 'saved'), 'toast: saved');
  const sw = await state(page);
  eq(`${JSON.stringify(sw.cfg.target)} ${sw.events.join('')}`, `[0,0] ${'+'.repeat(10)}x++`, 'the inning that ended by itself is kept as a miss');
  eq(`${(await scores(page)).join()} ${await activeIndex(page)} ${await text(page, '.panel:nth-child(2) .run')}`, '10,2 1 2', 'score, player at the table and run unchanged');
  check(!(await visible(page, '#banner')), 'no last inning any more');
  await page.click('#missBtn');
  await plus(page, 5);
  eq(`${(await scores(page)).join()} ${await visible(page, '#overOv')}`, '15,2 false', 'the game goes on past the old target');
  // No limit → a number: the usual "too low" check.
  await page.click('#menuBtn');
  await page.click('#targetChips button[data-v="10"]');
  eq(await fields(), 'true,true,true', 'a number again: handicap and equal innings shown');
  await page.click('#applyBtn');
  check(await visible(page, '#targetField #cfgErr'), 'a target below the score: refused');
  eq(JSON.stringify((await state(page)).cfg.target), '[0,0]', 'nothing saved');
  await page.click('#targetChips button[data-v="20"]');
  await page.click('#applyBtn');
  check(!(await visible(page, '#setupOv')), 'a target above the score: saved');
  eq(`${await text(page, '#metaVal')} ${await text(page, '.panel:nth-child(1) .of')}`, '20 /20', 'the target is back on the board');
  eq(await scoreParts(), 6, '"/target", "to go" and the progress bars are back');

  // Points only with no limit: only End game finishes it.
  await page.click('#menuBtn');
  await page.click('#endBtn');
  await page.click('#overNewBtn');
  await page.click('#modeChips button[data-v="points"]');
  await page.click(noLimit);
  await page.click('#startBtn');
  eq(await text(page, '#metaVal'), '∞', 'points only: ∞ in the top bar');
  for (let i = 0; i < 25; i++) await page.keyboard.press('1');
  for (let i = 0; i < 27; i++) await page.click('.panel:nth-child(2) .pplus');
  eq(`${(await scores(page)).join()} ${await visible(page, '#overOv')}`, '25,27 false', 'points only, no limit: no end at any score');
  eq(await scoreParts(), 0, 'points only: no "/target", "to go" or progress bar');
  await page.click('#menuBtn');
  await page.click('#targetChips button[data-v="20"]');
  await page.click('#applyBtn');
  check(await visible(page, '#targetField #cfgErr'), 'points only: a target below the score is refused');
  await page.click('#targetChips button[data-v="30"]');
  await page.click('#applyBtn');
  eq(await text(page, '#metaVal'), '30', 'points only: a target above the score is saved');
  await page.click('#menuBtn');
  await page.click(noLimit);
  await page.click('#applyBtn');
  eq(await text(page, '#metaVal'), '∞', 'points only: back to no limit');
  await page.click('#menuBtn');
  await page.click('#endBtn');
  eq(await text(page, '#overTitle'), tr('en', 'wins', { name: 'Bob' }), 'points only: End game, the higher score wins');
  eq(await text(page, '#overSub'), d.ui.modePoints, 'summary: points only, no innings');
  eq(await page.$$eval('#overStats tbody tr th', e => e.map(x => x.textContent).join()), d.js.rowPoints, 'summary table: points only');
  await page.click('#shareBtn');
  eq(await page.evaluate(() => window.__shared && window.__shared.text), 'Ann 25 – 27 Bob\ncaromscoreboard.com/', 'points only: shared text');
  const hp = (await state(page)).history.at(-1);
  check(hp.mode === 'points' && hp.winner === 1 && JSON.stringify(hp.target) === '[0,0]', 'history: points only, no limit', JSON.stringify(hp));
  await page.click('#rematchBtn');
  const rs = await state(page);
  eq(`${rs.cfg.mode} ${JSON.stringify(rs.cfg.target)}`, 'points [0,0]', 'rematch: points only, no limit');

  // Bigger digits without "/target" and "to go".
  const size = target => seedState(page, { cfg: { names: ['Ann', 'Bob'], target, limit: 0, equal: true, starter: 0 }, events: [...'+'.repeat(15)], gameId: 'fs', startedAt: Date.now(), history: [] })
    .then(() => page.$eval('.panel:nth-child(1) .big', b => parseFloat(getComputedStyle(b).fontSize)));
  const [withTarget, without] = [await size([20, 20]), await size([0, 0])];
  check(without > withTarget, 'no limit: bigger digits', `${without} vs ${withTarget} px`);

  await page.waitForTimeout(150);
  const hits = ctx.hits.filter(h => h.includes('&e=true'));
  for (const [re, what] of [[/p=game-start\/target-none\/limit-none\/equal-on\/mode-innings&/, 'game-start with target-none'],
    [/p=game-start\/target-none\/limit-custom\/equal-on\/mode-innings&/, 'game-start with target-none and an innings limit'],
    [/p=game-start\/target-none\/mode-points&/, 'points only: game-start with target-none'],
    [/p=game-end\/innings-1-10\/minutes-30-44\/win\/ended&/, 'game-end of a game ended by hand: …/ended'],
    [/p=game-end\/innings-1-10\/minutes-0-9\/tie\/ended&/, 'a tie ended by hand'],
    [/p=game-end\/innings-1-10\/minutes-0-9\/win&/, 'the innings limit: no /ended'],
    [/p=game-end\/mode-points\/minutes-0-9\/win\/ended&/, 'points only ended by hand']]) check(hits.some(h => re.test(h)), `event: ${what}`, hits.join(' '));
  check(!hits.some(h => h.includes('Ann') || h.includes('Bob')), 'no names sent');
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}
for (const l of FLOW_LANGS) {
  section(`no limit and End game ${l}`);
  const d = D[l];
  const ctx = await newContext();
  const page = await openPage(ctx, l);
  eq(await text(page, '#targetChips button[data-v="0"]'), strip(d.ui.noLimit), 'No limit chip');
  await page.click('#targetChips button[data-v="0"]');
  check(!(await visible(page, '#equalField')) && !(await visible(page, '#hcBtn')) && await visible(page, '#limitField'), 'no limit: no equal innings, no handicap');
  await startGame(page, { names: ['Ana', 'Bea'], starter: 0 });
  eq(await text(page, '#metaChip'), strip(`${d.ui.targetChip} ∞`), 'top bar: target ∞');
  await plus(page, 3); await page.click('#missBtn'); await plus(page, 2);
  const bp = await barProblems(page);
  check(!bp.length, 'top bar fits', bp.join('; '));
  await page.click('#menuBtn');
  eq(await text(page, '#endBtn'), strip(d.js.endGame), 'End game label');
  await page.$eval('#endBtn', b => b.scrollIntoView({ block: 'center' }));
  const sp = [...await layoutProblems(page), ...await sheetProblems(page)];
  check(!sp.length, 'settings with End game fit 360 px', sp.join('; '));
  await shot(page, `${l}-flow-end-game`, { quiet: true });
  await page.click('#endBtn');
  eq(strip(page.dialogs.at(-1)), strip(d.js.confirmEnd), 'confirmation text');
  check(await visible(page, '#overOv'), 'game over');
  eq(await text(page, '#overTitle'), strip(tr(l, 'wins', { name: 'Ana' })), 'the higher score wins');
  eq(await text(page, '#overScore'), '3 – 2', 'final score');
  await shot(page, `${l}-flow-ended`, { quiet: true });
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 4m. Spanish phone: sheets and no limit ---------------- */
for (const [w, h] of [[390, 844], [412, 780]]) {
  section(`es ${w}×${h}: full-screen sheets, no limit, End game`);
  const ctx = await newContext({ viewport: { width: w, height: h } });
  const page = await openPage(ctx, 'es');
  const tag = `review-es-${w}x${h}`;
  const fits = async what => { const p = [...await sheetProblems(page), ...await layoutProblems(page)]; check(!p.length, `${what}: full screen, fits`, p.join('; ')); };
  const toEnd = () => page.$eval('#endBtn', b => b.scrollIntoView({ block: 'center' }));
  await fits('setup sheet');
  await shot(page, `${tag}-1-setup`, { quiet: true });
  await page.click('#modeChips button[data-v="points"]');
  await page.click('#targetChips button[data-v="0"]');
  await shot(page, `${tag}-2-setup-points-no-limit`, { quiet: true });
  await startGame(page, { names: ['Ana', 'Bea'] });
  for (const p of [0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 1]) await page.click(`.panel:nth-child(${p + 1}) .pplus`);
  const pp = [...await hitProblems(page, POINTS_CONTROLS), ...await sizeProblems(page)];
  check(!pp.length, 'points only, no limit: controls free', pp.join('; '));
  await shot(page, `${tag}-3-points-no-limit`, { quiet: true });
  await page.click('#menuBtn');
  await toEnd();
  await fits('settings with End game');
  await shot(page, `${tag}-4-menu-end-game-points`, { quiet: true });
  await page.click('#endBtn');
  await fits('game-over sheet');
  await shot(page, `${tag}-5-ended-points`, { quiet: true });
  await page.click('#overNewBtn');
  await page.click('#modeChips button[data-v="innings"]');
  await page.click('#startBtn');
  await plus(page, 23); await page.click('#missBtn'); await plus(page, 17); await page.click('#missBtn'); await plus(page, 4);
  const ip = await hitProblems(page);
  check(!ip.length, 'with innings, no limit: controls free', ip.join('; '));
  await shot(page, `${tag}-6-innings-no-limit`, { quiet: true });
  await page.click('#menuBtn');
  await toEnd();
  await fits('settings with End game');
  await shot(page, `${tag}-7-menu-end-game-innings`, { quiet: true });
  await page.click('#endBtn');
  await fits('game-over sheet');
  await shot(page, `${tag}-8-ended-innings`, { quiet: true });
  check(!page.errors.length, 'no console errors', page.errors.join(' | '));
  await ctx.close();
}

/* ---------------- 5. Root redirect ---------------- */
section('root redirect');
async function landing(languages, { stored, path: p = '/', userAgent } = {}) {
  const ctx = await newContext({ languages, ...(userAgent ? { userAgent } : {}) });
  if (stored) await ctx.addInitScript(s => { try { if (!localStorage.getItem('carom.lang')) localStorage.setItem('carom.lang', s); } catch {} }, stored);
  const page = await ctx.newPage();
  await page.goto(BASE + p);
  await page.waitForLoadState('load');
  await page.waitForTimeout(150);
  const where = page.url().slice(BASE.length);
  const hits = [...ctx.hits];
  await ctx.close();
  return { where, hits };
}
const cases = [
  [['es-ES', 'es'], {}, '/es/'],
  [['en-GB', 'es'], {}, '/'],
  [['zh-TW', 'ja-JP'], {}, '/ja/'],
  [['zh-CN'], {}, '/zh/'],
  [['zh-Hans-SG'], {}, '/zh/'],
  [['pt-BR'], {}, '/pt/'],
  [['sv-SE', 'de-AT'], {}, '/de/'],
  [['sv-SE'], {}, '/'],
  [['ar-EG'], {}, '/ar/'],
  [['es-ES'], { stored: 'en' }, '/'],
  [['en-US'], { stored: 'fr' }, '/fr/'],
  [['es-ES'], { path: '/fr/' }, '/fr/'],
  [['ko-KR'], { path: '/?utm_source=test' }, '/ko/?utm_source=test'],
];
for (const [langs, opts, expected] of cases) {
  const { where } = await landing(langs, opts);
  eq(where, expected, `${langs.join(',')}${opts.stored ? ` (picked ${opts.stored})` : ''} ${opts.path || '/'} → ${expected}`);
}
for (const ua of [
  'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
  'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36 Chrome-Lighthouse',
]) {
  const { where } = await landing(['es-ES', 'es'], { userAgent: ua });
  eq(where, '/', `crawler stays on the English page: ${ua.match(/Googlebot|bingbot|Lighthouse/)[0]}`);
}
{
  // A plain link to / from another page of the site (e.g. opened in a new tab) is a choice: no redirect.
  const ctx = await newContext({ languages: ['es-ES'] });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/es/`);
  await page.evaluate(() => { const a = document.createElement('a'); a.href = '/'; document.body.append(a); a.click(); });
  await page.waitForURL(`${BASE}/`);
  await page.waitForLoadState('load');
  await page.waitForTimeout(150);
  eq(page.url().slice(BASE.length), '/', 'link from /es/ to / is not bounced back to /es/');
  await ctx.close();
}
{
  // count.js is requested only after the load event, never during the first render.
  const ctx = await newContext();
  await ctx.addInitScript(() => {
    const has = () => !!document.querySelector('script[data-goatcounter]');
    document.addEventListener('DOMContentLoaded', () => { window.__gcAtDCL = has(); });
    window.addEventListener('load', () => { window.__gcBeforeLoad = has(); });
  });
  const page = await openPage(ctx, 'de');
  await page.waitForTimeout(150);
  const at = await page.evaluate(() => [window.__gcAtDCL, window.__gcBeforeLoad, !!document.querySelector('script[data-goatcounter]')]);
  eq(at.join(), 'false,false,true', 'analytics script added only after the load event');
  check(ctx.hits.some(h => !h.includes('&e=true') && h.includes('p=/de/')), 'page view still counted');
  await ctx.close();
}
{
  const { hits } = await landing(['es-ES']);
  check(hits.length === 1 && hits[0].includes('p=/es/'), 'redirect counts one page view (the target page)', hits.join(' '));
}

/* ---------------- 6. Analytics blocked ---------------- */
{
  section('analytics blocked');
  const ctx = await newContext({ analytics: 'blocked' });
  const page = await openPage(ctx, 'fr');
  await startGame(page, { names: ['Luc', 'Zoé'], target: 10 });
  await plus(page, 10);
  await page.click('#plusBtn');
  await page.click('#missBtn');
  check(await visible(page, '#overOv'), 'game plays to the end without count.js');
  await page.click('#rematchBtn');
  const unexpected = page.errors.filter(e => !/Failed to load resource|ERR_BLOCKED_BY_CLIENT/.test(e));
  check(!unexpected.length, 'no script errors', unexpected.join(' | '));
  check(!ctx.hits.length, 'nothing sent');
  await ctx.close();
}

/* ---------------- 7. Service worker and offline ---------------- */
{
  section('offline');
  // A server of its own, stopped halfway: the pages must then come from the service worker.
  const own = createServer(DIST);
  await new Promise(r => own.listen(0, '127.0.0.1', r));
  const OWN = `http://127.0.0.1:${own.address().port}`;
  const ctx = await newContext({ analytics: 'blocked' });
  const page = await openPage(ctx, 'en', { url: `${OWN}/` });
  const cacheName = read('sw.js').match(/const CACHE = '([^']+)'/)[1];
  await page.evaluate(() => navigator.serviceWorker.ready);
  const cached = await page.evaluate(async c => (await (await caches.open(c)).keys()).map(r => new URL(r.url).pathname), cacheName);
  check(LANGS.every(l => cached.includes(`/${dirOf(l)}`)), 'every language page cached', cached.join(' '));
  check(cached.includes('/icons/icon-192.png') && cached.includes('/de/manifest.webmanifest'), 'icons and manifests cached');
  await page.reload();                                       // now controlled by the service worker
  await startGame(page, { names: ['Ann', 'Bob'] });
  await plus(page, 4);
  own.closeAllConnections();
  await new Promise(r => own.close(r));
  await ctx.setOffline(true);
  await page.goto(`${OWN}/de/`);
  eq(await page.evaluate(() => document.documentElement.lang), 'de', 'German page opens with the server gone');
  eq((await scores(page)).join(), '4,0', 'game still there offline');
  await page.reload();
  eq((await scores(page)).join(), '4,0', 'reload works offline');
  await ctx.close();
}

/* ---------------- 8. HTTP details ---------------- */
{
  section('http');
  const r404 = await fetch(`${BASE}/no-such-page`);
  eq(r404.status, 404, 'unknown path → 404');
  check((await r404.text()).includes(D.es.notFound.title), '404 page is the multilingual one');
  const redir = await fetch(`${BASE}/es`, { redirect: 'manual' });
  eq(redir.headers.get('location'), '/es/', '/es → /es/');
}

await browser.close();
server.close();
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log('\nFailures:\n  ' + failures.join('\n  '));
  process.exit(1);
}
