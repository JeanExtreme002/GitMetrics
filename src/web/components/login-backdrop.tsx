import { useComputedColorScheme } from '@mantine/core';
import { useEffect, useRef, type RefObject } from 'react';

/*
 * The sign-in screen's backdrop: a contribution calendar laid out as a floor, running to a horizon
 * lit in the logo's red, under a few stars. A handful of its days light up and fade, as activity
 * does, and the floor moves slowly toward you. Drawn on a canvas, a frame at a time, and still for
 * those who prefer less motion.
 */

/** GitHub's contribution greens, from a quiet day to a busy one. */
const GREENS = {
  dark: ['#0e4429', '#006d32', '#26a641', '#39d353'],
  light: ['#9be9a8', '#40c463', '#30a14e', '#216e39'],
};

const LOOK = {
  dark: {
    day: '255, 255, 255',
    dayAlpha: 0.09,
    glow: '229, 56, 59',
    glowAlpha: 0.32,
    line: 0.2,
    stars: true,
  },
  light: {
    day: '31, 35, 40',
    dayAlpha: 0.12,
    glow: '229, 56, 59',
    glowAlpha: 0.16,
    line: 0.11,
    stars: false,
  },
};

/** How thin, in pixels, a row of days gets before the floor stops: past it, it's the horizon's haze. */
const THINNEST = 0.7;
/** The gap between days, as a share of one. */
const GAP = 0.2;
/** Days a second the floor comes toward you. */
const SPEED = 0.6;
/** The share of days with something on them. */
const BUSY = 0.09;
/** How soft the horizon is: how blurred its light, and how far down the floor, as a share of it, its
 * rows take to come out of its haze. */
const LINE_BLUR = 5;
const HAZE = 0.24;

/** A steady number in [0, 1) for a day, so it keeps its look as the floor moves. */
function hash(x: number, y: number, seed = 0) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** The light scheme's calendar: a day's size and gap and roundness, as on GitHub's own graph. */
const CELL = 13;
const CELL_GAP = 4;
const CELL_ROUND = 2.5;
/** A quiet day's grey, as GitHub draws it, and how strong the days show at their strongest. */
const QUIET_DAY = '#ebedf0';
const LIGHT_QUIET = 0.6;
const LIGHT_GREEN = 0.42;
/** The share of its days with something on them. */
const LIGHT_BUSY = 0.045;
/** Columns a second it drifts sideways. */
const CALENDAR_SPEED = 0.25;
/** The room it keeps clear around what's on the screen, in pixels, and how far, as a share of that
 * clearing, it takes to fade in. */
const CLEARING_ROOM = 60;
const CLEARING_FADE = 0.55;

/** The space kept between what's on the screen and the horizon under it. */
const CLEAR = 32;
/** The least floor shown, in pixels, however tall what's above it. */
const LEAST_FLOOR = 72;

/** The backdrop; `above` is what the horizon keeps under, so it never runs through it. */
export function LoginBackdrop({ above }: { above?: RefObject<HTMLElement | null> }) {
  const scheme = useComputedColorScheme('dark');
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const look = LOOK[scheme];
    const greens = GREENS[scheme];
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    let width = 0;
    let height = 0;

    // Only when its size changes: setting a canvas's size clears it, which would flash it dark.
    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === width && h === height && canvas.width === Math.round(w * ratio)) return;
      width = w;
      height = h;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    // Where the horizon runs, worked out when it opens and when the window changes size, never as what's
    // on the screen changes: an opened field grows the card over the floor, and in a short window makes
    // the page, and the canvas, taller; the floor stays where it was all the same.
    let edgeAt = 0;
    // What's on the screen, as the canvas sees it: the light calendar keeps clear around it.
    let clearing = { x: 0, y: 0, rx: 0, ry: 0 };
    // The light calendar's clearing follows what's on the screen as it grows: unlike the horizon, it
    // goes where the content is.
    const clear = () => {
      const content = above?.current?.getBoundingClientRect();
      const area = canvas.getBoundingClientRect();
      clearing = content
        ? {
            x: content.left - area.left + content.width / 2,
            y: content.top - area.top + content.height / 2,
            rx: content.width / 2 + CLEARING_ROOM,
            ry: content.height / 2 + CLEARING_ROOM,
          }
        : { x: width / 2, y: height / 2, rx: 0, ry: 0 };
    };
    const place = () => {
      const content = above?.current?.getBoundingClientRect();
      const under = content ? content.bottom - canvas.getBoundingClientRect().top + CLEAR : 0;
      // Under what's on the screen, wherever it ends: a short window pushes it down.
      edgeAt = Math.min(height - LEAST_FLOOR, Math.max(height * (width < 640 ? 0.8 : 0.74), under));
      clear();
    };

    // The light scheme's own: a contribution calendar laid flat across the screen, as on GitHub,
    // drifting slowly sideways like weeks going by. Clear around what's on the screen, so it reads as
    // texture, not as something to look at; a few days light up and fade, as activity does.
    const drawCalendar = (time: number) => {
      ctx.clearRect(0, 0, width, height);
      const seconds = still ? 0 : time / 1000;
      const step = CELL + CELL_GAP;
      const travelled = seconds * CALENDAR_SPEED * step;
      const shift = travelled % step;
      const passed = Math.floor(travelled / step);
      const columns = Math.ceil(width / step) + 2;
      const rows = Math.ceil(height / step) + 1;
      for (let c = -1; c < columns; c++) {
        const x = c * step - shift;
        // Each column keeps its days as it drifts.
        const week = c + passed;
        for (let r = 0; r < rows; r++) {
          const y = r * step;
          // Clear around what's on the screen, and fading in toward the edges of it.
          const dx = (x + CELL / 2 - clearing.x) / Math.max(1, clearing.rx);
          const dy = (y + CELL / 2 - clearing.y) / Math.max(1, clearing.ry);
          const away = Math.sqrt(dx * dx + dy * dy);
          const shown = Math.min(1, Math.max(0, (away - 1) / CLEARING_FADE));
          if (shown < 0.02) continue;
          const busy = hash(week, r, 5);
          if (busy < LIGHT_BUSY) {
            const level = Math.min(3, Math.floor((busy / LIGHT_BUSY) * 4));
            const pulse = 0.55 + 0.45 * Math.max(0, Math.sin(seconds * 0.5 + hash(week, r, 6) * 6.28));
            ctx.globalAlpha = shown * pulse * LIGHT_GREEN;
            ctx.fillStyle = greens[level] ?? greens[0]!;
          } else {
            ctx.globalAlpha = shown * LIGHT_QUIET;
            ctx.fillStyle = QUIET_DAY;
          }
          ctx.beginPath();
          ctx.roundRect(x, y, CELL, CELL, CELL_ROUND);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    };

    const drawFloor = (time: number) => {
      ctx.clearRect(0, 0, width, height);
      const cx = width / 2;
      // How wide the view is: the floor fills the screen's width at its near edge.
      const focal = Math.max(width * 0.55, height * 0.9);
      // High over the floor: its days small and many, like a calendar seen from above.
      const eye = 4;
      // The horizon as the eye meets it, under the card, where the floor's rows get too thin to
      // see; the point they run to lies a little above it.
      // Where it was placed, but never past the floor the canvas has now: a page that grew and then
      // shrank back (a field opened, the window resized, the field closed) keeps a floor to show.
      const edge = Math.min(edgeAt, height - LEAST_FLOOR);
      const horizon = edge - Math.sqrt(focal * eye * THINNEST);
      const farthest = (focal * eye) / (edge - horizon);
      const seconds = still ? 0 : time / 1000;

      // The horizon's glow: warm, wide and low, with a soft line of light along it.
      ctx.save();
      ctx.translate(cx, edge);
      ctx.scale(1, 0.2);
      const radius = Math.max(width, height) * 0.7;
      const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
      glow.addColorStop(0, `rgba(${look.glow}, ${look.glowAlpha})`);
      glow.addColorStop(0.2, `rgba(${look.glow}, ${look.glowAlpha * 0.45})`);
      glow.addColorStop(0.6, `rgba(${look.glow}, ${look.glowAlpha * 0.1})`);
      glow.addColorStop(1, `rgba(${look.glow}, 0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
      ctx.restore();
      const line = ctx.createLinearGradient(0, 0, width, 0);
      line.addColorStop(0, `rgba(${look.day}, 0)`);
      line.addColorStop(0.5, `rgba(${look.day}, ${look.line})`);
      line.addColorStop(1, `rgba(${look.day}, 0)`);
      // Not a line drawn on it: light, blurred across the horizon.
      ctx.filter = `blur(${LINE_BLUR}px)`;
      ctx.fillStyle = line;
      ctx.fillRect(0, edge - 1, width, 2);
      ctx.filter = 'none';

      // A few stars over the horizon, each breathing at its own pace.
      if (look.stars) {
        const count = Math.round((width * edge) / 9000);
        for (let i = 0; i < count; i++) {
          const x = hash(i, 1, 7) * width;
          const y = hash(i, 2, 7) * edge * 0.94;
          const size = 0.4 + hash(i, 3, 7) * 0.9;
          const twinkle = 0.55 + 0.45 * Math.sin(seconds * (0.4 + hash(i, 4, 7)) + hash(i, 5, 7) * 6.28);
          // Fainter toward the horizon, where the glow is.
          const alpha = (0.15 + hash(i, 6, 7) * 0.45) * twinkle * (0.35 + 0.65 * (1 - y / edge));
          ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
          ctx.beginPath();
          ctx.arc(x, y, size, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // The floor, far to near: each day a square, smaller and fainter with distance.
      const travelled = seconds * SPEED;
      const passed = Math.floor(travelled);
      const step = travelled - passed;
      const near = (focal * eye) / (height - horizon);
      const project = (x: number, z: number): [number, number] => [
        cx + (focal * x) / z,
        horizon + (focal * eye) / z,
      ];
      const rows = Math.ceil(farthest - near);
      for (let r = rows; r >= 0; r--) {
        const z0 = near + r - step;
        const z1 = z0 + 1 - GAP;
        if (z0 <= 0.05 || z1 > farthest) continue;
        // Brightest a little below the horizon; into its haze far off, into the dark up close.
        const below = ((focal * eye) / z0 - (edge - horizon)) / (height - edge);
        const fog = Math.min(1, below / HAZE) * Math.max(0, 1 - below) ** 1.6;
        if (fog < 0.01) continue;
        const day = r + passed;
        const reach = Math.ceil((cx * z1) / focal) + 1;
        const quad = (c: number) => {
          const left = c - 0.5 + GAP / 2;
          const right = c + 0.5 - GAP / 2;
          const [ax, ay] = project(left, z0);
          const [bx] = project(right, z0);
          const [cx1, cy] = project(right, z1);
          const [dx] = project(left, z1);
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, ay);
          ctx.lineTo(cx1, cy);
          ctx.lineTo(dx, cy);
          ctx.closePath();
        };
        // Quiet days: one shape for the whole row.
        ctx.beginPath();
        const busy: number[] = [];
        for (let c = -reach; c <= reach; c++) {
          if (hash(c, day) < BUSY) busy.push(c);
          else quad(c);
        }
        ctx.fillStyle = `rgba(${look.day}, ${look.dayAlpha * fog})`;
        ctx.fill();
        // Busy days, in their green, rising and falling like activity coming in.
        for (const c of busy) {
          const level = Math.min(3, Math.floor((hash(c, day) / BUSY) * 4));
          const pulse = 0.45 + 0.55 * Math.max(0, Math.sin(seconds * 0.6 + hash(c, day, 3) * 6.28));
          // Brighter toward the middle, where the eye is.
          const [sx] = project(c, z0);
          const side = 1 - Math.min(1, Math.abs(sx - cx) / cx) ** 2 * 0.7;
          ctx.globalAlpha = Math.min(1, fog * pulse * side * (scheme === 'dark' ? 1 : 0.95));
          ctx.fillStyle = greens[level] ?? greens[0]!;
          ctx.beginPath();
          quad(c);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }
    };

    const draw = scheme === 'dark' ? drawFloor : drawCalendar;

    const loop = (time: number) => {
      draw(time);
      frame = requestAnimationFrame(loop);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      if (still) draw(0);
      else frame = requestAnimationFrame(loop);
    };
    // Nothing drawn while the tab is hidden.
    const visibility = () => (document.hidden ? cancelAnimationFrame(frame) : start());

    resize();
    place();
    start();
    // The canvas grows with the page; the horizon is placed again only when the window changes size.
    const redraw = () => draw(still ? 0 : performance.now());
    // The canvas grows with the page: resized, and the clearing follows; the horizon stays.
    const observer = new ResizeObserver(() => {
      resize();
      clear();
      redraw();
    });
    // What's on the screen grows (an opened field): only the clearing follows, and nothing is resized.
    const contentObserver = new ResizeObserver(() => {
      clear();
      redraw();
    });
    const windowResized = () => {
      resize();
      place();
      redraw();
    };
    observer.observe(canvas);
    if (above?.current) contentObserver.observe(above.current);
    window.addEventListener('resize', windowResized);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      contentObserver.disconnect();
      window.removeEventListener('resize', windowResized);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [scheme, above]);

  return <canvas ref={ref} className="login-backdrop" aria-hidden />;
}
