/*
 * The landing page's floor, as on the app's sign-in screen: a contribution calendar laid out as a
 * floor, running to a horizon lit in the logo's red. A handful of its days light up and fade, as
 * activity does, and the floor moves slowly toward you. The app's picture stands on it.
 *
 * Drawn on a canvas, a frame at a time, only while it's on the screen and the tab is shown; still for
 * those who prefer less motion.
 */

/** GitHub's contribution greens, from a quiet day to a busy one. */
const GREENS = ['#0e4429', '#006d32', '#26a641', '#39d353'];
const DAY = '255, 255, 255';
const DAY_ALPHA = 0.085;
const GLOW = '229, 56, 59';
const GLOW_ALPHA = 0.42;
const LINE_ALPHA = 0.2;
/** How soft the horizon is: how far the ground fades in over it, and how blurred its light is. */
const SOFT = 18;
const LINE_BLUR = 4;
/** The shadow of what stands on the floor: how dark at its foot, how far it reaches, in how many bands. */
const SHADOW = 0.8;
const SHADOW_REACH = 220;
const SHADOW_STEPS = 12;
/** The shortest time between two frames: thirty a second. */
const FRAME_MS = 1000 / 30 - 2;
/** How far down the floor, as a share of it, its rows take to come out of the horizon's haze. */
const HAZE = 0.2;
/** The page's background, as the ground under the floor. */
const GROUND = '11, 14, 19';

/** How thin, in pixels, a row of days gets before the floor stops: past it, it's the horizon's haze. */
const THINNEST = 0.7;
/** The gap between days, as a share of one. */
const GAP = 0.2;
/** Days a second the floor comes toward you. */
const SPEED = 0.5;
/** The share of days with something on them. */
const BUSY = 0.09;

/** A steady number in [0, 1) for a day, so it keeps its look as the floor moves. */
function hash(x: number, y: number, seed = 0) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Draws the floor on `canvas`, its horizon where `horizonAt` says (in the canvas's own pixels, from
 * its top), until the page goes away.
 */
/** What stands on the floor: its left and right, in the canvas's own pixels, for the shadow it casts. */
export interface Standing {
  left: number;
  right: number;
}

export function drawFloor(
  canvas: HTMLCanvasElement,
  horizonAt: () => number,
  { speed = SPEED, standing }: { speed?: number; standing?: () => Standing } = {},
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let frame = 0;
  let width = 0;
  let height = 0;
  let shown = true;

  const resize = () => {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  };

  const draw = (time: number) => {
    ctx.clearRect(0, 0, width, height);
    const cx = width / 2;
    // How wide the view is: the floor fills the width at its near edge.
    const focal = Math.max(width * 0.55, 520);
    // High over the floor: its days small and many, like a calendar seen from above.
    const eye = 4;
    const edge = Math.min(height - 40, Math.max(40, horizonAt()));
    const horizon = edge - Math.sqrt(focal * eye * THINNEST);
    const farthest = (focal * eye) / (edge - horizon);
    const seconds = still ? 0 : time / 1000;

    // The ground hides the sky behind it: under the horizon, the page's own dark, so no star shows
    // on the floor. It comes in over a short way, so the horizon isn't a cut.
    const ground = ctx.createLinearGradient(0, edge - SOFT, 0, edge + SOFT * 2);
    ground.addColorStop(0, `rgba(${GROUND}, 0)`);
    ground.addColorStop(1, `rgba(${GROUND}, 1)`);
    ctx.fillStyle = ground;
    ctx.fillRect(0, edge - SOFT, width, height - edge + SOFT);

    // The horizon's glow: warm, wide and low, with a soft line of light along it.
    ctx.save();
    ctx.translate(cx, edge);
    ctx.scale(1, 0.22);
    const radius = Math.max(width, 900) * 0.62;
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
    glow.addColorStop(0, `rgba(${GLOW}, ${GLOW_ALPHA})`);
    glow.addColorStop(0.22, `rgba(${GLOW}, ${GLOW_ALPHA * 0.45})`);
    glow.addColorStop(0.6, `rgba(${GLOW}, ${GLOW_ALPHA * 0.1})`);
    glow.addColorStop(1, `rgba(${GLOW}, 0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
    ctx.restore();
    const line = ctx.createLinearGradient(0, 0, width, 0);
    line.addColorStop(0, `rgba(${DAY}, 0)`);
    line.addColorStop(0.5, `rgba(${DAY}, ${LINE_ALPHA})`);
    line.addColorStop(1, `rgba(${DAY}, 0)`);
    // Not a line drawn on it: light, blurred across the horizon.
    ctx.filter = `blur(${LINE_BLUR}px)`;
    ctx.fillStyle = line;
    ctx.fillRect(0, edge - 1, width, 2);
    ctx.filter = 'none';

    // The floor, far to near: each day a square, smaller and fainter with distance.
    const travelled = seconds * speed;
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
      // Brightest a little below the horizon; into its haze far off, into the page up close.
      const below = ((focal * eye) / z0 - (edge - horizon)) / (height - edge);
      const fog = Math.min(1, below / HAZE) * Math.max(0, 1 - below * 1.25) ** 2.2;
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
      ctx.fillStyle = `rgba(${DAY}, ${DAY_ALPHA * fog})`;
      ctx.fill();
      // Busy days, in their green, rising and falling like activity coming in.
      for (const c of busy) {
        const level = Math.min(3, Math.floor((hash(c, day) / BUSY) * 4));
        const pulse = 0.45 + 0.55 * Math.max(0, Math.sin(seconds * 0.6 + hash(c, day, 3) * 6.28));
        ctx.globalAlpha = Math.min(1, fog * pulse);
        ctx.fillStyle = GREENS[level] ?? GREENS[0]!;
        ctx.beginPath();
        quad(c);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }

    // The shadow of what stands on it: the floor darkens beside it, most at its foot, near you, and
    // less toward the horizon, so it stands on the floor rather than over it.
    const thing = standing?.();
    if (thing) {
      const deep = height - edge;
      for (let i = 0; i < SHADOW_STEPS; i++) {
        const y0 = edge + (deep * i) / SHADOW_STEPS;
        const near = (i + 1) / SHADOW_STEPS;
        const dark = SHADOW * near ** 1.4;
        const reach = SHADOW_REACH * (0.4 + 0.6 * near);
        for (const [from, to] of [
          [thing.left, thing.left - reach],
          [thing.right, thing.right + reach],
        ] as const) {
          const side = ctx.createLinearGradient(from, 0, to, 0);
          side.addColorStop(0, `rgba(${GROUND}, ${dark})`);
          side.addColorStop(1, `rgba(${GROUND}, 0)`);
          ctx.fillStyle = side;
          ctx.fillRect(Math.min(from, to), y0, Math.abs(to - from), deep / SHADOW_STEPS + 0.5);
        }
      }
    }
  };

  // It moves slowly: thirty frames a second show it as smoothly as sixty, and leave the rest of each
  // frame to the page, as it scrolls.
  let drawn = -Infinity;
  const loop = (time: number) => {
    if (time - drawn >= FRAME_MS) {
      draw(time);
      drawn = time;
    }
    frame = requestAnimationFrame(loop);
  };
  const start = () => {
    cancelAnimationFrame(frame);
    if (still || !shown || document.hidden) draw(0);
    else frame = requestAnimationFrame(loop);
  };

  resize();
  start();
  new ResizeObserver(() => {
    resize();
    start();
  }).observe(canvas);
  // Nothing drawn while it's off the screen, or the tab is hidden.
  new IntersectionObserver(([entry]) => {
    shown = Boolean(entry?.isIntersecting);
    if (shown) start();
    else cancelAnimationFrame(frame);
  }).observe(canvas);
  document.addEventListener('visibilitychange', () =>
    document.hidden ? cancelAnimationFrame(frame) : start(),
  );
}
