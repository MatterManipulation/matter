import { pixelArt } from "@matter/ui";
import type { ThemePalette } from "../sdk/appearance.ts";
import { fromOklch, hueOf, mix, rgb } from "../sdk/color.ts";
import { logoColors } from "../sdk/logo.ts";

/** The mark's width at rest on the stage, in CSS pixels, while the first
 * open holds the screen; the title row's is the person's (`MARK_SIZE`). */
export const STAGE_MARK_WIDTH = 112;

/** What the mark shows. Its shape says what Matter is doing: a spiral galaxy
 * turning at rest, a black hole while the agent works, a pulsar sweeping its
 * beams while something waits for the person, a star whose flares follow the
 * voice while dictation listens. Its colour says whether Matter needs them:
 * the accent, or the warning or danger colour, and red while dictation listens. */
export type Shape = "galaxy" | "blackHole" | "pulsar" | "star";
export type Ink = "accent" | "warn" | "danger";
const SHAPES: readonly Shape[] = ["galaxy", "blackHole", "pulsar", "star"];

export interface MarkState {
  /** Matter's agent is on a turn. */
  working: boolean;
  /** The agent or a quark is waiting for the person to answer, or the small
   * bar says an install `failed`. */
  waiting: boolean | "failed";
  /** A quark has a notification the person hasn't seen yet. */
  notified: boolean;
  /** Something is wrong that can wait for the menu: a quark that failed
   * (`danger`), or one that needs setup or another service problem (`warn`). */
  trouble: "warn" | "danger" | undefined;
  /** The pointer is on it, or its menu is open. */
  pointing: boolean;
  /** Dictation is listening to the person, or writing what it heard. */
  dictation: "listening" | "writing" | undefined;
}

export function shapeFor({ working, waiting, dictation }: MarkState): Shape {
  // The person is speaking to Matter: that is what it shows, until it writes.
  if (dictation) return "star";
  if (waiting) return "pulsar";
  return working ? "blackHole" : "galaxy";
}

export function inkFor({ waiting, notified, trouble, dictation }: MarkState): Ink {
  // Red while the microphone is open, as dictation's card and ring are.
  if (dictation) return dictation === "listening" ? "danger" : "accent";
  if (waiting) return waiting === "failed" ? "danger" : "warn";
  return trouble ?? (notified ? "warn" : "accent");
}

/** How much larger than at rest it shows: with the pointer on it or its menu
 * open, a third; otherwise as it rests. */
export function growthFor({ pointing }: MarkState): number {
  return pointing ? 1.3 : 1;
}

/** Room above the shapes in CSS pixels, so a black hole's arch and every glow
 * stay on the canvas. */
const PAD = 4;
/** The shapes fill a box x ±1, y ±0.5 of `unit`; the arch over a black hole
 * reaches up to this much of it. */
const REACH_UP = 0.47;
const REACH_DOWN = 0.55;
/** The largest growth, which sizes the canvas. */
const MOST = 1.3;
/** Where the dots' extent starts below the canvas's top. */
const EXTENT_TOP = 2;

/** Where the mark draws for a width at rest: its canvas in CSS pixels, and
 * for a growth the unit its shapes are drawn at and their centre. */
export function markLayout(width: number, growth: number) {
  const half = width / 2;
  const unit = half * growth;
  return {
    canvas: {
      width: Math.ceil(width * MOST * 1.12),
      height: Math.ceil(PAD + half * MOST * (REACH_UP + REACH_DOWN) + 6),
    },
    unit,
    centre: { y: PAD + unit * REACH_UP },
    /** Where its dots can be for a growth, from the canvas's top: every dot
     * of every shape, its glow included. */
    extent: {
      top: EXTENT_TOP,
      width: Math.round(width * 1.07 * growth),
      height: Math.ceil(PAD + unit * (REACH_UP + REACH_DOWN) - EXTENT_TOP),
    },
  };
}

/** Where the mark takes the pointer: its extent within the title row, `row`
 * pixels high. Below the row it is drawn over the windows, and they take
 * every click there, a window's own close button among them. */
export function markHit(width: number, growth: number, row: number) {
  const { extent } = markLayout(width, growth);
  return { ...extent, height: Math.min(extent.height, row - extent.top) };
}

/** How far below its canvas's top the mark's shapes reach at their largest
 * growth, so its menu and the requests waiting for the person hang from it. */
export function markFoot(width: number): number {
  const { centre, unit } = markLayout(width, MOST);
  return centre.y + unit * 0.5;
}

/** Where what drops from the mark on the stage starts, in CSS pixels from the
 * window's top: just below it at its largest. */
export const STAGE_MARK_DROP = Math.round(markFoot(STAGE_MARK_WIDTH) + 8);

interface Particle {
  /** Where it is along a stream (0–1), its lane across it (−1–1), its depth
   * jitter, speed, size and brightness, and a phase: fixed per particle. */
  s: number;
  lane: number;
  depth: number;
  speed: number;
  size: number;
  b: number;
  phase: number;
  /** Where it shows now, in the box: x, y, depth z, light l (0–1), and how
   * much it is the pulsar's, whose particles are light even on a light
   * theme (0–1): it changes along the stream as the shape does. */
  x: number;
  y: number;
  z: number;
  l: number;
  lit: number;
  ink: Ink;
  /** The colour it showed when the colour last changed. */
  inkFrom: Ink;
  /** Where it was when the shape last changed. */
  from: { x: number; y: number; z: number; l: number; lit: number };
}

interface Placed {
  x: number;
  y: number;
  z: number;
  l: number;
}

const frac = (value: number) => value - Math.floor(value);

/** The black hole: disk units to the box, its horizon, and where its disk's
 * matter starts its fall and where it goes in, in disk units. */
const HOLE = { scale: 0.26, horizon: 1, rim: 3.1, edge: 1.25 } as const;
/** How fast the disk's matter falls, in cycles a second at speed 1. */
const INFALL = 0.045;
/** The angle the disk's matter turns through as it falls from `r` to the edge
 * is `factor` × (r^-0.5 − rim^-0.5); a whole fall turns it through `turn`. */
const ORBIT = (() => {
  const factor = 4.8 / ((HOLE.rim - HOLE.edge) * INFALL);
  return { factor, turn: factor * (HOLE.edge ** -0.5 - HOLE.rim ** -0.5) };
})();

/** The pulsar: how far its beams' one axis leans from the level, in
 * radians, and seconds from one beat to the next. */
const PULSAR = { lean: 0.42, beat: 2 } as const;
/** How bright the pulsar's beat is at `t` (0–1): a short swell, then a long
 * rest; brightest at 0 and on every beat after, so held still it shows lit. */
const beat = (t: number) => (0.5 + 0.5 * Math.cos(2 * Math.PI * frac(t / PULSAR.beat))) ** 2;

/** The star's radius, and how far up or down it may reach: the mark's canvas
 * is wide and short, so its flares reach furthest to the sides. */
const STAR = { radius: 0.24, room: 0.42, wide: 0.95 } as const;
/** How many flares loop up from the star's surface. */
const FLARES = 4;
/** How far a point at `angle` may be from the star's centre and stay on the canvas. */
const starRoom = (angle: number) =>
  Math.min(STAR.wide, STAR.room / Math.max(1e-3, Math.abs(Math.sin(angle))));

/** Where particle `p` is at time `t` (seconds) in each shape; `voice` is how
 * loud the person is speaking (0–1), which only the star hears. */
const PLACE: Record<Shape, (p: Particle, t: number, voice: number) => Placed> = {
  // Two arms streaming out from a bright bulge, the disk seen from a little
  // above. The arms turn as one, so the spiral keeps its shape however long
  // Matter runs: turning each radius at its own speed winds it into rings
  // within a minute. Only the bulge, which has no shape to lose, turns faster.
  // Most of an arm's stars keep to its spine, lit brightest, so each arm reads
  // as one bright curve whatever the size, fading toward its tip.
  galaxy(p, t) {
    if (p.b < 0.22) {
      const r = 0.025 + 0.17 * p.s ** 1.5;
      const theta = p.phase + t * (0.35 / (r + 0.25));
      const y = r * Math.sin(theta);
      return {
        x: r * Math.cos(theta),
        y: y * 0.4 + p.lane * 0.05 * (1 - r / 0.2),
        z: -y * 0.9,
        l: 1 - 1.5 * r,
      };
    }
    const r = 0.17 + 0.83 * frac(p.s + t * 0.015 * p.speed);
    const off = p.depth * Math.abs(p.depth);
    const theta = (p.lane > 0 ? 0 : Math.PI) + Math.log(r / 0.12) / 0.42 + off * 0.45 + t * 0.3;
    const y = r * Math.sin(theta);
    return {
      x: r * Math.cos(theta),
      y: y * 0.4,
      z: -y * 0.9,
      // Dimmer where an arm leaves the bulge, so the two read as an S, not a ring.
      l:
        (0.92 - 0.35 * r) *
        (1 - 0.6 * Math.abs(off)) *
        (0.8 + 0.2 * p.b) *
        (0.5 + 0.5 * Math.min(1, (r - 0.17) / 0.2)),
    };
  },
  // An accretion disk nearly edge-on, spiralling in; its far side's light
  // bends into an arch over the hole, a few particles into a fainter one
  // under it; the side coming toward the viewer is brighter.
  blackHole(p, t) {
    const cycle = p.s + t * INFALL * p.speed;
    const k = frac(cycle);
    const r = HOLE.rim - (HOLE.rim - HOLE.edge) * k;
    // The angle is the orbital speed, 2.4 / r^1.5, summed along the fall:
    // turning it at the speed of where it is now times the time since the
    // window opened would add a spin that grows with that time.
    const theta =
      p.phase + Math.floor(cycle) * ORBIT.turn + ORBIT.factor * (r ** -0.5 - HOLE.rim ** -0.5);
    const tilt = 0.2;
    let x = r * Math.cos(theta);
    const depth = r * Math.sin(theta);
    let y = depth * Math.sin(tilt) + p.lane * 0.05 * r;
    const z = depth * Math.cos(tilt);
    if (z < 0) {
      const rho = HOLE.horizon * 1.12 + (r - HOLE.edge) * 0.35;
      x *= rho / r;
      const arc = Math.sqrt(Math.max(0, rho * rho - x * x));
      y = p.b < 0.2 ? arc * 0.85 : -arc;
    }
    return {
      x: x * HOLE.scale,
      y: y * HOLE.scale,
      z,
      l: Math.min(1, (0.3 + 0.8 * (HOLE.edge / r)) * (0.7 + 0.45 * Math.max(0, Math.cos(theta)))),
    };
  },
  // A beacon: a dense, bright body with two beams on one leaning axis,
  // tapering to points. Nothing turns; the light beats, as a lighthouse
  // seen from far: the body swells, and a wave of light runs out along the
  // beams, then rests. Its particles stream outward along them.
  pulsar(p, t) {
    const swell = beat(t);
    if (p.b < 0.3) {
      const r = 0.105 * Math.sqrt(p.s) * (1 + 0.15 * swell);
      return {
        x: r * Math.cos(p.phase),
        y: r * Math.sin(p.phase) * 0.9,
        z: 0.2 * p.lane,
        l: 0.85 + 0.15 * swell,
      };
    }
    const side = p.lane > 0 ? 1 : -1;
    const d = frac(p.s + t * 0.3 * p.speed);
    const along = side * (0.07 + 0.6 * (1 + 0.08 * swell) * d);
    const across = 0.07 * (1 - d) ** 1.5 * (1 + 0.4 * swell) * p.depth * Math.abs(p.depth);
    // The beat reaches each point of a beam a little after the body.
    const wave = beat(t - Math.abs(along) * 0.5);
    return {
      x: along * Math.cos(PULSAR.lean) + across * Math.sin(PULSAR.lean),
      y: -along * Math.sin(PULSAR.lean) + across * Math.cos(PULSAR.lean),
      z: 0.1 * p.depth,
      l: Math.min(1, (1 - 0.7 * d) * (0.6 + 0.45 * wave)),
    };
  },
  // A star while dictation listens: a shimmering disc in a faint corona,
  // with flares looping up from its surface as high as the voice is loud,
  // and settling back onto it in the pauses.
  star(p, t, voice) {
    const { radius } = STAR;
    if (p.b < 0.5) {
      const r = radius * Math.sqrt(p.s);
      const theta = p.phase + t * 0.25;
      return {
        x: r * Math.cos(theta),
        y: r * Math.sin(theta),
        z: 0.2 * p.lane,
        // Bright through, brightest at the centre, its surface shimmering.
        l: 0.85 + 0.15 * (1 - p.s) * (0.6 + 0.4 * Math.sin(p.phase + t * 3 * p.speed)),
      };
    }
    if (p.b < 0.65) {
      // The corona: lit even in silence, so the star reads as listening.
      const out = frac(p.s + t * 0.2 * p.speed);
      const theta = p.phase + t * 0.15 * p.speed;
      const r = Math.min(radius * (1.08 + 0.35 * out) * (1 + 0.35 * voice), starRoom(theta));
      return {
        x: r * Math.cos(theta),
        y: r * Math.sin(theta),
        z: p.lane,
        l: (0.35 + 0.4 * (1 - out)) * (0.75 + 0.25 * voice),
      };
    }
    // Each flare is an arch from one point of the surface to another, drifting
    // round the star; its particles run along it. In silence the flares stay
    // low and breathe; with the voice they leap, furthest to the sides.
    const flare = Math.floor(frac(p.phase / 7) * FLARES);
    const base = (flare / FLARES) * 2 * Math.PI + 0.5 * Math.sin(t * 0.3 + flare);
    const along = frac(p.s + t * 0.6 * p.speed);
    const swell = 0.6 + 0.4 * Math.sin(flare * 2.3 + t * 1.7);
    const breath = 0.3 + 0.12 * Math.sin(t * 1.6 + flare * 1.9);
    const height = radius * (breath + 2.6 * voice * swell);
    const angle = base + 0.55 * (along - 0.5);
    const arch = Math.sin(Math.PI * along);
    const r = Math.min(radius + height * arch, starRoom(angle));
    return {
      x: r * Math.cos(angle),
      y: r * Math.sin(angle),
      z: 0.3 * p.lane,
      l: 0.45 + 0.55 * Math.max(0.3, voice) * arch,
    };
  },
};

/** Seconds a particle takes to reach a new shape, after its turn in the stream. */
const MORPH = 1.3;
/** Seconds from the head of the streams to their tail: a turn or a new colour
 * reaches each particle after its share of it. */
const TAIL = 0.55;
const GROW = 0.6;
const ease = (k: number) =>
  k <= 0 ? 0 : k >= 1 ? 1 : k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;

export interface Streams {
  particles: Particle[];
  /** The same particles back to front, sorted again in place each frame:
   * from one frame to the next it hardly changes, so that costs little. */
  depth: Particle[];
  shape: Shape;
  /** When the shape began. */
  since: number;
  /** The colour, and the one before it, which the streams carry along until
   * the new one has run down them. */
  ink: { from: Ink; to: Ink; since: number };
  /** How much each shape showed when the shape last changed (0–1), so its
   * solid part (the black hole's disc, the galaxy's bulge, the pulsar's body)
   * fades from what shows. */
  shown: { from: Record<Shape, number>; since: number };
  growth: { from: number; to: number; since: number };
  /** How loud the person is speaking (0–1), as the star shows it: up at once,
   * down gently. */
  voice: number;
}

/** How many dots the mark has. */
export const MARK_DOTS = 300;

/** The mark's particles, the same every start, at rest at `t`. */
export function createStreams(t: number): Streams {
  const next = pixelArt.seeded(0x5eed);
  const particles = Array.from({ length: MARK_DOTS }, () => {
    const particle: Particle = {
      s: next(),
      lane: next() * 2 - 1,
      depth: next() * 2 - 1,
      speed: 0.7 + next() * 0.6,
      size: next(),
      b: next(),
      phase: next() * 1000,
      x: 0,
      y: 0,
      z: 0,
      l: 0,
      ink: "accent",
      inkFrom: "accent",
      lit: 0,
      from: { x: 0, y: 0, z: 0, l: 0, lit: 0 },
    };
    const at = PLACE.galaxy(particle, t, 0);
    Object.assign(particle, at, { from: { ...at, lit: 0 } });
    return particle;
  });
  return {
    particles,
    depth: [...particles],
    shape: "galaxy",
    since: t,
    ink: { from: "accent", to: "accent", since: t },
    shown: { from: only("galaxy"), since: t },
    growth: { from: 1, to: 1, since: t },
    voice: 0,
  };
}

/** Starts the streams toward `shape`, `ink` and `growth` at `t`, from what
 * shows now: a turn mid-way flows on from where each particle is, in the
 * colour it has, and the hole from how much of it shows. */
export function turnTo(
  streams: Streams,
  { shape, ink, growth }: { shape: Shape; ink: Ink; growth: number },
  t: number,
): void {
  if (growth !== streams.growth.to)
    streams.growth = { from: growthAt(streams, t), to: growth, since: t };
  if (ink !== streams.ink.to) {
    for (const p of streams.particles) p.inkFrom = p.ink;
    const most = inkShare(streams, t) < 0.5 ? streams.ink.from : streams.ink.to;
    streams.ink = { from: most, to: ink, since: t };
  }
  if (shape === streams.shape) return;
  for (const p of streams.particles) p.from = { x: p.x, y: p.y, z: p.z, l: p.l, lit: p.lit };
  streams.shown = { from: shownAt(streams, t), since: t };
  streams.shape = shape;
  streams.since = t;
}

/** What the streams were turning to is what they are at `t`: whoever sees
 * them next sees that, and not the flow there. */
export function arrive(streams: Streams, t: number): void {
  const since = t - TAIL - MORPH;
  streams.since = since;
  streams.ink = { ...streams.ink, since };
  streams.shown = { ...streams.shown, since };
  streams.growth = { ...streams.growth, since };
}

/** Whether every turn, colour and growth has flowed by `t`: what moves after is
 * the shape's own motion. */
export const settled = ({ since, ink, growth }: Streams, t: number): boolean =>
  t - Math.max(since, ink.since, growth.since) >= TAIL + MORPH;

const only = (shape: Shape): Record<Shape, number> => ({
  galaxy: 0,
  blackHole: 0,
  pulsar: 0,
  star: 0,
  [shape]: 1,
});

/** How far a new colour has run down the streams (0–1). */
const inkShare = ({ ink }: Streams, t: number) => Math.max(0, Math.min(1, (t - ink.since) / TAIL));

function growthAt({ growth }: Streams, t: number): number {
  return growth.from + (growth.to - growth.from) * ease((t - growth.since) / GROW);
}

/** How much each shape shows: a shape's solid part appears as its particles
 * form it, and goes faster. */
function shownAt({ shape, shown }: Streams, t: number): Record<Shape, number> {
  const at = only(shape);
  for (const each of SHAPES) {
    const from = shown.from[each];
    const to = at[each];
    at[each] = from + (to - from) * ease((t - shown.since) / (to > from ? MORPH : GROW));
  }
  return at;
}

/** One frame of the mark, in the order it paints: its glow, then the dots
 * back to front, with the black hole's disc between those behind it and those
 * in front. */
export interface Frame {
  growth: number;
  /** How much each shape shows (0–1): the black hole's disc and each shape's
   * glow appear and go with it. */
  shown: Readonly<Record<Shape, number>>;
  /** The index in `dots` from which the dots are in front of the hole. */
  front: number;
  dots: readonly Particle[];
  /** The light at the mark's heart, behind every dot, in the colour the
   * streams carry, and the one before while it runs down them. */
  glows: readonly Glow[];
}

/** A soft light at the mark's centre: its size across, in units, and how
 * bright it is (0–1). */
export interface Glow {
  size: number;
  light: number;
  ink: Ink;
  /** On a light theme, a pale halo rather than ink, where ink would muddy the form. */
  pale: boolean;
}

/** Each shape's glow at `t`: the galaxy's bulge, the pulsar's body swelling
 * with its beat (on a light theme a pale halo, since its ink would be mud),
 * the star's corona swelling with the voice. The black hole has its disc instead. */
const GLOW: Record<Shape, (t: number, voice: number) => Omit<Glow, "ink">> = {
  galaxy: () => ({ size: 0.62, light: 0.55, pale: false }),
  blackHole: () => ({ size: 0, light: 0, pale: false }),
  pulsar: (t) => ({ size: 0.75, light: 0.45 + 0.55 * beat(t), pale: true }),
  star: (_t, voice) => ({ size: 0.95, light: 0.3 + 0.35 * voice, pale: false }),
};

const backToFront = (a: Particle, b: Particle) => a.z - b.z;

/** Moves every particle to time `t`: each flows into the shape along its
 * stream, in its order along it, then moves with it; a new colour runs along
 * the streams the same way. `still` shows the shape formed, at once. */
export function advance(streams: Streams, t: number, still: boolean, voice = 0): Frame {
  // Up at once, down gently, so speech reads as speech and not as flicker.
  streams.voice = Math.max(voice, still ? 0 : streams.voice * 0.85);
  const since = t - streams.since;
  const inkSince = t - streams.ink.since;
  const place = PLACE[streams.shape];
  const lit = streams.shape === "pulsar" ? 1 : 0;
  for (const p of streams.particles) {
    const to = place(p, t, streams.voice);
    const delay = p.s * TAIL;
    const k = still ? 1 : ease((since - delay) / MORPH);
    p.x = p.from.x + (to.x - p.from.x) * k;
    p.y = p.from.y + (to.y - p.from.y) * k;
    p.z = p.from.z + (to.z - p.from.z) * k;
    p.l = p.from.l + (to.l - p.from.l) * k;
    p.lit = p.from.lit + (lit - p.from.lit) * k;
    p.ink = still || inkSince >= delay ? streams.ink.to : p.inkFrom;
  }
  const dots = streams.depth.sort(backToFront);
  const front = dots.findIndex((p) => p.z >= 0);
  const shown = still ? only(streams.shape) : shownAt(streams, t);
  return {
    growth: still ? streams.growth.to : growthAt(streams, t),
    shown,
    front: front < 0 ? dots.length : front,
    dots,
    glows: glowsOf(streams, shown, t, still),
  };
}

/** The glow of each shape as much as it shows, in the colour the streams
 * carry, and the one before while it runs down them. */
function glowsOf(
  streams: Streams,
  shown: Record<Shape, number>,
  t: number,
  still: boolean,
): Glow[] {
  const share = still ? 1 : inkShare(streams, t);
  const { from, to } = streams.ink;
  const glows: Glow[] = [];
  for (const shape of SHAPES) {
    if (shown[shape] <= 0) continue;
    const glow = GLOW[shape](t, streams.voice);
    const light = shown[shape] * glow.light;
    if (light <= 0) continue;
    glows.push({ ...glow, light: light * share, ink: to });
    if (share < 1 && from !== to) glows.push({ ...glow, light: light * (1 - share), ink: from });
  }
  return glows;
}

type Rgb = readonly [number, number, number];

/** The mark's colours: a ramp from faint to bright in the theme's accent, its
 * warning colour and its danger colour, as the logo's (`logoColors`) on a
 * dark theme; on a light one each ramp is ink, faint to deep. Each colour's
 * halo, for a pale glow, and the light the pulsar sheds, which on a light
 * theme is colour, not ink. And the hole and its ring. */
export interface StreamInks {
  light: boolean;
  ramps: Record<Ink, readonly Rgb[]>;
  /** Every colour a dot or glow is painted in, by its step: its ramp's five,
   * its halo (`HALO`), then the five of the light the pulsar sheds (`LIT`). */
  paints: Record<Ink, readonly Rgb[]>;
  hole: Rgb;
  ring: Rgb;
}

export function streamInks(
  palette: ThemePalette,
  status: { warn: string; danger: string },
): StreamInks {
  const light = palette.mode === "light";
  const { tile } = logoColors(palette);
  // A pale glow's colour: on a light theme the colour's own hue made light and
  // clear, which a light ground shows as light where its ink would be mud.
  // The colour at its most saturated: its own hue, at the lightness where
  // sRGB holds the most of it.
  const vivid = (color: string) => {
    const { hue } = hueOf(color);
    const holds = (lightness: number, chroma: number) => {
      const made = hueOf(fromOklch(lightness, chroma, hue));
      const turned = Math.abs(((made.hue - hue + 540) % 360) - 180);
      return Math.abs(made.chroma - chroma) < 0.004 && turned < 2;
    };
    let best = { lightness: 0.7, chroma: 0 };
    for (let lightness = 0.55; lightness <= 0.85; lightness += 0.05) {
      // The most chroma sRGB holds at this lightness, to within 0.005.
      let [low, high] = [0, 0.32];
      while (high - low > 0.005) {
        const mid = (low + high) / 2;
        if (holds(lightness, mid)) low = mid;
        else high = mid;
      }
      if (low > best.chroma) best = { lightness, chroma: low };
    }
    return fromOklch(best.lightness, best.chroma, hue);
  };
  const halo = (color: string) => {
    if (!light) return color;
    const { hue, chroma } = hueOf(color);
    return fromOklch(0.82, Math.max(chroma, 0.12), hue);
  };
  const ramp = (color: string) =>
    (light
      ? [
          mix(color, tile, 0.35),
          mix(color, tile, 0.7),
          color,
          // Deepened, not blackened, so amber stays amber.
          mix(color, "#000000", 0.85),
          mix(color, "#000000", 0.7),
        ]
      : [
          mix(color, tile, 0.3),
          mix(color, "#000000", 0.7),
          color,
          mix(color, "#ffffff", 0.5),
          "#ffffff",
        ]
    ).map(rgb);
  const accent = ramp(palette.accent);
  const warn = ramp(status.warn);
  const danger = ramp(status.danger);
  // A light the pulsar sheds: on a light theme, from its pale halo to the
  // colour at its most saturated, never deeper; on a dark one, its ramp.
  const shed = (color: string, ramp: readonly Rgb[]) => {
    if (!light) return ramp;
    const pale = halo(color);
    const full = vivid(color);
    // The body, the brightest, is the colour full; the beams a shade paler.
    return [pale, mix(full, pale, 0.35), mix(full, pale, 0.6), mix(full, pale, 0.82), full].map(
      rgb,
    );
  };
  const paints = (color: string, ramp: readonly Rgb[]) => [
    ...ramp,
    rgb(halo(color)),
    ...shed(color, ramp),
  ];
  return {
    light,
    ramps: { accent, warn, danger },
    paints: {
      accent: paints(palette.accent, accent),
      warn: paints(status.warn, warn),
      danger: paints(status.danger, danger),
    },
    // On a light theme a near-black of its text, so it reads as a hole, not a grey disc.
    hole: light ? rgb(mix(palette.foreground, "#000000", 0.45)) : [0, 0, 0],
    ring: accent[light ? 4 : 3] as Rgb,
  };
}

/** A dot as painted, in CSS pixels on the mark's canvas: which ink, which of
 * its paints (`StreamInks.paints`), its size and opacity. */
export interface PaintedDot {
  x: number;
  y: number;
  size: number;
  alpha: number;
  ink: Ink;
  step: number;
}

/** A dot to paint into, for a painter that paints every dot in turn. */
export const blankDot = (): PaintedDot => ({
  x: 0,
  y: 0,
  size: 0,
  alpha: 0,
  ink: "accent",
  step: 0,
});

/** Where an ink's paints keep its halo, after its ramp's five steps, and
 * then the five of the light the pulsar sheds. */
const HALO = 5;
const LIT = 6;

/** The colour a painted dot or glow is drawn in. */
export const colorOf = (inks: StreamInks, { ink, step }: PaintedDot): Rgb | undefined =>
  inks.paints[ink][step];

/** How small the mark is drawn (0–1): 1 at 44 wide or less, 0 at 140 or more. */
const smallness = (unit: number) => Math.max(0, Math.min(1, (70 - unit) / 48));

/** `p` as painted: into `into`, or a new dot, on a light theme when `light`.
 * Small is drawn for its size, not scaled: its dots are larger for it and
 * nearer one size, never under a pixel across, and the faint ones fade, so
 * the bright ones carry the form. On a light theme the pulsar's light is
 * colour laid on the ground, so its dots are larger, a full body and rays
 * where a dark ground needs only a fine line. */
export function paintedDot(
  p: Particle,
  unit: number,
  centre: { x: number; y: number },
  into: PaintedDot = blankDot(),
  light = false,
): PaintedDot {
  const lit = p.lit >= 0.5;
  const near = Math.max(-1, Math.min(1, p.z));
  const small = smallness(unit);
  const shine = Math.max(0, Math.min(1, p.l));
  const floor = 0.25 * (1 - 0.6 * small);
  into.x = centre.x + p.x * unit;
  into.y = centre.y + p.y * unit;
  into.size =
    (unit * 0.05 + 0.6 * small) *
    (0.55 + 0.2 * small + (0.7 - 0.2 * small) * p.size) *
    (1 + 0.25 * near) *
    (light && lit ? 1.4 : 1);
  // About shine ** (1 + 0.8 × small), without a power for every dot every frame.
  into.alpha = floor + (1 - floor) * shine * (1 - 0.8 * small * (1 - shine));
  into.ink = p.ink;
  into.step = (lit ? LIT : 0) + Math.min(4, Math.floor(shine * 5));
  return into;
}

/** `glow` as painted, a soft dot in the middle of its ramp, or its halo: on a
 * light theme, where it lays ink rather than light, an ink glow is fainter. */
export function paintedGlow(
  glow: Glow,
  unit: number,
  centre: { x: number; y: number },
  inks: StreamInks,
  into: PaintedDot = blankDot(),
): PaintedDot {
  into.x = centre.x;
  into.y = centre.y;
  into.size = glow.size * unit;
  into.alpha = Math.min(1, glow.light) * (inks.light && !glow.pale ? 0.6 : 1);
  into.ink = glow.ink;
  into.step = glow.pale ? HALO : 2;
  return into;
}

/** The hole's radius and its ring's, for a unit. */
export function holeRadius(unit: number) {
  const radius = unit * HOLE.scale * HOLE.horizon;
  return { radius, ring: radius * 1.12, width: Math.max(1, unit * 0.012) };
}
