// The landing's story of what Matter is made of, as a place for each grain at each moment: three
// quarks, each a bright core with its grains in orbit; gluons, streams of grains that leave one
// quark for another and stay flowing; and matter, the three bound, their grains falling into one
// shared orbit as the last bond closes. Particles.tsx draws it; nothing here touches the page.

/** The drawing's own units: everything is laid out in a box this size, then scaled to fit. */
export const WIDTH = 160;
export const HEIGHT = 100;

type Point = readonly [number, number];
export const QUARKS = 3;
/** Each gluon's ends, by quark (red, green, blue): red–blue, blue–green, green–red. */
const PAIRS: readonly (readonly [number, number])[] = [
  [0, 2],
  [2, 1],
  [1, 0],
];

/** Where the quarks sit, and how much of each gluon is drawn, in one step. */
interface Layout {
  quarks: readonly Point[];
  gluons: readonly number[];
}

/** The story's three steps: quarks, a gluon, Matter, about the drawing's middle. */
const STEPS: readonly Layout[] = [
  {
    quarks: [
      [34, 70],
      [80, 24],
      [126, 66],
    ],
    gluons: [0, 0, 0],
  },
  {
    quarks: [
      [46, 44],
      [80, 84],
      [114, 44],
    ],
    gluons: [1, 0, 0],
  },
  {
    quarks: [
      [80, 28],
      [54, 70],
      [106, 70],
    ],
    gluons: [1, 1, 1],
  },
];

/** Where the story is once its last bond has closed: from here on, matter forms. */
export const BOUND = 1.92;

const clamp = (v: number) => Math.max(0, Math.min(1, v));
const ease = (t: number) => t * t * (3 - 2 * t);
/** Quintic: no jump in speed or acceleration at either end. */
export const smooth = (t: number) => {
  const x = clamp(t);
  return x * x * x * (10 + x * (-15 + 6 * x));
};

/** The layout `position` of the way through the story: 0 is the first step, 1 the second. */
export function layoutAt(position: number): Layout {
  const clamped = Math.max(0, Math.min(STEPS.length - 1, position));
  const index = Math.min(STEPS.length - 2, Math.floor(clamped));
  const t = ease(clamped - index);
  const from = STEPS[index] as Layout;
  const to = STEPS[index + 1] as Layout;
  return {
    quarks: from.quarks.map((a, q) => {
      const b = to.quarks[q] as Point;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] as const;
    }),
    gluons: from.gluons.map((a, p) => a + ((to.gluons[p] as number) - a) * t),
  };
}

/** How many grains each part takes: orbiting each quark, along each gluon, and loose dust. */
const ORBITING = 90;
const ALONG = 150;
const DUST = 70;
/** A quark's orbits, in units: the nearest and the farthest, flattened and turned as if seen at a
 * slant, each quark its own way. */
const ORBIT = { near: 4.6, far: 16, flat: 0.55 } as const;
const TILTS = [0.5, -0.35, 1.1] as const;
/** The shared orbit matter's grains fall into, around the three: its size in units, and how fast
 * it turns, radians a second. */
const SHARED = { x: 37, y: 31, speed: 0.4 } as const;
/** How many waves a gluon carries and how far across they go, in units; how fast the waves run and
 * the light flows from one end to the other. */
const WAVE = { count: 6, swing: 2.4, speed: 2.8 } as const;
const FLOW = { pulses: 2, speed: 0.55 } as const;

export type Role =
  | {
      kind: "quark";
      quark: number;
      radius: number;
      phase: number;
      speed: number;
      /** Whether it joins the shared orbit once matter forms; the rest stay with their core. */
      shares: boolean;
    }
  | { kind: "gluon"; pair: number; share: number; across: number }
  | { kind: "dust"; x: number; y: number };

export function rolesOf(random: () => number): Role[] {
  const roles: Role[] = [];
  for (let quark = 0; quark < QUARKS; quark++)
    for (let k = 0; k < ORBITING; k++) {
      // more near the core than far: a bright heart, thinning out
      const radius = ORBIT.near + (ORBIT.far - ORBIT.near) * random() ** 1.6;
      roles.push({
        kind: "quark",
        quark,
        radius,
        phase: random() * Math.PI * 2,
        // Kepler's way: the near ones go round faster
        speed: (1.6 * (ORBIT.near / radius) ** 1.5 + 0.35) * (quark === 1 ? -1 : 1),
        shares: k % 3 !== 0,
      });
    }
  const normal = () => (random() + random() + random() - 1.5) / 1.5;
  for (let pair = 0; pair < PAIRS.length; pair++)
    for (let k = 0; k < ALONG; k++)
      roles.push({ kind: "gluon", pair, share: (k + random()) / ALONG, across: normal() * 0.5 });
  for (let k = 0; k < DUST; k++)
    roles.push({ kind: "dust", x: random() * WIDTH, y: random() * HEIGHT });
  return roles;
}

/** Where a grain belongs, in units, how bright it is to be, and whether it is drawn there. */
export interface Place {
  x: number;
  y: number;
  light: number;
}

/** The story at `position`, `clock` seconds into the field's own time, `formed` of the way into
 * matter's shared orbit (0 until the last bond closes). */
export function placeOf(role: Role, position: number, clock: number, formed: number): Place {
  const layout = layoutAt(position);
  if (role.kind === "dust") return { x: role.x, y: role.y, light: 0.1 };
  if (role.kind === "quark") {
    const [cx, cy] = layout.quarks[role.quark] as Point;
    const angle = role.phase + clock * role.speed;
    const tilt = TILTS[role.quark] ?? 0;
    const ox = Math.cos(angle) * role.radius;
    const oy = Math.sin(angle) * role.radius * ORBIT.flat;
    const own = {
      x: cx + ox * Math.cos(tilt) - oy * Math.sin(tilt),
      y: cy + ox * Math.sin(tilt) + oy * Math.cos(tilt),
    };
    const joined = role.shares ? formed : 0;
    if (joined <= 0) return { ...own, light: 0.72 };
    const [gx, gy] = centreOf(layout.quarks);
    const around = role.phase + clock * SHARED.speed;
    // each keeps a little of its own orbit's distance, so the shared one is a band, not a line
    const band = 0.9 + (role.radius / ORBIT.far) * 0.16;
    const ring = {
      x: gx + Math.cos(around) * SHARED.x * band,
      y: gy + Math.sin(around) * SHARED.y * band,
    };
    return {
      x: own.x + (ring.x - own.x) * joined,
      y: own.y + (ring.y - own.y) * joined,
      light: 0.72 + 0.1 * joined,
    };
  }
  const [from, to] = PAIRS[role.pair] as readonly [number, number];
  const a = layout.quarks[from] as Point;
  const b = layout.quarks[to] as Point;
  const shown = layout.gluons[role.pair] as number;
  if (role.share > shown) return { x: a[0], y: a[1], light: 0 };
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  // from the edge of one quark's nearest orbits to the other's
  const edge = ORBIT.near / length;
  const along = edge + role.share * (1 - 2 * edge);
  const wave =
    Math.sin(role.share * WAVE.count * Math.PI * 2 - clock * WAVE.speed) * WAVE.swing + role.across;
  const ux = (b[0] - a[0]) / length;
  const uy = (b[1] - a[1]) / length;
  // light runs down it from the first quark to the second, so the stream reads as flowing
  const pulse = Math.max(
    0,
    Math.cos(Math.PI * 2 * (role.share * FLOW.pulses - clock * FLOW.speed)),
  );
  return {
    x: a[0] + (b[0] - a[0]) * along - uy * wave,
    y: a[1] + (b[1] - a[1]) * along + ux * wave,
    light: 0.28 + 0.6 * pulse ** 6,
  };
}

/** Where a gluon's grains leave from: the middle of its first quark. */
export function sourceOf(role: Role & { kind: "gluon" }, position: number): Point {
  const [from] = PAIRS[role.pair] as readonly [number, number];
  return layoutAt(position).quarks[from] as Point;
}

/** The middle of the three. */
export function centreOf(quarks: readonly Point[]): Point {
  let x = 0;
  let y = 0;
  for (const [qx, qy] of quarks) {
    x += qx / quarks.length;
    y += qy / quarks.length;
  }
  return [x, y];
}
