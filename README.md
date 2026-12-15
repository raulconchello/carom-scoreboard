# Carom Scoreboard

A free scoreboard for carom billiards (three-cushion, one-cushion, straight rail, balkline…),
built for the phone. It runs in the browser, needs no account or app store, and works offline.

**https://caromscoreboard.com** · available in 14 languages

The site is plain static HTML, CSS and JavaScript with no framework and no runtime dependencies.
The only third-party script is GoatCounter's `count.js`, for anonymous visit counts. A small Node
script with no dependencies builds one page per language from a single template.

## Features

- Two scoring modes, chosen in the settings: **with innings** (turns at the table, innings, runs
  and averages) or **points only** (no turns: each player has their own +1 button, and the first
  to reach their target wins).
- Asks for both players' names (white ball / yellow ball) and who breaks. Names are optional: an
  empty field becomes "Player 1" / "Player 2". Tap a name on the scoreboard to rename a player.
- Two equal player panels that never move or resize between innings, and a control dock that is
  always fully visible: a big **+1** for the player at the table (with the current run), an
  equally big **miss** to end the inning (a second tap within 600 ms is ignored), a small
  **undo**, and a **−1** correction for each player. The dock sits at the bottom (+1 and miss
  stacked on phones, side by side on short phones and wider screens), or in a column at the end
  side on landscape phones. The keyboard works too: Space or `+` for +1, Enter or `f` for a miss,
  Backspace or `z` to undo; in points only, `1` / `2` or ← / → give a point to player 1 / 2.
- Any target score or **no limit**, an optional handicap (a different target for each player), an
  optional innings limit, and equal innings: if the player who broke reaches their target, the
  opponent gets one last inning to tie (innings limit and equal innings only with innings;
  handicap and equal innings only with a target). With no limit the board shows "∞" and the
  game ends at the innings limit, or by hand.
- **End game** in the settings during a game: after a confirmation, the score as it is becomes the
  final result (higher score wins, an equal score is a tie; with a handicap, the larger share of
  one's own target). Undo takes it back.
- Innings, current run, high run and average for both players, plus the run of every inning.
- Settings can be changed during a game without restarting. A change that would rewrite what
  already happened (for example a target below the current score) is refused. Switching to no
  limit is always possible.
- The setup and game-over sheets fill the screen on phones, and are a centred card below the top
  bar on tablets and computers.
- Game summary with the game's duration, rematch (the other player breaks), a **Share** button
  for the result as plain text (where the browser can share), and a head-to-head record with
  each player's average over all their games against each other (games with innings only).
  Games between two default names are not kept in the history.
- Everything is saved in the browser's `localStorage`, so a reload never loses the game.
- Keeps the screen awake while scoring, can be installed to the home screen (web app manifest),
  and works offline through a service worker.
- Full right-to-left layout for Arabic. Numbers and dates follow each language's locale.

## Languages

| Code | Language | URL |
| --- | --- | --- |
| `en` | English (default, also `x-default`) | `/` |
| `es` | Español | `/es/` |
| `fr` | Français | `/fr/` |
| `nl` | Nederlands | `/nl/` |
| `de` | Deutsch | `/de/` |
| `it` | Italiano | `/it/` |
| `pt` | Português | `/pt/` |
| `tr` | Türkçe | `/tr/` |
| `ko` | 한국어 | `/ko/` |
| `vi` | Tiếng Việt | `/vi/` |
| `ja` | 日本語 | `/ja/` |
| `zh` | 简体中文 (`zh-Hans`) | `/zh/` |
| `el` | Ελληνικά | `/el/` |
| `ar` | العربية (right to left) | `/ar/` |

Each language page has its own title, description, canonical URL, `hreflang` links to all the
others, Open Graph/Twitter tags with its own sharing image (`/og/<lang>.png`), JSON-LD
(`WebSite`, `WebApplication` and `FAQPage`, no ratings) and an indexable about/how-to/FAQ
section in the setup sheet. The setup sheet has a language picker. Switching language keeps the
current game.

On the first visit to `/`, visitors whose browser prefers another supported language are sent to
that language's page. Once someone picks a language in the picker, that choice wins
(it is stored in `localStorage` under `carom.lang`). Crawlers (Googlebot, Bingbot, Lighthouse…)
and visitors who reach `/` through a link on the site itself are never redirected, so search
engines always see the English page at `/` and a language link opened in a new tab is never
bounced back.

## Project layout

```
src/
  template.html       the app: markup, CSS and JS, with {{placeholders}} for the build
  i18n/<lang>.json    one dictionary per language (UI, runtime strings, SEO and FAQ text)
  site.json           site URL, language list, GoatCounter endpoint, bug-report link, colours
  sw.js               service worker (the build fills in the precache list)
  static/             icons, favicon and og/<lang>.png, copied as they are
  images/og-image.html  template of the social sharing images
scripts/
  build.mjs           src/ → dist/ (no dependencies)
  serve.mjs           tiny static server for dist/ (127.0.0.1 by default)
  render-images.mjs   regenerates the icons and og/<lang>.png with headless Chromium
  playwright.mjs      finds Playwright for the two dev scripts above
tests/
  smoke.mjs           end-to-end smoke test of the built site
.github/workflows/pages.yml   build and deploy to GitHub Pages
```

## Build and run

Needs Node 20 or newer. There is nothing to install for the site itself.

```bash
node scripts/build.mjs          # writes dist/
node scripts/serve.mjs          # http://127.0.0.1:8080/ (options: --port 8091 --host 127.0.0.1)
```

The build checks every dictionary against `en.json`. It fails if a key is missing or extra, a
string is empty, a `{placeholder}` is missing, a plural form does not match the language's plural
rules, or the template uses a key that does not exist. No string falls back to another language.

`dist/` contains one `index.html` and `manifest.webmanifest` per language (English at the root,
the others in `/<lang>/`), plus `404.html`, `sitemap.xml` (with `xhtml:link` alternates),
`robots.txt`, `CNAME`, `sw.js`, the icons and the sharing images.

Keeping the screen awake and the offline cache only work over HTTPS (or on `localhost`/`127.0.0.1`).

## Tests

`tests/smoke.mjs` serves `dist/` on `127.0.0.1` and drives it with Playwright and Chromium,
mostly at a 360×780 phone viewport. It covers:

- the SEO tags, manifests, sitemap, robots.txt and 404 page of every language;
- a layout check on every page;
- full games in Spanish, English, Arabic and Korean, including the RTL checks;
- the scoreboard at 360×780, 412×780, 412×915, 390×664, 375×548, 360×640, 844×390, 780×360,
  820×1180 and 1280×800 in several languages: +1, miss and undo are never covered, the last-inning
  banner is always fully visible, nothing overflows sideways, the panels keep their size between
  innings, three-digit scores with no limit fit, and an open sheet either fills the screen or
  stays below the top bar;
- the same checks for points only (both +1 buttons, −1 and undo), and a full points-only game:
  winning, undo after the end, −1, rematch, history, handicap, the locked mode and the keyboard;
- no limit and End game in both modes (confirmation, winner or tie, undo, history, share, rematch,
  the innings limit, switching to and from no limit mid-game), in every language of the flow;
- settings changed mid-game, the sheets (close button, Escape, backdrop), the miss double-tap
  guard, the game duration (with a fake clock), handicap games, default names and renaming,
  the share button, the history averages, and saved games from older versions;
- the root redirect, analytics events (never containing player names), and the site working with
  analytics blocked and offline.

GoatCounter is never contacted: the script and endpoint are replaced with local fakes.

```bash
npm test            # = node scripts/build.mjs && node tests/smoke.mjs
```

Playwright is only a dev tool and is not in this repo. If it is not resolvable from the project,
point to an installed copy and, optionally, to a system Chromium:

```bash
PLAYWRIGHT_MODULE=/path/to/node_modules/playwright CHROMIUM_PATH=/usr/bin/chromium node tests/smoke.mjs
```

Other options: `SCREENSHOTS_DIR=/some/folder` saves screenshots of every language,
`FLOW_LANGS=es,en` picks which languages get the full game flow, and `LAYOUT_LANGS=en,ar` picks
which languages get the layout checks at every viewport (default `en,de,el,ar,ja`).

## Images

The icons (`icon.svg`, 192/512 PNG, maskable 192/512, `apple-touch-icon.png`, `favicon.ico`) and
one 1200×630 sharing image per language (`og/<lang>.png`) are committed in `src/static/`. The
sharing images are made from `src/images/og-image.html` and the strings of each dictionary
(`seo.appName`, `about.title`, the stat labels and the scoreboard words shown in the phone), so
regenerate them after changing those strings or the artwork:

```bash
npm run images                               # everything
node scripts/render-images.mjs og es,ar      # only the sharing images of some languages
```

The output only depends on the input files and the installed fonts: Noto Sans, Noto Sans Arabic
and Noto Sans CJK (KR, JP, SC). The script warns if a character has no glyph in them. The build
warns about a missing `og/<lang>.png` and uses the English one meanwhile.

## Adding a language

1. Copy `src/i18n/en.json` to `src/i18n/<code>.json` and translate every value. Fill in `meta`
   (`hreflang`, `locale`, `numLocale`, `dir`, `ogLocale`). Plural objects must use exactly the
   categories of `Intl.PluralRules(<locale>)`.
2. Add the code to `languages` in `src/site.json`.
3. Run `node scripts/build.mjs`. It lists anything missing.

## Deployment

`.github/workflows/pages.yml` builds `dist/` and deploys it to GitHub Pages on every push to `main`
(it can also be started by hand). It uses `actions/upload-pages-artifact` and
`actions/deploy-pages`. Set these once in the repository settings:

1. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
2. **Settings → Pages → Custom domain:** `caromscoreboard.com`, then turn on **Enforce HTTPS**.
   The build also writes `dist/CNAME`.
3. At the DNS provider, point the apex domain to GitHub Pages (`A`/`AAAA` records, or
   `ALIAS`/`ANAME`), and optionally `www` with a `CNAME` to `<user>.github.io`.

The site URL lives in `src/site.json` (`url`). Canonical links, `hreflang`, Open Graph, the
sitemap and `CNAME` all come from it.

## Analytics

The site uses [GoatCounter](https://www.goatcounter.com/), which is open source, sets no cookies
and stores no personal data. The endpoint is a single constant in `src/site.json`:

```json
"goatcounter": "https://caromscoreboard.goatcounter.com/count"
```

Set it to an empty string to turn analytics off (and update the `privacy` text in the
dictionaries). `count.js` is only requested after the page's load event, so it is never on the
critical path, and it is skipped on a page that is redirecting to another language. The app works the same if the script is
blocked or offline: events wait in a small queue and are dropped if the script never loads.

GoatCounter counts page views. The app also sends these custom events, made only from fixed
words and bucketed numbers:

| Event path | When |
| --- | --- |
| `game-start/target-{10…50\|custom\|handicap\|none}/limit-{none\|25…50\|custom}/equal-{on\|off}/mode-innings` | a game with innings starts |
| `game-start/target-{10…50\|custom\|handicap\|none}/mode-points` | a points-only game starts |
| `game-end/{innings-1-10\|…\|innings-76+\|mode-points}/minutes-{0-9\|…\|120+}/{win\|tie}[/ended]` | a game ends (once per game; `/ended`: with End game) |
| `rematch` | rematch from the game-over screen |
| `share` | Share tapped on the game-over screen |
| `language-switch/{from}-to-{to}` | language changed in the picker |
| `app-installed/{lang}` | the browser reports the app was installed |

Player names and any other text typed into the app are **never** sent.

## Privacy

There are no cookies and no accounts. Player names, scores and history stay in the browser's
`localStorage` on the device. Only the anonymous counts described above leave it. Every page says
this in its own language in the setup sheet.

## Reporting bugs

Found a bug? [Open an issue](https://github.com/raulconchello/carom-scoreboard/issues/new?template=bug_report.yml).
The app links to the same form under the privacy note of the setup sheet (`bugReportUrl` in
`src/site.json`).

## License

[MIT](LICENSE)
