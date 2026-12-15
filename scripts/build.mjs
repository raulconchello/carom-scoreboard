#!/usr/bin/env node
// Builds the static site into dist/ with no dependencies (Node 20+):
//   one page per language (English at the root, the others in /<code>/), a web app
//   manifest per language, service worker, sitemap.xml, robots.txt, 404.html and CNAME.
// It also checks the dictionaries in src/i18n/ and stops on any missing or extra key,
// empty string, wrong placeholder or missing plural form, so no text can silently
// fall back to another language.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const OUT = process.env.OUT_DIR ? path.resolve(process.env.OUT_DIR) : path.join(ROOT, 'dist');   // OUT_DIR: build elsewhere

const site = JSON.parse(fs.readFileSync(path.join(SRC, 'site.json'), 'utf8'));
const SITE_URL = site.url.replace(/\/+$/, '');
const LANGS = site.languages;
const DEFAULT = site.defaultLanguage;
const dicts = Object.fromEntries(LANGS.map(l => [l, JSON.parse(fs.readFileSync(path.join(SRC, 'i18n', `${l}.json`), 'utf8'))]));
const template = fs.readFileSync(path.join(SRC, 'template.html'), 'utf8');

/* ---------------- Helpers ---------------- */
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const scriptJson = v => JSON.stringify(v).replace(/</g, '\\u003c');
const dirOf = l => (l === DEFAULT ? '' : `${l}/`);                    // folder inside dist/
const urlOf = l => `${SITE_URL}/${dirOf(l)}`;                          // absolute, canonical URL
const rootOf = l => (l === DEFAULT ? './' : '../');                    // relative path to the site root
const hrefFrom = (from, to) => rootOf(from) + dirOf(to);              // relative link between language pages
const hreflang = l => dicts[l].meta.hreflang;
const write = (rel, data) => {
  const f = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, data);
};
// Date of the last commit (YYYY-MM-DD), optionally only of commits touching `paths`.
const gitDate = (paths = []) => {
  try { return execFileSync('git', ['log', '-1', '--format=%cs', '--', ...paths], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; }
  catch { return null; }
};
const lastmod = gitDate() || new Date().toISOString().slice(0, 10);
// Sitemap <lastmod> of a page: the last commit that changed what that page is built from
// (a README or test commit doesn't count). In a shallow clone this is simply the last commit.
const PAGE_SOURCES = ['src/template.html', 'src/site.json', 'scripts/build.mjs'];
const lastmodOf = l => gitDate([...PAGE_SOURCES, `src/i18n/${l}.json`]) || lastmod;

/* ---------------- Dictionary checks ---------------- */
const CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'];
const isPlural = v => v && typeof v === 'object' && !Array.isArray(v) && 'other' in v && Object.keys(v).every(k => CATEGORIES.includes(k));
const holes = s => new Set([...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]));
const sameSet = (a, b) => a.size === b.size && [...a].every(x => b.has(x));
const errors = [];
const warnings = [];

function compare(ref, val, where, lang) {
  const err = msg => errors.push(`${lang}: ${where}: ${msg}`);
  if (typeof ref === 'string') {
    if (typeof val !== 'string' || !val.trim()) return err('missing or empty');
    if (!sameSet(holes(ref), holes(val))) err(`placeholders ${[...holes(val)]} should be ${[...holes(ref)]}`);
  } else if (isPlural(ref)) {
    if (!isPlural(val)) return err('should be a plural object');
    const need = new Intl.PluralRules(dicts[lang].meta.locale).resolvedOptions().pluralCategories;
    const have = Object.keys(val);
    for (const c of need) if (!have.includes(c)) err(`missing plural form "${c}"`);
    for (const c of have) if (!need.includes(c)) err(`plural form "${c}" is not used by ${dicts[lang].meta.locale}`);
    const allowed = new Set(Object.values(ref).flatMap(s => [...holes(s)]));
    for (const [c, s] of Object.entries(val)) {
      if (typeof s !== 'string' || !s.trim()) err(`plural form "${c}" is empty`);
      else for (const h of holes(s)) if (!allowed.has(h)) err(`unknown placeholder {${h}} in "${c}"`);
    }
    if (typeof val.other === 'string' && !sameSet(holes(ref.other), holes(val.other))) err('"other" must use the same placeholders as en');
  } else if (Array.isArray(ref)) {
    if (!Array.isArray(val) || val.length !== ref.length) return err(`should be a list of ${ref.length}`);
    ref.forEach((r, i) => compare(r, val[i], `${where}[${i}]`, lang));
  } else if (ref && typeof ref === 'object') {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return err('should be an object');
    for (const k of Object.keys(ref)) {
      if (!(k in val)) err(`missing key "${k}"`);
      else compare(ref[k], val[k], where ? `${where}.${k}` : k, lang);
    }
    for (const k of Object.keys(val)) if (!(k in ref)) err(`unknown key "${k}"`);
  }
}

const en = dicts[DEFAULT];
for (const l of LANGS) {
  const d = dicts[l];
  compare(en, d, '', l);
  if (errors.length) continue;
  if (d.meta.code !== l) errors.push(`${l}: meta.code should be "${l}"`);
  if (!['ltr', 'rtl'].includes(d.meta.dir)) errors.push(`${l}: meta.dir must be ltr or rtl`);
  try { new Intl.PluralRules(d.meta.locale); new Intl.NumberFormat(d.meta.numLocale); }
  catch (e) { errors.push(`${l}: bad locale: ${e.message}`); }
  // The how-to text quotes the button labels: keep them in sync with the real buttons.
  if (!d.about.how[1].includes(`+1 ${d.js.plusSmall}`)) errors.push(`${l}: about.how[1] should quote the button "+1 ${d.js.plusSmall}"`);
  const missWord = d.js.missBtn.split(' · ')[0];
  if (!d.about.how[2].includes(missWord)) errors.push(`${l}: about.how[2] should quote the miss button "${missWord}"`);
  if (!d.ui.privacy.includes('GoatCounter')) errors.push(`${l}: ui.privacy must name GoatCounter`);
  if (!d.ui.reportBug.includes('GitHub')) errors.push(`${l}: ui.reportBug must name GitHub`);
  if ([...d.seo.title].length > 70) warnings.push(`${l}: seo.title is ${[...d.seo.title].length} characters (search results show ~60)`);
  if ([...d.seo.description].length > 175) warnings.push(`${l}: seo.description is ${[...d.seo.description].length} characters (~160 shown)`);
  // SEO and sharing checks: warnings only, so a dictionary being edited never breaks the build.
  try { if (Intl.getCanonicalLocales(d.meta.hreflang)[0] !== d.meta.hreflang) warnings.push(`${l}: meta.hreflang "${d.meta.hreflang}" is not a canonical language tag`); }
  catch { warnings.push(`${l}: meta.hreflang "${d.meta.hreflang}" is not a valid language tag`); }
  if (!/^[a-z]{2,3}_[A-Z]{2}$/.test(d.meta.ogLocale)) warnings.push(`${l}: meta.ogLocale "${d.meta.ogLocale}" should look like ll_CC`);
  if (!d.js.gameOverBtn.includes(' · ')) warnings.push(`${l}: js.gameOverBtn should be "<game over> · <see the result>" (the last-inning miss button shows its first part)`);
  for (const k of ['title', 'description']) {
    const twin = LANGS.find(x => x !== l && LANGS.indexOf(x) < LANGS.indexOf(l) && dicts[x].seo[k] === d.seo[k]);
    if (twin) warnings.push(`${l}: seo.${k} is the same as in ${twin} (every page needs its own)`);
  }
  if (d.seo.title === d.seo.description) warnings.push(`${l}: seo.title and seo.description are the same`);
  if (!fs.existsSync(path.join(SRC, 'static', 'og', `${l}.png`))) warnings.push(`${l}: src/static/og/${l}.png is missing (run \`npm run images\`); using the ${DEFAULT} image`);
}

// Every t('key') in the app must exist, and every runtime string must be used.
const appScript = template.slice(template.lastIndexOf('<script>'));
for (const [, k] of appScript.matchAll(/\bt\(\s*'(\w+)'/g)) if (!(k in en.js)) errors.push(`template: t('${k}') is not in en.js`);
for (const k of Object.keys(en.js)) if (!appScript.includes(`'${k}'`) && !template.includes(`{{js.${k}}}`)) warnings.push(`en.js.${k} is never used`);

if (errors.length) {
  console.error(`Translation errors (${errors.length}):\n  ` + errors.join('\n  '));
  process.exit(1);
}

// Right-to-left pages: keep "+1" and "−1" in left-to-right order (Unicode isolates),
// otherwise they show up as "1+" and "1−" inside Arabic text.
const isolateNumbers = v => typeof v === 'string' ? v.replace(/[+\u2212]\d+/g, '\u2066$&\u2069')
  : Array.isArray(v) ? v.map(isolateNumbers)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, isolateNumbers(x)])) : v;
for (const l of LANGS) if (dicts[l].meta.dir === 'rtl') for (const k of ['ui', 'js', 'about']) dicts[l][k] = isolateNumbers(dicts[l][k]);

/* ---------------- Page parts ---------------- */
// Social sharing image of each language (rendered by scripts/render-images.mjs), 1200×630.
const ogImage = l => {
  const file = [l, DEFAULT].map(x => `og/${x}.png`).find(f => fs.existsSync(path.join(SRC, 'static', f))) || `og/${DEFAULT}.png`;
  return `${SITE_URL}/${file}`;
};
const plain = s => String(s).replace(/[\u2066-\u2069]/g, '');    // no bidi isolates in metadata

// Structured data (schema.org JSON-LD): the site, the app itself and the page's FAQ, all in
// the page's language and matching the visible text. No ratings or reviews: there are none.
function jsonLd(l) {
  const d = dicts[l], a = d.about, url = urlOf(l);
  const site = { '@type': 'WebSite', '@id': `${urlOf(DEFAULT)}#website`, url: urlOf(DEFAULT), name: en.seo.appName, inLanguage: LANGS.map(hreflang) };
  const app = {
    '@type': 'WebApplication',
    '@id': `${url}#app`,
    name: d.seo.appName,
    ...(d.seo.appName === en.seo.appName ? {} : { alternateName: en.seo.appName }),
    url,
    description: d.seo.description,
    inLanguage: hreflang(l),
    applicationCategory: 'SportsApplication',
    operatingSystem: 'Any',
    browserRequirements: 'Requires JavaScript',
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
    image: ogImage(l),
    featureList: a.features.map(plain),
  };
  const page = {
    '@type': 'FAQPage',
    '@id': url,
    url,
    name: d.seo.title,
    description: d.seo.description,
    inLanguage: hreflang(l),
    isPartOf: { '@id': site['@id'] },
    about: { '@id': app['@id'] },
    primaryImageOfPage: { '@type': 'ImageObject', url: ogImage(l), width: 1200, height: 630 },
    mainEntity: a.faq.map(f => ({ '@type': 'Question', name: plain(f.q), acceptedAnswer: { '@type': 'Answer', text: plain(f.a) } })),
  };
  return { '@context': 'https://schema.org', '@graph': [site, app, page] };
}

function headTags(l) {
  const d = dicts[l], root = rootOf(l), img = ogImage(l);
  return [
    `<title>${esc(d.seo.title)}</title>`,
    `<meta name="description" content="${esc(d.seo.description)}">`,
    `<meta name="robots" content="max-image-preview:large">`,
    `<link rel="canonical" href="${urlOf(l)}">`,
    ...LANGS.map(x => `<link rel="alternate" hreflang="${hreflang(x)}" href="${urlOf(x)}">`),
    `<link rel="alternate" hreflang="x-default" href="${urlOf(DEFAULT)}">`,
    `<link rel="manifest" href="manifest.webmanifest">`,
    `<link rel="icon" href="${root}favicon.ico" sizes="32x32">`,
    `<link rel="icon" href="${root}icon.svg" type="image/svg+xml">`,
    `<link rel="apple-touch-icon" href="${root}apple-touch-icon.png">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${esc(d.seo.appName)}">`,
    `<meta property="og:title" content="${esc(d.seo.title)}">`,
    `<meta property="og:description" content="${esc(d.seo.description)}">`,
    `<meta property="og:url" content="${urlOf(l)}">`,
    `<meta property="og:locale" content="${d.meta.ogLocale}">`,
    ...LANGS.filter(x => x !== l).map(x => `<meta property="og:locale:alternate" content="${dicts[x].meta.ogLocale}">`),
    `<meta property="og:image" content="${img}">`,
    `<meta property="og:image:type" content="image/png">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="${esc(d.seo.imageAlt)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(d.seo.title)}">`,
    `<meta name="twitter:description" content="${esc(d.seo.description)}">`,
    `<meta name="twitter:image" content="${img}">`,
    `<meta name="twitter:image:alt" content="${esc(d.seo.imageAlt)}">`,
    `<script type="application/ld+json">${scriptJson(jsonLd(l))}</script>`,
  ].join('\n');
}

// Search engines and link-preview bots always get the page they asked for (the English one
// at /), like a visitor whose browser is set to English.
const BOT_UA = /bot\/|crawl|spider|slurp|google|bing|yandex|baidu|naver|yeti|daum|seznam|petal|lighthouse/i;

// Runs in <head> before anything is drawn. On the root page only: send the visitor to
// the language they picked before, or else to the first supported language in their
// browser settings. Never for crawlers, and never when the visitor came from another page
// of this site (they chose English on purpose, e.g. with a language link opened in a new tab).
// Then, once the page has loaded, GoatCounter's count.js (unless the page is redirecting).
function bootScript(l) {
  const map = Object.fromEntries(LANGS.map(x => [x, dirOf(x)]));
  const redirect = l !== DEFAULT ? '' : `
  try {
    var map = ${JSON.stringify(map)}, code = localStorage.getItem(${JSON.stringify('carom.lang')});
    if (${BOT_UA}.test(navigator.userAgent) || document.referrer.indexOf(location.origin + '/') === 0) code = ${JSON.stringify(DEFAULT)};
    if (!map.hasOwnProperty(code)) {
      code = null;
      var prefs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language];
      for (var i = 0; i < prefs.length && !code; i++) {
        var tag = String(prefs[i] || '').toLowerCase(), base = tag.split('-')[0];
        if (base === 'zh') code = /-(hant|tw|hk|mo)(-|$)/.test(tag) ? null : 'zh';   // only Simplified Chinese
        else if (map.hasOwnProperty(base)) code = base;
      }
    }
    if (code && code !== ${JSON.stringify(DEFAULT)}) { w.__langRedirect = true; location.replace(map[code] + location.search + location.hash); }
  } catch (e) {}`;
  // Analytics stays off the critical path: count.js is only requested after the load event.
  const gc = site.goatcounter ? `
  if (w.__langRedirect) return;
  w.__gcq = w.__gcq || [];
  function count() {
    var s = document.createElement('script');
    s.async = true;
    s.src = ${JSON.stringify(site.goatcounterScript)};
    s.setAttribute('data-goatcounter', ${JSON.stringify(site.goatcounter)});
    s.onload = function () { var q = w.__gcq; while (q.length) { try { w.goatcounter.count(q.shift()); } catch (e) {} } };
    document.head.appendChild(s);
  }
  if (document.readyState === 'complete') count(); else w.addEventListener('load', count);` : '';
  return `<script>\n(function () {\n  var w = window;${redirect}${gc}\n})();\n</script>`;
}

function langOptions(l) {
  return LANGS.map(x => `          <option value="${hrefFrom(l, x)}" data-lang="${x}" lang="${hreflang(x)}"${x === l ? ' selected' : ''}>${esc(dicts[x].meta.name)}</option>`).join('\n');
}

function aboutBlock(l) {
  const a = dicts[l].about;
  const links = LANGS.map(x => `<a href="${hrefFrom(l, x)}" hreflang="${hreflang(x)}" lang="${hreflang(x)}" data-lang="${x}"${x === l ? ' aria-current="page"' : ''}>${esc(dicts[x].meta.name)}</a>`);
  return `    <section class="about" aria-labelledby="aboutTitle">
      <h2 id="aboutTitle">${esc(a.title)}</h2>
      <p>${esc(a.intro)}</p>
      <h3>${esc(a.featuresTitle)}</h3>
      <ul>
${a.features.map(f => `        <li>${esc(f)}</li>`).join('\n')}
      </ul>
      <h3>${esc(a.howTitle)}</h3>
      <ol>
${a.how.map(f => `        <li>${esc(f)}</li>`).join('\n')}
      </ol>
      <div class="faq">
        <h2>${esc(a.faqTitle)}</h2>
${a.faq.map(f => `        <h3>${esc(f.q)}</h3>\n        <p>${esc(f.a)}</p>`).join('\n')}
      </div>
      <h2 class="langs-title">${esc(a.languagesTitle)}</h2>
      <nav class="langs" aria-label="${esc(a.languagesTitle)}">
        ${links.join('\n        ')}
      </nav>
    </section>`;
}

// "Found a bug? Report it on GitHub": the whole sentence is the link (descriptive link text).
const reportBugHtml = l => site.bugReportUrl
  ? `<a href="${esc(site.bugReportUrl)}" target="_blank" rel="noopener">${esc(dicts[l].ui.reportBug)}</a>`
  : '';

const privacyHtml = l => esc(dicts[l].ui.privacy)
  .replace('GoatCounter', '<a href="https://www.goatcounter.com/" target="_blank" rel="noopener">GoatCounter</a>');

function renderPage(l) {
  const d = dicts[l];
  const blocks = {
    head: headTags(l),
    boot: bootScript(l),
    langOptions: langOptions(l),
    privacy: privacyHtml(l),
    reportBug: reportBugHtml(l),
    about: aboutBlock(l),
    config: scriptJson({
      lang: l, hreflang: hreflang(l), locale: d.meta.locale, numLocale: d.meta.numLocale, dir: d.meta.dir,
      root: rootOf(l), analytics: !!site.goatcounter, t: d.js,
    }),
  };
  // {{{block}}} inserts generated HTML as is; {{path.to.key}} inserts an escaped string from the dictionary.
  const html = template.replace(/\{\{\{(\w+)\}\}\}|\{\{([\w.]+)\}\}/g, (m, block, k) => {
    if (block) {
      if (!(block in blocks)) throw new Error(`template: unknown block {{{${block}}}}`);
      return blocks[block];
    }
    if (k === 'lang') return hreflang(l);
    if (k === 'dir') return d.meta.dir;
    const v = k.split('.').reduce((o, p) => (o == null ? o : o[p]), d);
    if (typeof v !== 'string') throw new Error(`template: {{${k}}} is not a string in ${l}.json`);
    return esc(v);
  });
  if (/\{\{|\}\}/.test(html.replace(/<script[\s\S]*?<\/script>/g, ''))) throw new Error(`${l}: unresolved {{…}} in the page`);
  return html;
}

function manifest(l) {
  const d = dicts[l], root = rootOf(l);
  return JSON.stringify({
    id: `/${dirOf(l)}`,
    name: d.seo.appName,
    short_name: d.seo.shortName,
    description: d.seo.description,
    lang: hreflang(l),
    dir: d.meta.dir,
    start_url: './',
    scope: root,
    display: 'standalone',
    orientation: 'any',
    background_color: site.backgroundColor,
    theme_color: site.themeColor,
    categories: ['sports', 'utilities'],
    icons: [
      { src: `${root}icons/icon-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `${root}icons/icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: `${root}icons/icon-maskable-192.png`, sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: `${root}icons/icon-maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }, null, 2) + '\n';
}

function sitemap() {
  const alts = LANGS.map(x => `    <xhtml:link rel="alternate" hreflang="${hreflang(x)}" href="${urlOf(x)}"/>`)
    .concat(`    <xhtml:link rel="alternate" hreflang="x-default" href="${urlOf(DEFAULT)}"/>`).join('\n');
  const urls = LANGS.map(l => `  <url>\n    <loc>${urlOf(l)}</loc>\n    <lastmod>${lastmodOf(l)}</lastmod>\n${alts}\n  </url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls.join('\n')}
</urlset>
`;
}

function notFoundPage() {
  const items = LANGS.map(l => {
    const d = dicts[l];
    return `<li lang="${hreflang(l)}" dir="${d.meta.dir}"><a href="/${dirOf(l)}"><b>${esc(d.notFound.title)}</b><span>${esc(d.notFound.back)} →</span></a></li>`;
  });
  return `<!doctype html>
<html lang="${hreflang(DEFAULT)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="theme-color" content="${site.themeColor}">
<title>${esc(en.notFound.title)} · ${esc(en.seo.appName)}</title>
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<style>
:root{color-scheme:dark}
*{box-sizing:border-box;margin:0;padding:0}
body{background:#0a1216;color:#eef5f8;font:16px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:32px 16px}
main{max-width:520px;margin:0 auto}
.balls{display:flex;gap:6px;margin-bottom:14px}
.balls i{width:26px;height:26px;border-radius:50%;box-shadow:inset -3px -4px 6px rgb(0 0 0 / .35)}
h1{font-size:44px;letter-spacing:-.02em}
ul{list-style:none;display:grid;gap:8px;margin-top:18px}
a{display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px 12px;padding:12px 14px;border-radius:12px;background:#13232c;border:1px solid #223a46;color:inherit;text-decoration:none}
a span{color:#19a5dc;font-weight:600}
</style>
</head>
<body>
<main>
<div class="balls" aria-hidden="true"><i style="background:radial-gradient(circle at 35% 30%,#fff,#f3efe2 55%,#cbc3ad)"></i><i style="background:radial-gradient(circle at 35% 30%,#fff3b0,#f5c12e 55%,#c38c0c)"></i><i style="background:radial-gradient(circle at 35% 30%,#ffb19f,#e0412d 55%,#99220f)"></i></div>
<h1>404</h1>
<ul>
${items.join('\n')}
</ul>
</main>
</body>
</html>
`;
}

/* ---------------- Write dist/ ---------------- */
fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(path.join(SRC, 'static'), OUT, { recursive: true });
const staticFiles = fs.readdirSync(path.join(SRC, 'static'), { recursive: true, withFileTypes: true })
  .filter(e => e.isFile())
  .map(e => path.relative(path.join(SRC, 'static'), path.join(e.parentPath ?? e.path, e.name)).split(path.sep).join('/'));

for (const l of LANGS) {
  write(`${dirOf(l)}index.html`, renderPage(l));
  write(`${dirOf(l)}manifest.webmanifest`, manifest(l));
}
const precache = [
  ...LANGS.map(l => dirOf(l) || './'),
  ...LANGS.map(l => `${dirOf(l)}manifest.webmanifest`),
  ...staticFiles.filter(f => !/^og[/-]/.test(f)).sort(),
];
write('sw.js', fs.readFileSync(path.join(SRC, 'sw.js'), 'utf8').replace('/*@PRECACHE@*/[]', JSON.stringify(precache, null, 2)));
write('sitemap.xml', sitemap());
write('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
write('404.html', notFoundPage());
write('CNAME', new URL(SITE_URL).host + '\n');

for (const w of warnings) console.warn('warning: ' + w);
console.log(`Built ${LANGS.length} languages into ${path.relative(process.cwd(), OUT) || '.'}/ (lastmod ${lastmod})`);
