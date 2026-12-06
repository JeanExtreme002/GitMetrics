/*
 * The surface of the planet at the end of the page: a contribution calendar laid on it, seen in
 * perspective as the floor at the top is, but bent around the planet. Its rows follow the rim, thin
 * where they rise over it and growing as they come down toward you, as the planet turns toward you.
 * Far below its air: a haze over it, thickest at the rim, and clouds drifting between you and it.
 *
 * The planet itself (its shape, rim light and slow rise) is the element `planet`; this draws its
 * days on a canvas over it, where it is at each frame. Only while it's on the screen and the tab is
 * shown; still for those who prefer less motion.
 */

/** GitHub's contribution greens, from a quiet day to a busy one. */
const GREENS = ['#0e4429', '#006d32', '#26a641', '#39d353'];
/** How much of its light each green keeps, through the air: the brightest a little less. */
const GREEN_LIGHT = [1, 1, 0.85, 0.72];
/** A quiet day, and how bright it is where it faces you. */
const DAY = '255, 255, 255';
const DAY_ALPHA = 0.06;
/** How much of their green the busy days keep, seen through the air. */
const GREEN_THROUGH_AIR = 0.7;

/** How far in from the rim a row a day away from it lies, in pixels: a row `z` days away, `VIEW / z`. */
const VIEW = 2000;
/** How wide a day a day away from the rim is, in pixels: `z` days away, `ACROSS / z`. */
const ACROSS = 150;
/** The gap between days, as a share of one. */
const GAP = 0.2;
/** Days a second the surface slides to the right, as the planet turns a little that way too. */
const SIDEWAYS = 0.63;
/** Days a second the surface comes toward you. */
const SPEED = 0.38;
/** The share of days with something on them. */
const BUSY = 0.09;
/** The shortest time between two frames: thirty a second. */
const FRAME_MS = 1000 / 30 - 2;
/** The ground's resolution, as a share of the page's, and the blur it's laid with: soft, far away. */
const GROUND_SCALE = 0.5;
const GROUND_BLUR = 0.9;
/** A row thinner than this, in pixels, is drawn as one band: its gaps wouldn't show. */
/** A busy day narrower than this, in pixels, isn't drawn: it wouldn't show. */
const SMALLEST_GREEN = 1.5;
const THIN_ROW = 2.5;

/**
 * The air over the surface, and its clouds: a faint haze, thickest at the rim, where the light crosses
 * most of it. Barely tinted by the red light from behind the planet, which lights its rim.
 */
const AIR = '244, 158, 156';
/** Near the rim, the air catches the light from behind the planet: a soft, pale warm glow. */
const DAWN = '255, 214, 200';
/** The clouds: how far apart, in days, how many of their places hold one, and how much faster than the
 * surface they come toward you, as they're nearer you. */
const CLOUD_ROWS = 6;
const CLOUD_COLUMNS = 16;
const CLOUDY = 0.32;
const CLOUD_SPEED = 1.88;
/** How far in from the rim, in pixels, a cloud takes to come fully into view. */
const CLOUD_EMERGING = 60;

/** The sun behind the planet: its red, its paler core, how far its light reaches across, how flat its
 * glow is, and how it breathes (how slowly, and how dim at its dimmest). */
const SUN = '255, 84, 72';
const SUN_CORE = '255, 170, 150';
const SUN_REACH = 760;
const SUN_FLAT = 0.42;
const SUN_BREATH = 0.35;
const SUN_BREATH_LOW = 0.75;
/** How far, in pixels, its air reaches into space past the rim. */
const OUTER_AIR = 22;

/** Eased from 0 to 1: slow at both ends. */
const smooth = (t: number) => t * t * (3 - 2 * t);

/** A steady number in [0, 1) for a day, so it keeps its look as the planet turns. */
function hash(x: number, y: number, seed = 0) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function drawPlanet(canvas: HTMLCanvasElement, planet: HTMLElement) {
  const ctx = canvas.getContext('2d');
  const groundCanvas = document.createElement('canvas');
  const ground = groundCanvas.getContext('2d');
  if (!ctx || !ground) return;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let frame = 0;
  let width = 0;
  let height = 0;
  let shown = false;

  const resize = () => {
    // Its days are small and soft under the air: a sharper canvas than this costs more than it shows.
    const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    groundCanvas.width = Math.max(1, Math.round(width * GROUND_SCALE));
    groundCanvas.height = Math.max(1, Math.round(height * GROUND_SCALE));
    ground.setTransform(GROUND_SCALE, 0, 0, GROUND_SCALE, 0, 0);
  };

  const draw = (time: number) => {
    ctx.clearRect(0, 0, width, height);
    const box = planet.getBoundingClientRect();
    const area = canvas.getBoundingClientRect();
    const radius = box.width / 2;
    const cx = box.left - area.left + radius;
    const cy = box.top - area.top + radius;
    if (radius <= 0) return;
    const rim = cy - radius;
    const seconds = still ? 0 : time / 1000;

    // The surface as the floor at the top sees it, in perspective, but bent around the planet: a row
    // `z` days away lies `VIEW / z` pixels in from the rim, along an arc of the planet, and its days
    // are `ACROSS / z` pixels wide, so they grow and spread as they come toward you.
    // It also turns a little to the right: the whole surface slides that way as it comes toward you.
    const drift = seconds * SIDEWAYS;
    const point = (z: number, c: number, slid = drift) => {
      const r = radius - VIEW / z;
      const angle = (ACROSS * (c + slid)) / z / r;
      return { x: cx + r * Math.sin(angle), y: cy - r * Math.cos(angle) };
    };
    const nearest = VIEW / Math.max(1, height - rim);
    // Past this, a row is thinner than a pixel's third: the rim's haze.
    const farthest = Math.sqrt(VIEW / 0.35);

    const travelled = seconds * SPEED;
    const passed = Math.floor(travelled);
    const step = travelled - passed;

    // The ground, on its own layer at a lower resolution, laid over the planet softened: far below
    // its air, its days don't show sharp.
    ground.clearRect(0, 0, width, height);
    const rows = Math.ceil(farthest - nearest) + 1;
    for (let r = rows; r >= 0; r--) {
      const z0 = nearest + r - step;
      const z1 = z0 + 1 - GAP;
      if (z0 <= 0.05 || z1 > farthest) continue;
      // Out of the rim's haze, and brighter as it comes toward you.
      const inFromRim = VIEW / z1;
      const light =
        Math.min(1, inFromRim / 14) * (0.35 + 0.65 * Math.min(1, inFromRim / (height - rim)) ** 1.3);
      const day = r + passed;
      // The columns the canvas shows on this row, from its left edge to its right.
      const ringRadius = radius - VIEW / z0;
      const toColumn = (x: number) =>
        (Math.asin(Math.max(-1, Math.min(1, (x - cx) / ringRadius))) * ringRadius * z0) / ACROSS;
      const first = Math.floor(toColumn(0) - drift) - 1;
      const last = Math.ceil(toColumn(width) - drift) + 1;
      // A row thinner than its gaps can show: one band along the rim, as its days would look.
      const thin = VIEW / z0 - VIEW / z1 < THIN_ROW;
      if (thin) {
        ground.beginPath();
        ground.arc(cx, cy, radius - VIEW / z1, 0, Math.PI * 2);
        ground.arc(cx, cy, radius - VIEW / z0, 0, Math.PI * 2, true);
        ground.fillStyle = `rgba(${DAY}, ${DAY_ALPHA * light * (1 - GAP)})`;
        ground.fill();
      }
      const busy: number[] = [];
      ground.beginPath();
      for (let c = first; c <= last; c++) {
        if (hash(c, day) < BUSY) busy.push(c);
        else if (!thin) quad(z0, z1, c);
      }
      ground.fillStyle = `rgba(${DAY}, ${DAY_ALPHA * light})`;
      ground.fill();
      // Busy days, in their green, rising and falling like activity coming in; fainter toward the
      // planet's sides, where it turns away.
      // Too small to tell from the band under it: left out.
      if ((ACROSS / z0) * (1 - GAP) < SMALLEST_GREEN) busy.length = 0;
      for (const c of busy) {
        const level = Math.min(3, Math.floor((hash(c, day) / BUSY) * 4));
        const pulse = 0.5 + 0.5 * Math.max(0, Math.sin(seconds * 0.6 + hash(c, day, 3) * 6.28));
        const side = 1 - Math.min(1, Math.abs(point(z0, c).x - cx) / radius) ** 2 * 0.7;
        ground.globalAlpha = Math.min(
          1,
          light * pulse * side * GREEN_THROUGH_AIR * (GREEN_LIGHT[level] ?? 1),
        );
        ground.fillStyle = GREENS[level] ?? GREENS[0]!;
        ground.beginPath();
        quad(z0, z1, c);
        ground.fill();
        ground.globalAlpha = 1;
      }
    }

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();
    ctx.filter = `blur(${GROUND_BLUR}px)`;
    ctx.drawImage(groundCanvas, 0, 0, width, height);
    ctx.filter = 'none';

    // Clouds, between you and the surface: soft and pale, flattened by the same perspective, and
    // coming toward you a little faster than the ground under them.
    const cloudTravel = (seconds * SPEED * CLOUD_SPEED) / CLOUD_ROWS;
    const cloudPassed = Math.floor(cloudTravel);
    const cloudStep = cloudTravel - cloudPassed;
    // Born far beyond the rim, where they can't be seen, and coming into view slowly: no cloud
    // ever appears at once.
    const cloudFarthest = farthest * 3;
    const cloudRows = Math.ceil((cloudFarthest - nearest) / CLOUD_ROWS) + 2;
    for (let k = cloudRows; k >= -1; k--) {
      const z = nearest + (k - cloudStep) * CLOUD_ROWS;
      if (z <= 0.3 || z > cloudFarthest) continue;
      const band = k + cloudPassed;
      const inFromRim = VIEW / z;
      const ringRadius = radius - inFromRim;
      const toColumn = (x: number) =>
        (Math.asin(Math.max(-1, Math.min(1, (x - cx) / ringRadius))) * ringRadius * z) / ACROSS;
      const cloudDrift = drift * CLOUD_SPEED;
      const first = Math.floor((toColumn(0) - cloudDrift) / CLOUD_COLUMNS) - 2;
      const last = Math.ceil((toColumn(width) - cloudDrift) / CLOUD_COLUMNS) + 2;
      for (let j = first; j <= last; j++) {
        if (hash(j, band, 11) > CLOUDY) continue;
        const c = (j + hash(j, band, 12)) * CLOUD_COLUMNS;
        const at = point(z, c, cloudDrift);
        const wide = ((7 + hash(j, band, 13) * 12) * ACROSS) / z;
        // As flat as the days there are: a day's height over its width.
        const flat = Math.min(1, VIEW / (ACROSS * z));
        const angle = Math.atan2(at.x - cx, cy - at.y);
        const emerging = smooth(Math.min(1, inFromRim / CLOUD_EMERGING));
        const thickness = (0.07 + hash(j, band, 14) * 0.09) * emerging;
        if (thickness < 0.004) continue;
        ctx.save();
        ctx.translate(at.x, at.y);
        ctx.rotate(angle);
        ctx.scale(1, flat);
        const cloud = ctx.createRadialGradient(0, 0, 0, 0, 0, wide);
        cloud.addColorStop(0, `rgba(${AIR}, ${thickness})`);
        cloud.addColorStop(0.55, `rgba(${AIR}, ${thickness * 0.45})`);
        cloud.addColorStop(1, `rgba(${AIR}, 0)`);
        ctx.fillStyle = cloud;
        ctx.fillRect(-wide, -wide, wide * 2, wide * 2);
        ctx.restore();
      }
    }

    // The air: a haze over all of it, thin where the surface faces you, thick at the rim.
    const deep = Math.max(1, height - rim);
    const air = ctx.createRadialGradient(cx, cy, Math.max(0, radius - deep), cx, cy, radius);
    air.addColorStop(0, `rgba(${AIR}, 0.02)`);
    air.addColorStop(0.7, `rgba(${AIR}, 0.06)`);
    air.addColorStop(0.92, `rgba(${AIR}, 0.12)`);
    air.addColorStop(0.97, `rgba(${DAWN}, 0.11)`);
    air.addColorStop(1, `rgba(${DAWN}, 0.12)`);
    ctx.fillStyle = air;
    ctx.fillRect(0, rim, width, height - rim);
    ctx.restore();

    // A sun behind the planet, rising over its rim at the top: a faint red light spreading into space
    // around it, brightest where it peeks over the edge, and breathing slowly. Only outside the planet:
    // it's behind it.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.arc(cx, cy, radius, 0, Math.PI * 2, true);
    ctx.clip('evenodd');
    const breath = SUN_BREATH_LOW + (1 - SUN_BREATH_LOW) * (0.5 + 0.5 * Math.sin(seconds * SUN_BREATH));
    ctx.translate(cx, rim);
    ctx.scale(1, SUN_FLAT);
    const sun = ctx.createRadialGradient(0, 0, 0, 0, 0, SUN_REACH);
    sun.addColorStop(0, `rgba(${SUN_CORE}, ${0.42 * breath})`);
    sun.addColorStop(0.06, `rgba(${SUN}, ${0.3 * breath})`);
    sun.addColorStop(0.3, `rgba(${SUN}, ${0.11 * breath})`);
    sun.addColorStop(1, `rgba(${SUN}, 0)`);
    ctx.fillStyle = sun;
    ctx.fillRect(-SUN_REACH, -SUN_REACH, SUN_REACH * 2, SUN_REACH * 2);
    ctx.restore();

    // The air doesn't end at the rim: it thins out into space over a short way, so the planet's edge
    // is soft, not a line.
    const outer = ctx.createRadialGradient(cx, cy, radius - 1, cx, cy, radius + OUTER_AIR);
    outer.addColorStop(0, `rgba(${DAWN}, 0.12)`);
    outer.addColorStop(0.3, `rgba(${DAWN}, 0.05)`);
    outer.addColorStop(1, `rgba(${DAWN}, 0)`);
    ctx.fillStyle = outer;
    ctx.fillRect(0, Math.max(0, rim - OUTER_AIR), width, height);

    /** One day, from row `z0` to `z1`, in column `c`. */
    function quad(z0: number, z1: number, c: number) {
      const left = c - 0.5 + GAP / 2;
      const right = c + 0.5 - GAP / 2;
      const p = point(z0, left);
      const q = point(z0, right);
      const s = point(z1, right);
      const t = point(z1, left);
      ground!.moveTo(p.x, p.y);
      ground!.lineTo(q.x, q.y);
      ground!.lineTo(s.x, s.y);
      ground!.lineTo(t.x, t.y);
      ground!.closePath();
    }
  };

  // It turns slowly: thirty frames a second show it as smoothly as sixty, for half the work.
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
  new ResizeObserver(() => {
    resize();
    start();
  }).observe(canvas);
  // Nothing drawn while it's off the screen, or the tab is hidden.
  new IntersectionObserver(([entry]) => {
    shown = Boolean(entry?.isIntersecting);
    start();
  }).observe(canvas);
  document.addEventListener('visibilitychange', () =>
    document.hidden ? cancelAnimationFrame(frame) : start(),
  );
}
