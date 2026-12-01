import type { ThemePalette } from "@matter/sdk/window";
import { pixelArt } from "@matter/ui";
import {
  eccentricAnomaly,
  type Orbit,
  orbitOf,
  PLANETS,
  type Planet,
  pointOf,
  type Vector,
} from "./ephemeris.ts";
import { quietLight } from "./quiet.ts";

const { colored, inkList, mix, pack, pick, ramp, rgb, seeded, threshold, tinter, valueNoise } =
  pixelArt;
type InkLayout<Name extends string> = pixelArt.InkLayout<Name>;
type Pixels = pixelArt.Pixels;
type Rgb = pixelArt.Rgb;

/** A year an hour: when Matter `started` every planet stands where it really
 * is, and time then runs 365.25 × 24 times faster, so the Earth rounds the Sun
 * every hour and the others keep their true pace beside it. A Matter still
 * running at midnight starts again from that real day, so the planets are at
 * most 24 years on, where JPL's table, valid to 2050, drifts only slowly. */
export function orreryTime(now: number, started: number): number {
  const date = new Date(now);
  const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const since = Math.max(started, midnight);
  return since + (now - since) * 365.25 * 24;
}

/** The date the planets stand in at `now`, as the corner shows it: year,
 * month and day, a day turning every 3600 / 365.25 seconds, just under ten. */
export function orreryDate(now: number, started: number): string {
  const date = new Date(orreryTime(now, started));
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** CSS pixels per art pixel: finer than the sky's, so the smallest planets
 * show a lit side and Saturn's rings read as rings. */
export const PIXEL = 4;

const RADIANS = Math.PI / 180;
/** Where the system is seen from: this ecliptic longitude and height above the
 * ecliptic, far away, so orbits are ellipses and depth only orders what is in
 * front. From here Saturn's rings, at their true tilt, show open. */
const VIEW = { longitude: 0, elevation: 28 * RADIANS } as const;
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const TOWARD: Vector = [
  Math.cos(VIEW.elevation) * Math.cos(VIEW.longitude),
  Math.cos(VIEW.elevation) * Math.sin(VIEW.longitude),
  Math.sin(VIEW.elevation),
];
const RIGHT: Vector = [-Math.sin(VIEW.longitude), Math.cos(VIEW.longitude), 0];
const UP: Vector = [
  TOWARD[1] * RIGHT[2] - TOWARD[2] * RIGHT[1],
  TOWARD[2] * RIGHT[0] - TOWARD[0] * RIGHT[2],
  TOWARD[0] * RIGHT[1] - TOWARD[1] * RIGHT[0],
];
/** Ecliptic to view: right, down the screen, and toward the viewer. */
const project = (v: Vector): Vector => [dot(v, RIGHT), -dot(v, UP), dot(v, TOWARD)];
/** View back to ecliptic. */
const unproject = ([x, y, z]: Vector): Vector => [
  x * RIGHT[0] - y * UP[0] + z * TOWARD[0],
  x * RIGHT[1] - y * UP[1] + z * TOWARD[1],
  x * RIGHT[2] - y * UP[2] + z * TOWARD[2],
];

/** Saturn's pole (IAU: RA 40.589°, Dec 83.537°) on the J2000 ecliptic. */
const SATURN_POLE: Vector = [0.0855, 0.4624, 0.8825];

/** Orbit sizes can't be to scale, with Neptune 77 times as far out as
 * Mercury. Each orbit is scaled whole, so it keeps its true shape and tilt and
 * the planet its true place on it; only the distances between orbits are
 * compressed, spaced by the logarithm of their size so the crowded inner
 * planets get as much room as the outer ones: Mercury's orbit at `INNER` art
 * pixels, Neptune's at the edge of the view, `MARGIN` inside it. */
const INNER = 26;
const MARGIN = 9;
/** The Sun's disk in art pixels, how far its corona reaches in diameters, and
 * the frames in its loop. */
const SUN = { diameter: 17, corona: 3, frames: 96 } as const;

/** Each planet's size in art pixels, its color, and what marks it. */
const BODIES: Record<
  Planet,
  { diameter: number; color: (palette: ThemePalette) => string; marks?: "belts" | "rings" }
> = {
  mercury: { diameter: 4, color: (p) => mix(p.foreground, p.yellow, 0.75) },
  venus: { diameter: 6, color: (p) => mix(p.yellow, p.foreground, 0.55) },
  earth: { diameter: 6, color: (p) => p.blue },
  mars: { diameter: 5, color: (p) => p.red },
  jupiter: { diameter: 11, color: (p) => mix(p.yellow, p.foreground, 0.5), marks: "belts" },
  saturn: { diameter: 9, color: (p) => mix(p.yellow, p.foreground, 0.5), marks: "rings" },
  uranus: { diameter: 7, color: (p) => p.cyan },
  neptune: { diameter: 7, color: (p) => p.blue },
};
/** Ordered dithering along a line, 4 pixels to a cycle. */
const ALONG = [0.125, 0.625, 0.375, 0.875];
/** Saturn's rings, in planet radii: the C ring, faint enough to see the
 * planet through, from close to it; the bright B ring; and the A ring out to
 * the edge. */
const RINGS = { c: 1.24, b: 1.53, a: 1.95, outer: 2.27 } as const;
/** The date the planets stand in, `right` art pixels in from the end of the
 * title row's room and `top` from the stage's top: in the title row, where no
 * window goes, clear of the window's buttons off a Mac. */
const DATE = { right: 5, top: 2 } as const;
/** Its characters, 3 × 5 art pixels each, row by row. */
const GLYPHS: Record<string, readonly string[]> = {
  "0": [".#.", "#.#", "#.#", "#.#", ".#."],
  "1": [".#.", "##.", ".#.", ".#.", "###"],
  "2": [".#.", "#.#", "..#", ".#.", "###"],
  "3": ["##.", "..#", ".#.", "..#", "##."],
  "4": ["#.#", "#.#", "###", "..#", "..#"],
  "5": ["###", "#..", "##.", "..#", "##."],
  "6": [".##", "#..", "##.", "#.#", ".#."],
  "7": ["###", "..#", ".#.", ".#.", ".#."],
  "8": [".#.", "#.#", ".#.", "#.#", ".#."],
  "9": [".#.", "#.#", ".##", "..#", "##."],
  "-": ["...", "...", "###", "...", "..."],
};

/** `small`: for a small stage, whose words the Sun and the planets lie under. */
function inks(palette: ThemePalette, small: boolean) {
  const { foreground, yellow, red, accent } = palette;
  const tint = tinter(palette);
  type Ink = readonly [color: string, share: number];
  /** Each ink, with the light that lets words read over them all. */
  const lit = (inks: readonly Ink[]) => {
    const light = small ? quietLight(palette, inks) : 1;
    return inks.map(([color, share]) => tint(color, share * light));
  };
  // The Sun's heart is the theme's lightest color, whichever way the theme runs.
  const white = palette.mode === "dark" ? foreground : palette.background;
  const body = (color: string, depth = 1) => {
    const [night, ...day] = lit(
      [0.34, 0.45, 0.65, 0.85].map((share) => [color, share * depth] as const),
    );
    return { night: night as Rgb, day };
  };
  const bodies = Object.fromEntries(
    PLANETS.map((planet) => [planet, body(BODIES[planet].color(palette))]),
  ) as Record<Planet, ReturnType<typeof body>>;
  return {
    bodies,
    // Belts are darker and warmer than the zones between them.
    belt: body(mix(yellow, red, 0.7), 0.72),
    // Paler than Saturn itself, so the rings stand out across it.
    rings: lit(
      [0.3, 0.55, 0.75, 0.9].map((share) => [mix(foreground, yellow, 0.7), share] as const),
    ),
    orbit: [tint(mix(foreground, accent, 0.6), 0.1), tint(mix(foreground, accent, 0.6), 0.17)],
    ground: rgb(palette.darker_background),
    date: tint(foreground, 0.4),
    corona: [tint(yellow, 0.06), tint(yellow, 0.12), tint(yellow, 0.2), tint(yellow, 0.32)],
    // Each band by itself, so the rim keeps clear of the corona.
    disk: (
      [
        [mix(yellow, red, 0.75), 0.7],
        [yellow, 0.82],
        [yellow, 0.94],
        [mix(yellow, white, 0.55), 1],
      ] as const
    ).flatMap((band) => lit([band])),
  };
}

/** A small picture placed on the orrery: `words` are packed colors, 0 where clear. */
interface Sprite {
  x: number;
  y: number;
  width: number;
  height: number;
  words: Uint32Array;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The Sun's loop, a frame per tick of the window's clock, transparent
 * around it: its disk and its corona apart, since a planet behind the Sun
 * shows through the corona but not the disk. */
interface SunLoop {
  disk: Uint32Array[];
  corona: Uint32Array[];
}

/** The Sun's loop as places in its inks (`inkList`): what every theme
 * shares, drawn once. */
const sunDrawing = (() => {
  let drawing: { disk: Uint8Array[]; corona: Uint8Array[] } | undefined;
  return (layout: InkLayout<"disk" | "corona">) => {
    if (drawing) return drawing;
    const radius = SUN.diameter / 2;
    const size = Math.ceil(SUN.diameter * SUN.corona) | 1;
    const noise = valueNoise(seeded(0x51a7));
    const loop: { disk: Uint8Array[]; corona: Uint8Array[] } = { disk: [], corona: [] };
    for (let frame = 0; frame < SUN.frames; frame++) {
      const turn = (frame / SUN.frames) * Math.PI * 2;
      const disk = new Uint8Array(size * size);
      const corona = new Uint8Array(size * size);
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const dither = threshold(x, y);
          const u = x + 0.5 - size / 2;
          const v = y + 0.5 - size / 2;
          const r = Math.hypot(u, v) / radius;
          if (r < 1) {
            // Limb-darkened bands from the rim to the heart. The granulation
            // moves only the edge between the middle two, so the heart and the
            // rim hold still.
            const grain =
              noise(u * 0.9 + Math.cos(turn) * 1.5 + 4, v * 0.9 + Math.sin(turn) * 1.5 + 4) - 0.5;
            const level = 1 - r + (dither - 0.5) * 0.08;
            const boiling = level + grain * 0.14;
            const band = r < 0.36 ? 3 : boiling > 0.42 ? 2 : level > 0.13 ? 1 : 0;
            disk[y * size + x] = layout.disk.first + band;
          } else {
            const angle = Math.atan2(v, u);
            const streamers = noise(
              Math.cos(angle) * 2.2 + Math.cos(turn) * 0.8 + 9,
              Math.sin(angle) * 2.2 + Math.sin(turn) * 0.8 + 9,
            );
            const glow = Math.exp(-(r - 1) * 1.5) * (0.5 + streamers * 0.7);
            if (glow > 0.05 + dither * 0.2)
              corona[y * size + x] = pick(layout.corona, glow, dither);
          }
        }
      loop.disk.push(disk);
      loop.corona.push(corona);
    }
    drawing = loop;
    return drawing;
  };
})();

/** A disk that boils and a corona that breathes, every motion completing
 * whole cycles per loop. Drawn once, then only colored per theme; a resize
 * keeps it. `small` quiets it for a small stage. */
export function paintSun(palette: ThemePalette, small = false): SunLoop {
  const { disk, corona } = inks(palette, small);
  const { layout, words } = inkList({ disk, corona });
  const drawing = sunDrawing(layout);
  const color = (places: Uint8Array) => colored(places, words);
  return { disk: drawing.disk.map(color), corona: drawing.corona.map(color) };
}

/** A planet lit from the Sun along `light` (view space), with its belts or
 * rings. Pixels inside the disk read a sphere's normal; dithering steps the
 * light across the terminator. */
function paintBody(
  planet: Planet,
  light: Vector,
  ink: ReturnType<typeof inks>,
  ringNormal: Vector,
): { width: number; height: number; words: Uint32Array } {
  const { diameter, marks } = BODIES[planet];
  const radius = diameter / 2;
  // Square, and the disk's parity, so the disk sits centered on whole pixels,
  // with a pixel around it for the rim.
  const size = diameter + 2 * Math.ceil(marks === "rings" ? radius * (RINGS.outer - 1) : 0) + 2;
  const [width, height] = [size, size];
  const words = new Uint32Array(width * height);
  /** Pixels within the rings' outer edge, which take no rim. */
  const ringed = new Uint8Array(width * height);
  const own = ink.bodies[planet];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const dither = threshold(x, y);
      const u = x + 0.5 - width / 2;
      const v = y + 0.5 - height / 2;
      // Just inside the circle, so small disks round off: 3 pixels across is a cross.
      const inside = u * u + v * v < radius * radius - 0.3;
      let color: Rgb | undefined;
      if (inside) {
        const normal: Vector = [
          u / radius,
          v / radius,
          Math.sqrt(Math.max(0, 1 - (u * u + v * v) / (radius * radius))),
        ];
        // A pixel of a small disk spans much of it, so the light reaches
        // about a pixel past the terminator.
        const wrap = 0.5 / radius;
        const lambert = (dot(normal, light) + wrap) / (1 + wrap);
        let tones = own;
        if (marks === "belts") {
          const latitude = Math.abs(unproject(normal)[2]);
          if ((latitude > 0.14 && latitude < 0.42) || latitude > 0.78) tones = ink.belt;
        }
        color =
          lambert + (dither - 0.5) * 0.3 < 0.05
            ? tones.night
            : ramp(tones.day, lambert * 1.1, dither);
      }
      if (marks === "rings") {
        // Where the line of sight through this pixel meets the ring plane.
        const point: Vector = [u, v, -(ringNormal[0] * u + ringNormal[1] * v) / ringNormal[2]];
        const distance = Math.hypot(...point) / radius;
        const front = !inside || point[2] > 0;
        if (distance < RINGS.outer) ringed[y * width + x] = 1;
        if (distance > RINGS.c && distance < RINGS.b) {
          // The C ring shows only as a shade across the planet.
          if (inside && front) color = own.night;
        } else if (distance >= RINGS.b && distance < RINGS.outer && front) {
          // The planet's shadow falls across the rings behind it.
          const toward = dot(point, light);
          const off = Math.hypot(...point.map((value, i) => value - toward * (light[i] as number)));
          const shade = toward < 0 && off < radius ? 0 : distance < RINGS.a ? 0.95 : 0.6;
          color = ramp(ink.rings, shade, dither);
        }
      }
      if (color) words[y * width + x] = pack(color);
    }
  // A rim of the ground around the planet and its rings, so one passing
  // another, or an orbit, still reads as a disc of its own.
  const ground = pack(ink.ground);
  const painted = words.slice();
  const at = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height && painted[y * width + x] !== 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (
        !at(x, y) &&
        !ringed[y * width + x] &&
        (at(x - 1, y) || at(x + 1, y) || at(x, y - 1) || at(x, y + 1))
      )
        words[y * width + x] = ground;
  return { width, height, words };
}

interface Orrery {
  pixels: Pixels;
  /** Paints the system at `tick` of the window's clock and answers the
   * rectangles that changed since the last call; the first answers all. */
  draw(tick: number): Rect[];
}

/** The Sun and the eight planets on a `width` × `height` art-pixel canvas,
 * transparent where the stars show through, with the date they stand in.
 * Orbits are painted once, as they are at `now`; `draw` repaints only the Sun,
 * the planets that moved and the date when it turns, a year an hour since
 * Matter `started` (`orreryTime`). */
export function createOrrery(scene: {
  palette: ThemePalette;
  /** `paintSun(palette)`. */
  sun: SunLoop;
  width: number;
  height: number;
  now: number;
  started: number;
  /** Where the title row's room ends, in CSS pixels from the stage's left:
   * off a Mac, the window's buttons may cover the rest. */
  titleRowEnd: number;
  /** How long one of the clock's steps is, in milliseconds. */
  tickMs: number;
  /** The stage is a small one: the planets are quieted, as `sun` is. */
  small?: boolean;
}): Orrery {
  const { palette, sun, width, height, now, started, titleRowEnd, tickMs, small = false } = scene;
  const ink = inks(palette, small);
  const data = new Uint8ClampedArray(width * height * 4);
  const words = new Uint32Array(data.buffer);
  const cx = Math.floor(width / 2) + 0.5;
  const cy = Math.floor(height / 2) + 0.5;
  // Neptune's orbit spans the view, however small the window.
  const outer = Math.max(
    INNER * 2,
    Math.min(cx - MARGIN, (cy - MARGIN) / Math.sin(VIEW.elevation)),
  );
  const orbits = Object.fromEntries(
    PLANETS.map((planet) => [planet, orbitOf(planet, now)]),
  ) as Record<Planet, Orbit>;
  const curve = Math.log;
  const [first, last] = [curve(orbits.mercury.a), curve(orbits.neptune.a)];
  /** Art pixels per AU for each orbit. */
  const scales = Object.fromEntries(
    PLANETS.map((planet) => {
      const { a } = orbits[planet];
      return [planet, (INNER + ((curve(a) - first) / (last - first)) * (outer - INNER)) / a];
    }),
  ) as Record<Planet, number>;
  /** Where a point of an orbit drawn at `scale` lands: canvas x and y, and
   * art pixels toward the viewer from the Sun. */
  const place = (point: Vector, scale: number): Vector => {
    const [x, y, z] = project(point);
    return [cx + x * scale, cy + y * scale, z * scale];
  };

  // The still layer: the orbits, each pixel marked when it lies in front of the Sun.
  const still = new Uint32Array(width * height);
  const front = new Uint8Array(width * height);
  for (const planet of PLANETS) {
    const orbit = orbits[planet];
    const scale = scales[planet];
    const steps = Math.ceil(orbit.a * scale * Math.PI * 6);
    // Pixels are dithered in their order along the orbit rather than by their
    // place on screen, so a long flat run is dotted like the rest.
    let [lastX, lastY, along] = [-1, -1, 0];
    for (let step = 0; step < steps; step++) {
      const [x, y, z] = place(pointOf(orbit, (step / steps) * Math.PI * 2), scale);
      const [px, py] = [Math.floor(x), Math.floor(y)];
      if (px === lastX && py === lastY) continue;
      [lastX, lastY, along] = [px, py, along + 1];
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      // Orbits are lines drawn on space, never on the Sun.
      if (Math.hypot(px + 0.5 - cx, py + 0.5 - cy) < SUN.diameter / 2 + 0.5) continue;
      const nearness = 0.5 + (0.5 * z) / (orbit.a * scale);
      const dither = ALONG[along & 3] as number;
      if (nearness * 0.55 + 0.15 < dither) continue;
      still[py * width + px] = pack(ramp(ink.orbit, nearness, dither));
      front[py * width + px] = z > 0 ? 1 : 0;
    }
  }

  const sunSize = Math.ceil(SUN.diameter * SUN.corona) | 1;
  const sunRect: Rect = {
    x: Math.floor(cx - sunSize / 2 + 0.5),
    y: Math.floor(cy - sunSize / 2 + 0.5),
    width: sunSize,
    height: sunSize,
  };
  const ringNormal = (() => {
    const n = project(SATURN_POLE);
    // Seen from below the ring plane, the normal that faces the viewer.
    return (n[2] < 0 ? [-n[0], -n[1], -n[2]] : n) as Vector;
  })();

  // The planets as last drawn, in `PLANETS` order and back to front.
  let shown: { sprite: Sprite; depth: number }[] | undefined;
  let byDepth: { sprite: Sprite; depth: number }[] = [];
  let frame = 0;
  let date: Sprite | undefined;
  const paintDate = (text: string): Sprite => {
    const characters = [...text].map((character) => GLYPHS[character] ?? []);
    const glyphs = { width: characters.length * 4 - 1, height: 5 };
    const words = new Uint32Array(glyphs.width * glyphs.height);
    const color = pack(ink.date);
    characters.forEach((rows, index) => {
      rows.forEach((row, y) => {
        for (let x = 0; x < 3; x++)
          if (row[x] === "#") words[y * glyphs.width + index * 4 + x] = color;
      });
    });
    const end = Math.min(width, Math.floor(titleRowEnd / PIXEL));
    return { ...glyphs, x: end - DATE.right - glyphs.width, y: DATE.top, words };
  };

  const blit = (sprite: Sprite, rect: Rect) => {
    const x0 = Math.max(rect.x, sprite.x);
    const y0 = Math.max(rect.y, sprite.y);
    const x1 = Math.min(rect.x + rect.width, sprite.x + sprite.width);
    const y1 = Math.min(rect.y + rect.height, sprite.y + sprite.height);
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const word = sprite.words[(y - sprite.y) * sprite.width + (x - sprite.x)] as number;
        if (word) words[y * width + x] = word;
      }
  };
  const compose = (rect: Rect) => {
    for (let y = rect.y; y < rect.y + rect.height; y++)
      for (let x = rect.x; x < rect.x + rect.width; x++) {
        const i = y * width + x;
        words[i] = front[i] ? 0 : (still[i] as number);
      }
    blit({ ...sunRect, words: sun.corona[frame] as Uint32Array }, rect);
    for (let y = rect.y; y < rect.y + rect.height; y++)
      for (let x = rect.x; x < rect.x + rect.width; x++) {
        const i = y * width + x;
        if (front[i]) words[i] = still[i] as number;
      }
    for (const body of byDepth) if (body.depth < 0) blit(body.sprite, rect);
    blit({ ...sunRect, words: sun.disk[frame] as Uint32Array }, rect);
    for (const body of byDepth) if (body.depth >= 0) blit(body.sprite, rect);
    if (date) blit(date, rect);
  };
  const clip = ({ x, y, width: w, height: h }: Rect): Rect | undefined => {
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(width, x + w);
    const y1 = Math.min(height, y + h);
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : undefined;
  };
  const same = (a: Sprite, b: Sprite) =>
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height &&
    a.words.every((word, i) => word === b.words[i]);

  return {
    pixels: { width, height, data },
    draw(tick) {
      const time = orreryTime(tick * tickMs, started);
      frame = ((tick % SUN.frames) + SUN.frames) % SUN.frames;
      const bodies = PLANETS.map((planet) => {
        const orbit = orbitOf(planet, time);
        const point = pointOf(orbit, eccentricAnomaly(orbit.meanAnomaly, orbit.e));
        const [x, y, depth] = place(point, scales[planet]);
        // Lit from the Sun's side on screen; the light's depth is halved, so a
        // planet in front of the Sun still shows a crescent toward it.
        const [lx, ly, lz] = project([-point[0], -point[1], -point[2]]);
        const reach = Math.hypot(lx, ly, lz / 2);
        const light: Vector = [lx / reach, ly / reach, lz / 2 / reach];
        const body = paintBody(planet, light, ink, ringNormal);
        return {
          depth,
          sprite: {
            ...body,
            x: Math.round(x - body.width / 2),
            y: Math.round(y - body.height / 2),
          },
        };
      });
      const before = shown;
      const dirty: Rect[] = before ? [sunRect] : [{ x: 0, y: 0, width, height }];
      bodies.forEach(({ sprite, depth }, index) => {
        const old = before?.[index];
        if (old && (!same(old.sprite, sprite) || old.depth < 0 !== depth < 0))
          dirty.push(old.sprite, sprite);
      });
      const label = paintDate(orreryDate(tick * tickMs, started));
      if (date && !same(date, label)) dirty.push(date, label);
      date = label;
      shown = bodies;
      byDepth = [...bodies].sort((a, b) => a.depth - b.depth);
      const rects = dirty.map(clip).filter((rect): rect is Rect => rect !== undefined);
      for (const rect of rects) compose(rect);
      return rects;
    },
  };
}
