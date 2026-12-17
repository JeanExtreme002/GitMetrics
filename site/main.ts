import '@fontsource-variable/mona-sans';
import './style.css';
import { drawFloor } from './floor';
import { drawPlanet } from './planet';

/** Copy buttons next to the install command. */
function setUpCopy() {
  document.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((button) => {
    button.addEventListener('click', async () => {
      const command = button.closest<HTMLElement>('[data-command]')?.dataset.command ?? '';
      try {
        await navigator.clipboard.writeText(command);
        button.textContent = 'Copied';
        button.classList.add('copied');
      } catch {
        button.textContent = 'Press Ctrl + C';
      }
      window.setTimeout(() => {
        button.textContent = 'Copy';
        button.classList.remove('copied');
      }, 1800);
    });
  });
}

/** The small-screen menu: opens from the top bar, closes on a link, Escape or a click outside. */
function setUpMenu() {
  const nav = document.querySelector<HTMLElement>('[data-nav]');
  const toggle = document.querySelector<HTMLButtonElement>('[data-menu-toggle]');
  if (!nav || !toggle) return;
  const setOpen = (open: boolean) => {
    nav.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Close the menu' : 'Open the menu');
  };
  toggle.addEventListener('click', () => setOpen(!nav.classList.contains('open')));
  nav
    .querySelectorAll('.nav-links a')
    .forEach((link) => link.addEventListener('click', () => setOpen(false)));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setOpen(false);
  });
  document.addEventListener('click', (event) => {
    if (!nav.contains(event.target as Node)) setOpen(false);
  });
}

/** Marks the link to the page being viewed. */
function markCurrentPage() {
  const here = window.location.pathname.replace(/index\.html$/, '');
  document.querySelectorAll<HTMLAnchorElement>('.nav-links a[href^="/"]').forEach((link) => {
    if (link.pathname === here && !link.hash) link.setAttribute('aria-current', 'page');
  });
}

/** Tabs: one panel at a time, switched by click or the arrow keys. */
function setUpTabs() {
  document.querySelectorAll<HTMLElement>('[data-tabs]').forEach((tabs) => {
    const buttons = [...tabs.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const select = (chosen: HTMLButtonElement) => {
      for (const button of buttons) {
        const on = button === chosen;
        button.setAttribute('aria-selected', String(on));
        button.tabIndex = on ? 0 : -1;
        const panel = document.getElementById(button.getAttribute('aria-controls') ?? '');
        if (panel) panel.hidden = !on;
      }
    };
    buttons.forEach((button, index) => {
      button.addEventListener('click', () => select(button));
      button.addEventListener('keydown', (event) => {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (!step) return;
        const next = buttons[(index + step + buttons.length) % buttons.length]!;
        select(next);
        next.focus();
      });
    });
  });
}

/**
 * What's below the top rises into place as it scrolls into view: each part fades in from a little
 * lower, the parts of a row one after another. Only a section's first screenful, though: what comes
 * further down it is simply there, so the page doesn't look as if it were still loading part by
 * part. Only with scripts, so without them all simply shows, and not at all for those who prefer
 * less motion.
 */
const REVEALED = [
  // The FAQ simply shows: a list of questions needn't arrive.
  'section:not(.hero):not(.faq) h2',
  '.section-lead',
  '.highlights > div',
  '.pulls picture',
  '.radar-stage',
  '.points > div',
  '.pages-grid > figure',
  '.privacy-inner > *',
  '.cta-inner > *',
].join(', ');

function setUpReveal() {
  if (!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // A section's first screenful only: further down it, a part is shown as it is. Of the grid of
  // pages, only its first row, whatever the number of columns.
  const parts = [...document.querySelectorAll<HTMLElement>(REVEALED)].filter((part) => {
    const section = part.closest('section');
    if (!section) return true;
    const top = part.getBoundingClientRect().top;
    const grid = part.matches('.pages-grid > figure') ? part.parentElement?.firstElementChild : null;
    if (grid && Math.abs(top - grid.getBoundingClientRect().top) > 2) return false;
    return top - section.getBoundingClientRect().top < window.innerHeight;
  });
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('revealed');
        observer.unobserve(entry.target);
      }
    },
    { rootMargin: '0px 0px -8% 0px' },
  );
  for (const part of parts) {
    // One after another within a row: by its place among its revealed siblings, a short beat each.
    const siblings = [...(part.parentElement?.children ?? [])].filter((child) =>
      parts.includes(child as HTMLElement),
    );
    part.style.setProperty('--reveal-delay', `${Math.min(siblings.indexOf(part), 5) * 80}ms`);
    part.classList.add('reveal');
    observer.observe(part);
  }
}

/**
 * The stars lag a little behind the page as it scrolls, as far things do: each sky moves by a
 * fraction of how far its section has scrolled since it came into view (the top one, since the page
 * opened), so it sits where it always did until then. Subtle, and not at all for those who prefer
 * less motion.
 */
const STARS_LAG = 0.3;

function setUpStarDepth() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const skies = [...document.querySelectorAll<HTMLElement>('.dots')];
  if (!skies.length) return;
  // Where each section's top is, on the page, when its sky starts to move: where it first shows.
  const start = (sky: HTMLElement) => {
    const top = sky.parentElement!.getBoundingClientRect().top + window.scrollY;
    return Math.min(top, Math.max(0, top - window.innerHeight));
  };
  let starts = skies.map(start);
  let queued = false;
  const place = () => {
    queued = false;
    skies.forEach((sky, index) => {
      const section = sky.parentElement!.getBoundingClientRect();
      // Off the screen, nothing to move.
      if (section.bottom < 0 || section.top > window.innerHeight) return;
      const offset = Math.max(0, window.scrollY - starts[index]!) * STARS_LAG;
      sky.style.translate = `0 ${offset.toFixed(1)}px`;
    });
  };
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(place);
  };
  window.addEventListener('scroll', queue, { passive: true });
  window.addEventListener('resize', () => {
    starts = skies.map(start);
    queue();
  });
  place();
}

/** The floor behind the top, its horizon just inside the app's picture, which stands on it. */
function setUpFloor() {
  const canvas = document.querySelector<HTMLCanvasElement>('[data-floor]');
  // Its box, which doesn't lean: the horizon stays put while the picture straightens.
  const shot = document.querySelector<HTMLElement>('.hero .shot');
  if (!canvas || !shot) return;
  drawFloor(
    canvas,
    () => shot.getBoundingClientRect().top - canvas.getBoundingClientRect().top + HORIZON_IN_THE_PICTURE,
    {
      // Slow under the picture, so it stands on the floor rather than glides over it.
      speed: HERO_FLOOR_SPEED,
      standing: () => {
        const picture = shot.getBoundingClientRect();
        const area = canvas.getBoundingClientRect();
        return { left: picture.left - area.left, right: picture.right - area.left };
      },
    },
  );
}

/** Days a second the floor at the top comes toward you. */
const HERO_FLOOR_SPEED = 0.22;

/**
 * The app's picture leans back on the floor, as its perspective has it, and straightens as the page
 * scrolls: flat once it has moved up this share of its height. Flat from the start for those who
 * prefer less motion.
 */
const LEAN = 24;
const STRAIGHT_AFTER = 0.6;
/** The share of the way to where the scroll says it should be, it goes each frame. */
const LEAN_FOLLOW = 0.14;

function setUpLean() {
  const shot = document.querySelector<HTMLElement>('.hero .shot');
  // Not at all for those who prefer less motion.
  if (!shot || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // Flat on a phone, where the picture is a corner of the app, which can't lean, and its background
  // stays as it is; watched, so a window widened or a phone turned past it leans as any other.
  const phone = matchMedia('(max-width: 640px)');
  // Where the scroll says it should be; it follows there smoothly, a share of the way each frame, so
  // the steps a mouse wheel scrolls in don't show.
  const target = () => {
    if (phone.matches) return 0;
    const travelled = Math.max(0, window.scrollY) / Math.max(1, shot.offsetHeight * STRAIGHT_AFTER);
    const left = Math.max(0, 1 - travelled);
    return LEAN * left * left;
  };
  let lean = target();
  let moving = false;
  const hero = shot.closest<HTMLElement>('.hero');
  const show = () => {
    // Once flat, no longer leaning at all: a plain picture, as sharp as any.
    shot.toggleAttribute('data-leaning', lean > 0.01);
    shot.style.setProperty('--lean', lean.toFixed(3));
    // As it stands up, what's behind it steps back a little: the eye goes to the picture.
    hero?.style.setProperty('--lifted', phone.matches ? '0' : (1 - lean / LEAN).toFixed(3));
  };
  const follow = () => {
    const goal = target();
    lean += (goal - lean) * LEAN_FOLLOW;
    if (Math.abs(goal - lean) < 0.01) lean = goal;
    show();
    moving = lean !== goal;
    if (moving) requestAnimationFrame(follow);
  };
  const move = () => {
    if (moving) return;
    moving = true;
    requestAnimationFrame(follow);
  };
  window.addEventListener('scroll', move, { passive: true });
  window.addEventListener('resize', move);
  phone.addEventListener('change', move);
  show();
}

/** Where the horizon runs, in pixels below the top of the app's picture: its glow rises behind it. */
const HORIZON_IN_THE_PICTURE = 36;

/** A place in the picture, "x,y" in hundredths of it. */
const place = (value: string | undefined) => {
  const [x = 50, y = 50] = (value ?? '').split(',').map(Number);
  return { x, y };
};

/** Glides a tour's pointer to a place in its picture: as long as its transition in style.css. */
const GLIDE = 1100;
const pointAt = (cursor: HTMLElement, where: string | undefined) => {
  const { x, y } = place(where);
  cursor.style.left = `${x}%`;
  cursor.style.top = `${y}%`;
};
/** Puts it somewhere without gliding there, and shows it. */
const bringIn = (cursor: HTMLElement, where: string | undefined) => {
  cursor.style.transition = 'none';
  pointAt(cursor, where);
  void cursor.offsetWidth;
  cursor.style.transition = '';
  cursor.classList.add('is-on');
};
/** A click: it presses, and a ring spreads from it. */
const press = (cursor: HTMLElement) => {
  cursor.classList.remove('is-pressing');
  void cursor.offsetWidth;
  cursor.classList.add('is-pressing');
  window.setTimeout(() => cursor.classList.remove('is-pressing'), 650);
};

/** How long each of Radar's tabs stays before the next one comes. */
const RADAR_STEP = 6500;
/** How long one picture takes to come in over the last, as in style.css. */
const FADE_MS = 800;

/**
 * Radar's four tabs, one picture at a time, going round on their own with a bar filling under each
 * while it stays. A tab picked jumps there, and it goes on from it. It waits while the section is off
 * the screen, and stays on the first for those who prefer less motion.
 */
function setUpRadarTour() {
  const tour = document.querySelector<HTMLElement>('[data-radar-tour]');
  const section = tour?.closest<HTMLElement>('section');
  if (!tour || !section) return;
  const frames = [...tour.querySelectorAll<HTMLElement>('[data-radar-frame]')];
  const tabs = [...section.querySelectorAll<HTMLButtonElement>('[data-radar-tab]')];
  if (!frames.length || frames.length !== tabs.length) return;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // A pointer in the picture: it looks around the tab on screen, then clicks the next one in the
  // picture just before it opens. Never for those who prefer less motion.
  const cursor = still ? null : tour.querySelector<HTMLElement>('[data-tour-cursor]');
  let beats: number[] = [];
  section.style.setProperty('--radar-step', `${RADAR_STEP}ms`);
  section.classList.toggle('radar-tour-still', still);

  // As the page's own phone layout, in style.css.
  const phone = matchMedia('(max-width: 640px)');
  let at = 0;
  let timer = 0;
  let visible = false;
  // Keyboard focus on the tabs or the arrows: it holds, so it never changes under someone reading.
  let focused = false;

  let leaving = 0;
  const show = (index: number) => {
    const last = frames.find((frame) => frame.classList.contains('is-active'));
    at = index;
    frames.forEach((frame, i) => {
      frame.classList.toggle('is-active', i === index);
      frame.classList.toggle('is-leaving', frame === last && i !== index);
      // Only the picture on screen is read out; aria-hidden needs its value said.
      if (i === index) frame.removeAttribute('aria-hidden');
      else frame.setAttribute('aria-hidden', 'true');
    });
    // Once the new one covers it, the last one goes, out of sight.
    window.clearTimeout(leaving);
    leaving = window.setTimeout(() => {
      for (const frame of frames) frame.classList.remove('is-leaving');
    }, FADE_MS);
    tabs.forEach((tab, i) => {
      // Drawn again from empty, so its bar starts filling from the start.
      tab.setAttribute('aria-selected', 'false');
      tab.classList.toggle('is-done', i < index);
      tab.tabIndex = i === index ? 0 : -1;
    });
    void tabs[index]?.offsetWidth;
    tabs[index]?.setAttribute('aria-selected', 'true');
  };
  const playing = () => !still && visible && !focused && !document.hidden;
  // The next one after the time this one gets; nothing while it isn't going on its own.
  const schedule = () => {
    window.clearTimeout(timer);
    for (const beat of beats) window.clearTimeout(beat);
    beats = [];
    section.classList.toggle('radar-tour-still', !playing());
    if (!playing()) return;
    if (cursor) {
      // It comes in on the tab on screen, as if it had just opened it.
      if (!cursor.classList.contains('is-on')) bringIn(cursor, frames[at]?.dataset.tab);
      const next = frames[(at + 1) % frames.length];
      const beat = (ms: number, run: () => void) => beats.push(window.setTimeout(run, ms));
      beat(300, () => pointAt(cursor, frames[at]?.dataset.look));
      beat(RADAR_STEP - GLIDE - 500, () => pointAt(cursor, next?.dataset.tab));
      beat(RADAR_STEP - 350, () => press(cursor));
    }
    timer = window.setTimeout(() => {
      show((at + 1) % frames.length);
      schedule();
    }, RADAR_STEP);
  };
  // Picked by hand: always shown, whether or not it goes on its own from there.
  const pick = (index: number) => {
    show((index + frames.length) % frames.length);
    schedule();
  };

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => {
      // On a phone, a tap anywhere goes on to the next one (below); elsewhere, to the tab tapped.
      if (!phone.matches) pick(i);
    });
    tab.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      // From the one on screen: the tour may have gone on since this tab took focus.
      pick(at + step);
      tabs[at]?.focus();
    });
  });
  // On a phone, the picture, the bars and the words are one thing to tap: each tap, the next one.
  for (const part of [tour, tabs[0]?.parentElement]) {
    part?.addEventListener('click', () => {
      if (phone.matches) pick(at + 1);
    });
  }
  // The arrows beside the picture: one tab back or forth, and on from there.
  for (const arrow of tour.querySelectorAll<HTMLButtonElement>('[data-radar-step]')) {
    arrow.addEventListener('click', () => pick(at + (Number(arrow.dataset.radarStep) || 1)));
  }
  const controls = [tour, tabs[0]?.parentElement].filter((part): part is HTMLElement => Boolean(part));
  for (const part of controls) {
    part.addEventListener('focusin', (event) => {
      if (!(event.target instanceof HTMLElement) || !event.target.matches(':focus-visible')) return;
      focused = true;
      schedule();
    });
    part.addEventListener('focusout', (event) => {
      if (controls.some((c) => event.relatedTarget instanceof Node && c.contains(event.relatedTarget)))
        return;
      focused = false;
      // Its time starts again, its bar with it.
      show(at);
      schedule();
    });
  }
  new IntersectionObserver(([entry]) => {
    const was = visible;
    visible = Boolean(entry?.isIntersecting);
    // Back on screen: the one there gets its whole time again.
    if (visible && !was) show(at);
    schedule();
  }).observe(section);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) show(at);
    schedule();
  });

  // On a phone, only the tab on screen has its words, under the row of bars: the room they take is
  // the longest one's, so nothing below moves as they change.
  const tabsRow = tabs[0]?.parentElement;
  const roomForWords = () => {
    if (!tabsRow) return;
    const tallest = Math.max(
      ...tabs.map((tab) => {
        const words = [...tab.querySelectorAll<HTMLElement>('.radar-tab-title, .radar-tab-text')];
        return words.reduce((sum, w) => sum + w.offsetHeight, 0);
      }),
    );
    tabsRow.style.setProperty('--radar-words', `${tallest}px`);
  };
  roomForWords();
  window.addEventListener('resize', roomForWords);
  document.fonts?.ready.then(roomForWords).catch(() => {});

  show(0);
  schedule();
}

/** The planet at the end of the page, its days drawn over it. */
function setUpPlanet() {
  const canvas = document.querySelector<HTMLCanvasElement>('[data-planet]');
  const planet = document.querySelector<HTMLElement>('.cta .planet');
  if (canvas && planet) drawPlanet(canvas, planet);
}

/**
 * The hero's beats, in milliseconds from when a page shows: the pointer goes to its chart, then to
 * the next page in the sidebar, presses it, and the next page dissolves in.
 */
const HERO_LOOK = 300;
const HERO_TO_LINK = 2700;
const HERO_PRESS = 3900;
const HERO_NEXT = 4150;
const HERO_FADE = 900;

/**
 * The hero goes through a repository's pages, a pointer showing the way: to each page's chart, then
 * to the next page in the sidebar, which it clicks. Its first picture, the overview, is in the page
 * and shows as it opens; the others are fetched only once the page has loaded, one ahead of the one
 * on screen, and each shows only once it's there, so there's never an empty frame. It goes on only
 * while on screen, with the tab shown; never for those who prefer less motion.
 */
function setUpHeroTour() {
  const stack = document.querySelector<HTMLElement>('[data-hero-tour]');
  const frames = [...(stack?.querySelectorAll<HTMLElement>('[data-hero-frame]') ?? [])];
  const cursor = stack?.querySelector<HTMLElement>('[data-tour-cursor]');
  if (!stack || frames.length < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const ready = new Map<HTMLElement, Promise<boolean>>();
  /** Fetches a picture the first time it's asked for: whether it can be shown. */
  const fetchFrame = (frame: HTMLElement) => {
    let done = ready.get(frame);
    if (done) return done;
    const img = frame.querySelector('img');
    for (const source of frame.querySelectorAll<HTMLSourceElement>('source[data-srcset]')) {
      source.srcset = source.dataset.srcset ?? '';
    }
    if (img?.dataset.src) img.src = img.dataset.src;
    done = img
      ? img.decode().then(
          () => true,
          () => false,
        )
      : Promise.resolve(false);
    ready.set(frame, done);
    return done;
  };

  // On a phone the picture is a crop of the app's corner (style.css: the picture 190% as wide as its
  // box, moved 9% left and 1.5% up, the box 0.95 as tall as wide): places in the whole picture are
  // moved onto it, and each page has its own place to look at, within what shows.
  const phone = matchMedia('(max-width: 640px)');
  const RATIO = 1128 / 1584;
  const onCrop = ({ x, y }: { x: number; y: number }) => ({
    x: -9 + 1.9 * x,
    // Kept above the crop's foot, where it fades out.
    y: Math.min(92, (-1.5 + 190 * RATIO * (y / 100)) / 0.95),
  });
  const pointTo = (frame: HTMLElement, what: 'look' | 'link') => {
    if (!cursor) return;
    const where = what === 'look' && phone.matches ? frame.dataset.lookPhone : frame.dataset[what];
    const { x, y } = phone.matches ? onCrop(place(where)) : place(where);
    cursor.style.left = `${x}%`;
    cursor.style.top = `${y}%`;
  };

  let at = 0;
  let leaving = 0;
  let beats: number[] = [];
  // Which round of beats is the live one: a click left waiting on a picture from an earlier round
  // (paused, then started again) must not turn the page under the new one.
  let round = 0;
  let visible = false;
  const show = (index: number) => {
    const last = frames[at];
    at = index;
    frames.forEach((frame, i) => {
      frame.classList.toggle('is-active', i === index);
      frame.classList.toggle('is-leaving', frame === last && i !== index);
      // Only the picture on screen is read out.
      if (i === index) frame.removeAttribute('aria-hidden');
      else frame.setAttribute('aria-hidden', 'true');
    });
    window.clearTimeout(leaving);
    leaving = window.setTimeout(() => last?.classList.remove('is-leaving'), HERO_FADE);
  };
  const playing = () => visible && !document.hidden;
  const stop = () => {
    round++;
    for (const beat of beats) window.clearTimeout(beat);
    beats = [];
  };
  /** One page's beats: its chart, the next link, the click, and the next page once it's there. */
  const play = () => {
    stop();
    if (!playing()) return;
    const next = (at + 1) % frames.length;
    const mine = round;
    void fetchFrame(frames[next]!);
    const beat = (ms: number, run: () => void) => beats.push(window.setTimeout(run, ms));
    beat(HERO_LOOK, () => pointTo(frames[at]!, 'look'));
    beat(HERO_TO_LINK, () => pointTo(frames[next]!, 'link'));
    beat(HERO_PRESS, () => cursor && press(cursor));
    beat(HERO_NEXT, async () => {
      // Not there yet: the pointer waits on the link until it is; one that can't load ends the tour.
      if (!(await fetchFrame(frames[next]!))) return;
      if (mine !== round || !playing()) return;
      show(next);
      void fetchFrame(frames[(next + 1) % frames.length]!);
      play();
    });
  };

  // Nothing fetched before the page itself has loaded: the first picture comes first.
  const start = () => {
    if (cursor) {
      // It comes in on the first page's link, as if it had just opened it.
      cursor.style.transition = 'none';
      pointTo(frames[0]!, 'link');
      void cursor.offsetWidth;
      cursor.style.transition = '';
      cursor.classList.add('is-on');
    }
    new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      play();
    }).observe(stack);
    document.addEventListener('visibilitychange', play);
  };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}

setUpFloor();
setUpLean();
setUpHeroTour();
setUpPlanet();
setUpRadarTour();
setUpStarDepth();
setUpReveal();
setUpCopy();
setUpTabs();
setUpMenu();
markCurrentPage();
