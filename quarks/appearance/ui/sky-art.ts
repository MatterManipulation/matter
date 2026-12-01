import type { ThemePalette } from "@matter/sdk/window";
import { pixelArt } from "@matter/ui";
import { quietLight } from "./quiet.ts";
import { createStarfield, type Starfield } from "./starfield.ts";

const { colored, inkList, mix, pack, pick, ramp, seeded, threshold, tinter, valueNoise } = pixelArt;
type Pixels = pixelArt.Pixels;
type Rgb = pixelArt.Rgb;

/** The quasar loop: `frames` frames side by side, played a frame per tick of
 * the window's clock (`clock.ts`), 8 a second. */
export const QUASAR = { width: 72, height: 64, frames: 48 } as const;
/** The quasar's center in art pixels from the stage's top-right corner. The sky
 * is anchored there too, so a smaller stage crops the sky instead of moving it. */
export const QUASAR_CENTER = { right: 50, top: 33 } as const;
/** The planet in the foreground. Its center sits `x` art pixels right of the
 * stage's bottom-left corner and `y` below it, so only its upper dome shows.
 * Its surface is a map scrolled one column per tick of the window's clock
 * (`clock.ts`): 480 × 125 ms is a turn a minute. */
export const PLANET = {
  radius: 84,
  x: 36,
  y: 24,
  atmosphere: 3,
  columns: 480,
} as const;
/** The planet's canvas: exactly the part of it that shows, in art pixels. */
export const PLANET_CANVAS = {
  width: PLANET.x + PLANET.radius + PLANET.atmosphere,
  height: PLANET.radius + PLANET.atmosphere - PLANET.y,
} as const;

// One sky for every theme: switching themes recolors it without moving a star.
const SEED = 0x2545f491;
// The jets run on a clean 1:2 pixel slope; the disk lies across them.
const TILT = -Math.atan(0.5);
const COS = Math.cos(TILT);
const SIN = Math.sin(TILT);
const JET_LENGTH = 29;
const DISK_RADIUS = 20;
const DISK_FLATNESS = 0.3;

/** How much of a letter's box the quasar's brightest inks fill. */
const QUASAR_FILLS = 0.8;

/** The quasar's colors: palette colors laid over the backdrop color, quieted
 * for a small stage, whose words it lies under (`small`). */
function inks(palette: ThemePalette, small: boolean) {
  const { foreground, accent, magenta, cyan } = palette;
  const light = small ? quietLight(palette, [[foreground, 0.95]], QUASAR_FILLS) : 1;
  const laid = tinter(palette);
  const tint = (color: string, share: number) => laid(color, share * light);
  return inkList({
    disk: [
      tint(magenta, 0.16),
      tint(magenta, 0.3),
      tint(accent, 0.4),
      tint(accent, 0.62),
      tint(mix(foreground, accent, 0.5), 0.85),
      tint(foreground, 0.95),
    ],
    jet: [tint(cyan, 0.2), tint(cyan, 0.38), tint(cyan, 0.6), tint(foreground, 0.8)],
    spike: [tint(cyan, 0.38), tint(cyan, 0.6), tint(foreground, 0.8), tint(foreground, 0.95)],
    core: [tint(foreground, 0.85)],
    heart: [tint(foreground, 1)],
  });
}

/** The still sky: the star field, its galaxy band rising gently to the right
 * through the quasar. */
export function createSky(palette: ThemePalette, width: number, height: number): Starfield {
  return createStarfield(palette, width, height, {
    seed: SEED,
    band: {
      x: width - QUASAR_CENTER.right,
      y: QUASAR_CENTER.top,
      normal: [0.26, 0.965],
      core: -width * 0.55,
    },
  });
}

/** The quasar at `time` through its loop as places in its inks (`inkList`). */
function drawQuasarFrame(layout: ReturnType<typeof inks>["layout"], time: number): Uint8Array {
  const places = new Uint8Array(QUASAR.width * QUASAR.height);
  const next = seeded(SEED);
  const [p1, p2, p3] = [next(), next(), next()].map((v) => v * Math.PI * 2) as [
    number,
    number,
    number,
  ];
  // The angle of a motion that repeats `count` times per loop.
  const cycle = (count: number) => ((count * time) % 1) * Math.PI * 2;
  for (let y = 0; y < QUASAR.height; y++)
    for (let x = 0; x < QUASAR.width; x++) {
      const dither = threshold(x, y);
      // Offsets from the core, which is one pixel.
      const dx = x - QUASAR.width / 2;
      const dy = y - QUASAR.height / 2;
      // Pixels along the jet axis and across it, in the disk's plane.
      const along = -dx * SIN + dy * COS;
      const across = dx * COS + dy * SIN;
      // Clear unless something below draws here.
      let place = 0;

      // Jets taper away from the core, with knots travelling outward.
      const reach = Math.abs(along) / JET_LENGTH;
      if (reach < 1 && Math.abs(across) < 0.55 + (1 - reach) * 0.7) {
        const knot =
          0.5 + 0.5 * Math.max(0, Math.cos((Math.abs(along) / 9) * Math.PI * 2 - cycle(4)));
        const brightness = (1 - reach) ** 1.3 * knot * (1 - Math.abs(across) * 0.35);
        if (brightness > 0.06 + dither * 0.12) place = pick(layout.jet, brightness, dither);
      }

      // The disk: the inner ring turns twice per loop and the outer ring once,
      // so it shears the way a real disk does.
      const u = across / DISK_RADIUS;
      const v = along / DISK_RADIUS / DISK_FLATNESS;
      const r = Math.hypot(u, v);
      if (r > 0.08 && r < 1.1) {
        const angle = Math.atan2(v, u) - cycle(r < 0.5 ? 2 : 1);
        const arms =
          0.5 +
          0.5 *
            (Math.sin(2 * angle + r * 7 + p1) * 0.6 +
              Math.sin(angle + p2) * 0.3 +
              Math.sin(3 * angle - r * 5 + p3) * 0.1);
        const edge = Math.min(1, (r - 0.08) / 0.08) * Math.min(1, (1.1 - r) / 0.4);
        const heat = 1 - (r - 0.08) / 1.1;
        // The side turning toward the viewer is brighter.
        const beaming = 0.78 + 0.22 * (u / r);
        const brightness = edge * (0.45 + 0.55 * arms) * beaming * (0.35 + 0.65 * heat);
        if (brightness > 0.08 + dither * 0.14) place = pick(layout.disk, brightness, dither);
      }

      // The core: a hot point whose four-point spikes twinkle.
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);
      const spike = Math.sin(cycle(6)) > 0.4 ? 5 : 3;
      if ((ax === 0 && ay <= spike) || (ay === 0 && ax <= spike))
        place = pick(layout.spike, 1 - Math.max(ax, ay) / (spike + 1), dither);
      const center = Math.hypot(dx, dy);
      if (center < 1.5) place = center === 0 ? layout.heart.first : layout.core.first;

      places[y * QUASAR.width + x] = place;
    }
  return places;
}

/** The quasar at `time` through its loop (0–1), transparent around it. Every
 * motion completes whole cycles per loop, so time 1 draws the same as time 0. */
export function paintQuasarFrame(palette: ThemePalette, time: number, small = false): Pixels {
  const { layout, words } = inks(palette, small);
  const data = new Uint8ClampedArray(colored(drawQuasarFrame(layout, time), words).buffer);
  return { width: QUASAR.width, height: QUASAR.height, data };
}

/** The whole loop as one strip of frames, drawn once for every theme. */
const quasarStrip = (() => {
  let strip: Uint8Array | undefined;
  return (layout: ReturnType<typeof inks>["layout"]) => {
    if (strip) return strip;
    const { width, height, frames } = QUASAR;
    strip = new Uint8Array(width * frames * height);
    for (let frame = 0; frame < frames; frame++) {
      const places = drawQuasarFrame(layout, frame / frames);
      for (let y = 0; y < height; y++)
        strip.set(places.subarray(y * width, (y + 1) * width), (y * frames + frame) * width);
    }
    return strip;
  };
})();

/** The whole quasar loop as one strip of frames, for CSS to step through,
 * colored for a theme. */
export function paintQuasar(palette: ThemePalette, small = false): Pixels {
  const { layout, words } = inks(palette, small);
  const data = new Uint8ClampedArray(colored(quasarStrip(layout), words).buffer);
  return { width: QUASAR.width * QUASAR.frames, height: QUASAR.height, data };
}

// Surface kinds on the planet's map, and the lighting levels each is drawn at:
// 0 is night, 1–4 run from the terminator to full day, 5 is the sun's glint.
const OCEAN = 0;
const LAND = 1;
const DESERT = 2;
const ICE = 3;
const CITY = 4;
const CLOUD = 5;
const LEVELS = 6;
const MAP_ROWS = PLANET.columns / 2;
// The quasar lights the planet from the upper right and a little from behind,
// so most of the face that shows is night.
const LIGHT = (() => {
  const [x, y, z] = [0.7, -0.71, -0.5];
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length] as const;
})();
// The planet's axis leans across the view and toward the viewer.
const AXIS_ROLL = 0.4;
const AXIS_PITCH = 0.3;

/** Ground and cloud kinds per map cell, the same for every theme. The noise
 * grid wraps every 17 cells and each layer uses a whole number of wraps around
 * the equator, so the map has no seam. */
const planetMap = (() => {
  let map: { ground: Uint8Array; clouds: Uint8Array } | undefined;
  return () => {
    if (map) return map;
    const noise = valueNoise(seeded(SEED ^ 0x5bd1e995));
    const ground = new Uint8Array(PLANET.columns * MAP_ROWS);
    const clouds = new Uint8Array(PLANET.columns * MAP_ROWS);
    for (let row = 0; row < MAP_ROWS; row++) {
      const latitude = (0.5 - (row + 0.5) / MAP_ROWS) * Math.PI;
      for (let column = 0; column < PLANET.columns; column++) {
        const x = (column / PLANET.columns) * 17;
        const y = (row / MAP_ROWS) * 8.5;
        const height = noise(x, y) * 0.55 + noise(x * 2, y * 2) * 0.3 + noise(x * 4, y * 4) * 0.15;
        const cell = row * PLANET.columns + column;
        let kind = height > 0.53 ? LAND : OCEAN;
        if (kind === LAND && Math.abs(latitude) < 0.6 && noise(x * 3 + 5, y * 3 + 5) > 0.62)
          kind = DESERT;
        else if (kind === LAND && noise(x * 16 + 3, y * 16 + 3) > 0.8) kind = CITY;
        if (Math.abs(latitude) + (noise(x * 3, y * 3) - 0.5) * 0.3 > 1.15) kind = ICE;
        ground[cell] = kind;
        // Clouds stretch along the latitudes.
        clouds[cell] = noise(x * 2 + 9, y * 4) * 0.6 + noise(x * 4, y * 8 + 9) * 0.4 > 0.64 ? 1 : 0;
      }
    }
    map = { ground, clouds };
    return map;
  };
})();

/** Where each visible planet pixel reads the map and how it is lit; light and
 * view never move, so only the map scrolls. Theme-independent. */
const planetGeometry = (() => {
  let geometry:
    | {
        targets: Int32Array;
        rows: Int32Array;
        columns: Int32Array;
        levels: Uint8Array;
        air: { target: number; glow: number; dither: number }[];
      }
    | undefined;
  return () => {
    if (geometry) return geometry;
    const { width, height } = PLANET_CANVAS;
    const cx = PLANET.x;
    const cy = height + PLANET.y;
    const targets: number[] = [];
    const rows: number[] = [];
    const columns: number[] = [];
    const levels: number[] = [];
    const air: { target: number; glow: number; dither: number }[] = [];
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const dither = threshold(x, y);
        const nx = (x + 0.5 - cx) / PLANET.radius;
        const ny = (y + 0.5 - cy) / PLANET.radius;
        const distance = Math.hypot(nx, ny);
        if (distance >= 1) {
          // The atmosphere glows past the rim, most where the light comes through.
          const fade = 1 - ((distance - 1) * PLANET.radius) / PLANET.atmosphere;
          const through = Math.max(0, (nx * LIGHT[0] + ny * LIGHT[1]) / distance) - LIGHT[2] * 0.3;
          if (fade > 0) air.push({ target: y * width + x, glow: fade * through, dither });
          continue;
        }
        const nz = Math.sqrt(1 - distance * distance);
        const lambert = nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2];
        // Mirror the light about the surface normal; where it points at the
        // viewer, the ocean glints.
        const glint = 2 * lambert * nz - LIGHT[2];
        const level =
          lambert + (dither - 0.5) * 0.12 < 0
            ? 0
            : glint > 0.985
              ? 5
              : 1 + Math.max(0, Math.min(3, Math.floor(lambert * 4 + (dither - 0.5) * 0.5)));
        // Turn the normal into the planet's own frame, then into map coordinates.
        const rx = nx * Math.cos(AXIS_ROLL) + ny * Math.sin(AXIS_ROLL);
        const ry = -nx * Math.sin(AXIS_ROLL) + ny * Math.cos(AXIS_ROLL);
        const py = ry * Math.cos(AXIS_PITCH) - nz * Math.sin(AXIS_PITCH);
        const pz = ry * Math.sin(AXIS_PITCH) + nz * Math.cos(AXIS_PITCH);
        const longitude = Math.atan2(rx, pz) / (Math.PI * 2) + 0.5;
        const latitude = Math.asin(Math.max(-1, Math.min(1, -py))) / Math.PI;
        targets.push(y * width + x);
        rows.push(Math.min(MAP_ROWS - 1, Math.floor((0.5 - latitude) * MAP_ROWS)) * PLANET.columns);
        columns.push(Math.min(PLANET.columns - 1, Math.floor(longitude * PLANET.columns)));
        levels.push(level);
      }
    geometry = {
      targets: Int32Array.from(targets),
      rows: Int32Array.from(rows),
      columns: Int32Array.from(columns),
      levels: Uint8Array.from(levels),
      air,
    };
    return geometry;
  };
})();

export interface Planet {
  pixels: Pixels;
  /** Paints the planet `step` map columns into its spin; any integer works. */
  draw(step: number): void;
}

/** The planet in a theme's colors. Its atmosphere is painted once; `draw`
 * repaints only the surface. `small` quiets it for a small stage. */
export function createPlanet(palette: ThemePalette, small = false): Planet {
  const { blue, green, yellow, cyan, foreground } = palette;
  const tint = tinter(palette);
  // Each kind's colors: night, four day levels, then the glint (the ocean's
  // own; everything else stays at full day). Kept dim: it is a backdrop.
  const light = (color: string, share: number) =>
    small ? quietLight(palette, [[color, share]]) : 1;
  const kind = (
    color: string,
    night: number,
    days: readonly [number, number, number, number],
    glint?: readonly [color: string, share: number],
  ) => {
    const lit = days.map((share) => tint(color, share * light(color, days[3])));
    const [bright, share] = glint ?? [color, days[3]];
    return [tint(color, night), ...lit, tint(bright, share * light(bright, share))];
  };
  const kinds: Rgb[][] = [];
  kinds[OCEAN] = kind(blue, 0.06, [0.14, 0.2, 0.27, 0.34], [mix(foreground, blue, 0.5), 0.55]);
  kinds[LAND] = kind(green, 0.05, [0.13, 0.19, 0.25, 0.31]);
  kinds[DESERT] = kind(yellow, 0.05, [0.12, 0.18, 0.24, 0.3]);
  kinds[ICE] = kind(foreground, 0.07, [0.22, 0.3, 0.4, 0.5]);
  // Cities are land by day and lights by night.
  kinds[CITY] = [tint(yellow, 0.55), ...(kinds[LAND] as Rgb[]).slice(1)];
  kinds[CLOUD] = kind(foreground, 0.06, [0.2, 0.28, 0.36, 0.45]);
  const table = Uint32Array.from(kinds.flat(), pack);
  const air = [tint(cyan, 0.1), tint(cyan, 0.2), tint(mix(cyan, foreground, 0.35), 0.38)];

  const { width, height } = PLANET_CANVAS;
  const data = new Uint8ClampedArray(width * height * 4);
  const words = new Uint32Array(data.buffer);
  const geometry = planetGeometry();
  const map = planetMap();
  for (const { target, glow, dither } of geometry.air)
    if (glow > 0.05 + dither * 0.3) words[target] = pack(ramp(air, glow, dither));
  const turn = PLANET.columns;
  const wrap = (n: number) => ((n % turn) + turn) % turn;
  return {
    pixels: { width, height, data },
    draw(step) {
      // The ground turns west to east; the clouds drift a little faster.
      const ground = wrap(-step);
      const clouds = wrap(-Math.floor(step * 1.25));
      const { targets, rows, columns, levels } = geometry;
      for (let i = 0; i < targets.length; i++) {
        const row = rows[i] as number;
        const g = (columns[i] as number) + ground;
        const c = (columns[i] as number) + clouds;
        const kind = map.clouds[row + (c >= turn ? c - turn : c)]
          ? CLOUD
          : (map.ground[row + (g >= turn ? g - turn : g)] as number);
        words[targets[i] as number] = table[kind * LEVELS + (levels[i] as number)] as number;
      }
    },
  };
}
