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
 * lower, the parts of a row one after another. Only with scripts, so without them all simply shows,
 * and not at all for those who prefer less motion.
 */
const REVEALED = [
  'section:not(.hero) h2',
  '.section-lead',
  '.highlights > div',
  '.pulls picture',
  '.radar-stage',
  '.points > div',
  '.pages-grid > figure',
  '.privacy-inner > *',
  '.faq-intro',
  '.faq-list > details',
  '.cta-inner > *',
].join(', ');

function setUpReveal() {
  if (!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const parts = [...document.querySelectorAll<HTMLElement>(REVEALED)];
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

/** How long each of Radar's tabs stays before the next one comes. */
const RADAR_STEP = 4500;

/**
 * Radar's four tabs, one picture at a time: they go round on their own while the section is on the
 * screen, hold while the pointer or the keyboard is on them, and stop once one is picked. Never on
 * their own for those who prefer less motion.
 */
function setUpRadarTour() {
  const tour = document.querySelector<HTMLElement>('[data-radar-tour]');
  const section = tour?.closest<HTMLElement>('section');
  if (!tour || !section) return;
  const frames = [...tour.querySelectorAll<HTMLElement>('[data-radar-frame]')];
  const tabs = [...section.querySelectorAll<HTMLButtonElement>('[data-radar-tab]')];
  if (!frames.length || frames.length !== tabs.length) return;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  section.style.setProperty('--radar-step', `${RADAR_STEP}ms`);

  let at = 0;
  let timer = 0;
  let visible = false;
  let held = false;
  let picked = false;

  const show = (index: number) => {
    at = index;
    frames.forEach((frame, i) => {
      frame.classList.toggle('is-active', i === index);
      frame.toggleAttribute('aria-hidden', i !== index);
    });
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
    });
    // On a phone the names slide sideways: the one on screen is brought into view, sideways only,
    // so the page itself never moves.
    const row = tabs[index]?.parentElement;
    const tab = tabs[index];
    if (row && tab && row.scrollWidth > row.clientWidth) {
      row.scrollTo({ left: tab.offsetLeft - row.offsetLeft - 20, behavior: still ? 'auto' : 'smooth' });
    }
  };
  const schedule = () => {
    window.clearTimeout(timer);
    const playing = !still && !picked && !held && visible && !document.hidden;
    section.classList.toggle('radar-tour-playing', playing);
    section.classList.toggle('radar-tour-still', !playing);
    if (playing) {
      timer = window.setTimeout(() => {
        show((at + 1) % frames.length);
        schedule();
      }, RADAR_STEP);
    }
  };

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => {
      picked = true;
      show(i);
      schedule();
    });
    tab.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      const next = (i + step + tabs.length) % tabs.length;
      picked = true;
      show(next);
      schedule();
      tabs[next]?.focus();
    });
  });
  for (const part of [tour, tabs[0]?.parentElement]) {
    part?.addEventListener('pointerenter', () => {
      held = true;
      schedule();
    });
    part?.addEventListener('pointerleave', () => {
      held = false;
      schedule();
    });
  }
  new IntersectionObserver(([entry]) => {
    visible = Boolean(entry?.isIntersecting);
    schedule();
  }).observe(tour);
  document.addEventListener('visibilitychange', schedule);
  show(0);
  schedule();
}

/** The planet at the end of the page, its days drawn over it. */
function setUpPlanet() {
  const canvas = document.querySelector<HTMLCanvasElement>('[data-planet]');
  const planet = document.querySelector<HTMLElement>('.cta .planet');
  if (canvas && planet) drawPlanet(canvas, planet);
}

setUpFloor();
setUpLean();
setUpPlanet();
setUpRadarTour();
setUpStarDepth();
setUpReveal();
setUpCopy();
setUpTabs();
setUpMenu();
markCurrentPage();
