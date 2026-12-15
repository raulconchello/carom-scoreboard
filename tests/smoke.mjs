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
  page.on('dialog', d => d.accept());
  await page.goto(url || `${BASE}/${dirOf(l)}`);
  await page.waitForLoadState('load');
  return page;
}
const text = (page, sel) => page.locator(sel).first().textContent().then(strip);
const visible = (page, sel) => page.locator(sel).first().isVisible();
async function shot(page, name, opts = {}) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), ...opts });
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
const plus = (page, n = 1) => (async () => { for (let i = 0; i < n; i++) await page.click('.panel.active .plus'); })();
const scores = page => page.$$eval('.panel .num', els => els.map(e => +e.textContent));
const activeIndex = page => page.$$eval('.panel', els => els.findIndex(e => e.classList.contains('active')));
const state = page => page.evaluate(() => JSON.parse(localStorage.getItem('carambola.v1')));

/* ---------------- 2. Every language page ---------------- */
const LONG = ['Maximiliano Gutiér', 'Wolfgang Schmidtke'];   // 18 characters, the input maximum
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
  const bar1 = await barProblems(page);
  check(!bar1.length, 'top bar fits inside its padding at 360 px (new game)', bar1.join('; '));
  const problems1 = await layoutProblems(page);
  check(!problems1.length, 'setup sheet fits 360 px', problems1.join('; '));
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

  // Names are required and must differ.
  await page.click('#startBtn');
  eq(await text(page, '#nameErr'), t('errBoth'), 'both names required');
  check(await page.$eval('#n0', e => e.classList.contains('bad')) && await page.$eval('#n1', e => e.classList.contains('bad')), 'both inputs flagged');
  await page.fill('#n0', A);
  await page.click('#startBtn');
  eq(await text(page, '#nameErr'), t('errOne'), 'second name required');
  await page.fill('#n1', A.toUpperCase());
  await page.click('#startBtn');
  eq(await text(page, '#nameErr'), t('errSame'), 'names must differ');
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
    const plusFirst = await page.$eval('.panel.active .plus span', s => {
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
  const page = await openPage(ctx, 'en');
  await startGame(page, { names: ['Ann', 'Bob'], target: 10, limit: 25, equal: false });
  // 24 full rounds of misses, then the last one.
  for (let i = 0; i < 48; i++) await page.click('#missBtn');
  eq(await text(page, '#innVal'), '25/25', 'inning chip shows the limit');
  eq(await text(page, '#banner'), tr('en', 'bannerLimit', { limit: 25 }), 'last-inning banner');
  eq(await text(page, '#missBtn'), strip(tr('en', 'missBtn').replace('{name}', 'Bob')), 'miss button: the opponent still plays');
  await plus(page, 2);
  await page.click('#missBtn');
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
  await page.click('.panel.active .plus');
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
