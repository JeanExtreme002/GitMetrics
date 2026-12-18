// Renders assets/hero.webp, the README's animated hero, from the landing page's own tour: the same
// pictures (assets/overview.png and assets/hero-*.png), the pointer's places on each, its glide, its
// press and the ring it leaves, and each page coming up as it's clicked:
//
//   npm run hero-animation
//
// The pages, and where the pointer looks and clicks on each, are read from site/index.html, so the
// README and the landing page go the same way. Retake the pictures first with
// `npm run screenshots -- --hero-only` when the app's pages change.
//
// Needs Playwright's Chromium (`npx playwright install chromium`) and libwebp's img2webp
// (`brew install webp`, or `apt install webp`).

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const assets = path.join(root, 'assets');
const OUT = path.join(assets, 'hero.webp');

/** The pictures' size, in CSS pixels; drawn at twice the README's 880, for screens that double. */
const W = 1584;
const H = 1128;
const WIDTH = 1760;
const FPS = 25;
const QUALITY = 80;
const PASSING_QUALITY = Number(process.argv.find((a) => a.startsWith('--passing='))?.slice(10) ?? 25);

// The tour's beats, in milliseconds from when a page shows, as site/main.ts and style.css have
// them: the pointer goes to its chart, then to the next page in the sidebar, and presses it.
const LOOK = 300;
const TO_LINK = 2700;
const PRESS = 3900;
const NEXT = 4150;
const GLIDE = 1100;
const PRESS_MS = 160;
const PRESSED_MS = 650;
const RING_MS = 650;
/**
 * The next page dissolving in over the last as it's clicked: in a few steps, as each one changes the
 * whole picture and so weighs as much as a picture of its own, where the pointer's moves change only
 * a corner of it. Override with --fade=<ms>,<steps> to try others.
 */
const [FADE_MS, FADE_STEPS] = (process.argv.find((a) => a.startsWith('--fade='))?.slice(7) ?? '400,4')
  .split(',')
  .map(Number);

/** Each page of the landing page's hero: its picture, where the pointer looks, and its link. */
function readTour() {
  const html = readFileSync(path.join(root, 'site', 'index.html'), 'utf8');
  const stack = html.slice(html.indexOf('data-hero-tour'), html.indexOf('data-tour-cursor'));
  const pair = (value) => value.split(',').map(Number);
  const frames = [...stack.matchAll(/<picture[^>]*data-hero-frame[^>]*>[\s\S]*?<\/picture>/g)].map(
    ([tag]) => {
      const look = /data-look="([^"]+)"/.exec(tag)?.[1];
      const link = /data-link="([^"]+)"/.exec(tag)?.[1];
      const file = /<img[^>]*?\s(?:data-)?src="\/([^"]+\.png)"/.exec(tag)?.[1];
      if (!look || !link || !file)
        throw new Error('A page of the hero in site/index.html is missing its picture or places.');
      return { file, look: pair(look), link: pair(link) };
    },
  );
  if (frames.length < 2) throw new Error('No hero tour found in site/index.html.');
  return frames;
}

/** CSS's cubic-bezier timing, solved for the moment's progress. */
const bezier = (x1, y1, x2, y2) => (t) => {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  let lo = 0;
  let hi = 1;
  let u = t;
  for (let i = 0; i < 40; i++) {
    u = (lo + hi) / 2;
    const x = 3 * (1 - u) ** 2 * u * x1 + 3 * (1 - u) * u ** 2 * x2 + u ** 3;
    if (x < t) lo = u;
    else hi = u;
  }
  return 3 * (1 - u) ** 2 * u * y1 + 3 * (1 - u) * u ** 2 * y2 + u ** 3;
};
const glide = bezier(0.45, 0, 0.2, 1);
const ease = bezier(0.25, 0.1, 0.25, 1);
const easeOut = bezier(0, 0, 0.58, 1);
const easeInOut = bezier(0.42, 0, 0.58, 1);
const clamp = (v) => Math.max(0, Math.min(1, v));
const between = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];

/** What shows at a moment of the loop: the page, and the pointer's place, press and ring. */
function at(frames, ms) {
  const page = Math.floor(ms / NEXT) % frames.length;
  const t = ms % NEXT;
  const { look, link: from } = frames[page];
  const to = frames[(page + 1) % frames.length].link;
  let place = from;
  if (t >= LOOK) place = between(from, look, glide(clamp((t - LOOK) / GLIDE)));
  if (t >= TO_LINK) place = between(look, to, glide(clamp((t - TO_LINK) / GLIDE)));
  // Since the last press: this page's, or the one that opened it, which goes on over its start.
  const since = t >= PRESS ? t - PRESS : t + NEXT - PRESS;
  const scale =
    since < PRESSED_MS
      ? 1 - 0.18 * ease(clamp(since / PRESS_MS))
      : 0.82 + 0.18 * ease(clamp((since - PRESSED_MS) / PRESS_MS));
  const k = since < RING_MS ? easeOut(since / RING_MS) : null;
  const ring = k === null ? null : { opacity: 0.9 * (1 - k), scale: 0.2 + 0.8 * k };
  // Over the page before it, coming in a step at a time.
  const before = (page - 1 + frames.length) % frames.length;
  const fade =
    t < FADE_MS
      ? easeInOut(Math.min(FADE_STEPS, Math.floor(t / (FADE_MS / FADE_STEPS)) + 1) / FADE_STEPS)
      : 1;
  return { page, before, fade, place, scale, ring };
}

async function main() {
  const check = spawnSync('img2webp', ['-version']);
  if (check.error)
    throw new Error('img2webp not found: install libwebp (brew install webp, or apt install webp).');

  const frames = readTour();
  const picture = (file) =>
    `data:image/png;base64,${readFileSync(path.join(assets, file)).toString('base64')}`;
  const browser = await chromium.launch();
  const work = mkdtempSync(path.join(tmpdir(), 'gitmetrics-hero-'));
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: WIDTH / W });
    // The pointer as the landing page draws it (site/index.html and style.css).
    await page.setContent(`<!doctype html><html><head><style>
      html, body { margin: 0; background: transparent; overflow: hidden; }
      .page { position: absolute; inset: 0; width: ${W}px; height: ${H}px; opacity: 0; }
      #pointer { position: absolute; z-index: 3; width: 2%; }
      #pointer svg { display: block; width: 100%; height: auto; transform-origin: 20% 15%;
                     filter: drop-shadow(0 2px 3px rgba(0, 0, 0, 0.45)); }
      #ring { position: absolute; top: 0; left: 0; width: 260%; aspect-ratio: 1; border-radius: 50%;
              border: 2px solid rgba(255, 255, 255, 0.7); opacity: 0; translate: -42% -42%; }
    </style></head><body>
      ${frames.map((f, i) => `<img class="page" id="page${i}" src="${picture(f.file)}">`).join('')}
      <div id="pointer">
        <svg viewBox="0 0 24 24" width="24" height="24"><path d="M4 2.5v17.2l4.6-4.4 3 6.6 3-1.4-3-6.5h6.3z"
          fill="#fff" stroke="#0b0e13" stroke-width="1.4" stroke-linejoin="round" /></svg>
        <span id="ring"></span>
      </div>
    </body></html>`);
    await page.evaluate(() => Promise.all([...globalThis.document.images].map((img) => img.decode())));

    // A picture each step, a moment that looks as the one before only lengthening it.
    const step = 1000 / FPS;
    const shots = [];
    for (let ms = 0; ms < NEXT * frames.length; ms += step) {
      const state = at(frames, ms);
      await page.evaluate((s) => {
        const doc = globalThis.document;
        doc.querySelectorAll('.page').forEach((img, i) => {
          img.style.opacity = i === s.page ? String(s.fade) : i === s.before && s.fade < 1 ? '1' : '0';
          img.style.zIndex = i === s.page ? '2' : '1';
        });
        const pointer = doc.getElementById('pointer');
        pointer.style.left = `${s.place[0]}%`;
        pointer.style.top = `${s.place[1]}%`;
        pointer.querySelector('svg').style.transform = `scale(${s.scale})`;
        const ring = doc.getElementById('ring');
        ring.style.opacity = s.ring ? String(s.ring.opacity) : '0';
        ring.style.scale = s.ring ? String(s.ring.scale) : '0.2';
      }, state);
      const shot = await page.screenshot({ omitBackground: true });
      const last = shots.at(-1);
      if (last?.shot.equals(shot)) last.ms += step;
      else shots.push({ shot, ms: step, passing: state.fade < 1 });
    }

    const args = ['-loop', '0', '-lossy', '-m', '6', '-mixed'];
    shots.forEach(({ shot, ms, passing }, i) => {
      // A picture halfway between two pages is on screen for a moment: kept lighter, as no one
      // reads it; the pages themselves keep their quality.
      args.push('-q', String(passing ? PASSING_QUALITY : QUALITY));
      const file = path.join(work, `${String(i).padStart(4, '0')}.png`);
      writeFileSync(file, shot);
      args.push('-d', String(Math.round(ms)), file);
    });
    const made = spawnSync('img2webp', [...args, '-o', OUT], { encoding: 'utf8' });
    if (made.status !== 0) throw new Error(`img2webp failed: ${made.stderr}`);
    const mb = (statSync(OUT).size / 1048576).toFixed(2);
    console.log(
      `  assets/hero.webp (${shots.length} frames, ${((NEXT * frames.length) / 1000).toFixed(2)} s, ${mb} MB)`,
    );
  } finally {
    await browser.close();
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.message ?? error);
  process.exit(1);
});
