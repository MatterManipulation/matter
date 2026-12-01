import type { ThemePalette } from "@matter/sdk/window";
import { pixelArt } from "@matter/ui";

const { colored, hash, inkList, mix, pick, rgb, seeded, threshold, tinter, valueNoise } = pixelArt;
type Pixels = pixelArt.Pixels;
type Rgb = pixelArt.Rgb;

// A star glimmers for `ticks` ticks at a time, with this chance each time;
// about one star a second across a laptop-sized sky.
const GLIMMER = { ticks: 4, chance: 0.0015 } as const;
/** The galaxy band's half width in art pixels, how far along it its core
 * widens it, and the nucleus there, in art pixels along and across the band:
 * a bulge of light round a brighter heart. */
const BAND = {
  width: 14,
  core: 70,
  nucleus: { along: 52, across: 34 },
  heart: { along: 22, across: 14 },
} as const;
/** Andromeda in art pixels: its disk's half length and half width, seen
 * nearly edge-on, and its two companions, placed and sized in half lengths. */
const ANDROMEDA = {
  length: 26,
  width: 8,
  companions: [
    { along: 0.06, across: 0.36, length: 0.06, width: 0.06 },
    { along: -0.15, across: -0.6, length: 0.11, width: 0.07 },
  ],
} as const;

/** How many art pixels of sky a star has to itself, and where in a star's roll it is a bright one
 * and one in colour: stars near, and stars far off. */
const NEAR = { perStar: 160, bright: 0.97, colored: 0.9 } as const;
const FAR = { perStar: 420, bright: 0.996, colored: 0.975 } as const;

/** The field's inks: each a ramp, dark to bright, a lone ink a ramp of one. */
function inks(palette: ThemePalette) {
  const { foreground, accent, magenta, yellow } = palette;
  const tint = tinter(palette);
  // The core glows warm: starlight on a dark theme; on a light one, where
  // the foreground is dark ink, a warmer color than the band's.
  const warm = mix(palette.mode === "dark" ? foreground : magenta, yellow, 0.5);
  return inkList({
    sky: [rgb(palette.darker_background)],
    // Cool star clouds along the band, warming toward its core.
    band: [
      tint(magenta, 0.06),
      tint(magenta, 0.1),
      tint(mix(magenta, foreground, 0.5), 0.14),
      tint(warm, 0.19),
      tint(warm, 0.27),
      tint(mix(warm, yellow, 0.6), 0.38),
    ],
    bandStars: [tint(foreground, 0.2), tint(foreground, 0.32)],
    // A cool disk round a warm core, like the band, brightening to starlight.
    galaxy: [
      tint(magenta, 0.07),
      tint(mix(magenta, foreground, 0.5), 0.12),
      tint(warm, 0.19),
      tint(warm, 0.28),
      tint(mix(warm, foreground, 0.4), 0.42),
      tint(foreground, 0.65),
    ],
    stars: [tint(foreground, 0.18), tint(foreground, 0.3), tint(foreground, 0.43)],
    accentStar: [tint(accent, 0.55)],
    brightStar: [tint(foreground, 0.85)],
    brightStarRays: [tint(foreground, 0.3)],
    // A glimmer is a step brighter than the star, never a flash.
    glimmerStar: [tint(foreground, 0.6)],
    glimmerAccent: [tint(accent, 0.8)],
    glimmerHeart: [tint(foreground, 0.95)],
    glimmerRays: [tint(foreground, 0.5)],
    glimmerFarRays: [tint(foreground, 0.18)],
  });
}
type Layout = ReturnType<typeof inks>["layout"];

/** A pixel to recolor on the star field, in art pixels. */
export interface SkyChange {
  x: number;
  y: number;
  color: Rgb;
}

export interface Starfield {
  pixels: Pixels;
  /** The star pixels that change at `tick`: glimmers that start or end. Any
   * integer tick works; ending a glimmer restores the painted color. */
  glimmer(tick: number): SkyChange[];
}

/** A galaxy band through (`x`, `y`) across `normal`, a unit vector, its core
 * `core` art pixels along it: rightward when positive. */
interface Band {
  x: number;
  y: number;
  normal: readonly [number, number];
  core: number;
}

/** How bright the band is at a point, 0–1: star clouds, wider in places and
 * swelling round the nucleus at its core, with ragged edges and a lane of
 * dark dust winding down its middle, across the nucleus too. */
function bandLight(band: Band, noise: (x: number, y: number) => number, next: () => number) {
  const [nx, ny] = band.normal;
  const clouds = valueNoise(next);
  const lanes = valueNoise(next);
  return (x: number, y: number) => {
    const across = (x - band.x) * nx + (y - band.y) * ny;
    const along = (x - band.x) * ny - (y - band.y) * nx;
    const fromCore = (along - band.core) / BAND.core;
    const bulge = Math.exp(-fromCore * fromCore);
    const half = BAND.width * (1 + 0.8 * bulge) * (0.55 + 0.9 * clouds(along / 40, 3.5));
    const t = across / half;
    const texture = 0.6 * noise(x / 9, y / 7) + 0.4 * clouds(x / 4 + 5, y / 4 + 9);
    const oval = (size: { along: number; across: number }) =>
      Math.exp(-(((along - band.core) / size.along) ** 2) - (across / size.across) ** 2);
    let light =
      Math.exp(-1.3 * t * t) * (0.4 + 0.4 * texture) * (0.75 + 0.25 * bulge) +
      oval(BAND.nucleus) * (0.25 + 0.2 * texture) +
      oval(BAND.heart) * 0.5;
    const lane = (t - 0.2 * Math.sin(along / 41 + 1)) / (0.2 + 0.1 * lanes(along / 17, 8.5));
    const dust =
      Math.exp(-lane * lane) * Math.min(1, Math.max(0, lanes(x / 11, y / 11) * 2.2 - 0.5));
    // Dust dims the nucleus behind it less than the band, which it hides.
    light *= 1 - dust * (0.85 - 0.35 * oval(BAND.heart));
    return Math.min(1, light);
  };
}

/** Where Andromeda shows: centered on (`x`, `y`), its long axis `angle`
 * radians from the horizontal. */
interface Galaxy {
  x: number;
  y: number;
  angle: number;
}

/** How bright Andromeda is at a point, 0–1: a disk whose arms show as rings,
 * seen nearly edge-on round a bright core, with lanes of dust arcing along
 * its near side, and its two small companions. */
function galaxyLight(galaxy: Galaxy) {
  const { length, width, companions } = ANDROMEDA;
  const [cos, sin] = [Math.cos(galaxy.angle), Math.sin(galaxy.angle)];
  const flat = width / length;
  return (x: number, y: number) => {
    const dx = x + 0.5 - galaxy.x;
    const dy = y + 0.5 - galaxy.y;
    // Along and across the long axis, in half lengths.
    const along = (dx * cos + dy * sin) / length;
    const across = (dy * cos - dx * sin) / length;
    const r = Math.hypot(along, across / flat);
    const disk = Math.exp(-1.8 * r) * (0.82 + 0.18 * Math.cos(r * 20));
    const core = Math.exp(-((r / 0.14) ** 2));
    const lanes =
      Math.exp(-(((r - 0.5) / 0.07) ** 2)) + 0.7 * Math.exp(-(((r - 0.75) / 0.06) ** 2));
    const near = Math.min(1, Math.max(0, 0.5 + across / flat));
    let light = disk * (1 - 0.65 * lanes * near) + core * 0.7;
    for (const companion of companions)
      light +=
        0.55 *
        Math.exp(
          -(((along - companion.along) / companion.length) ** 2) -
            ((across - companion.across) / companion.width) ** 2,
        );
    return Math.min(1, light);
  };
}

/** What a field holds besides its stars. `far` makes them distant ones: a thinner scatter, nearly
 * all faint, a bright one or one in colour rare. */
type Field = { seed: number; band?: Band; andromeda?: Galaxy; far?: boolean };

/** A field as places in its inks (`inkList`): what every theme shares. */
interface Drawing {
  /** Each pixel's ink, row by row. */
  places: Uint8Array;
  /** Each star's glimmer: the pixels it lights and the ink of each. */
  stars: { seed: number; offset: number; lit: (readonly [number, number, number])[] }[];
}

function draw(layout: Layout, width: number, height: number, field: Field): Drawing {
  const { band } = field;
  const places = new Uint8Array(width * height);
  const put = (x: number, y: number, place: number) => {
    if (x >= 0 && y >= 0 && x < width && y < height) places[y * width + x] = place;
  };
  const next = seeded(field.seed);
  places.fill(layout.sky.first);
  if (band) {
    // The band draws from a stream of its own, so the stars keep their places.
    const light = bandLight(band, valueNoise(next), seeded(field.seed ^ 0xba4d));
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const glow = light(x, y);
        // Dithered between the sky and each tone in turn.
        const tone = Math.floor(glow * layout.band.steps + threshold(x, y) - 0.5) - 1;
        put(
          x,
          y,
          tone < 0 ? layout.sky.first : layout.band.first + Math.min(tone, layout.band.steps - 1),
        );
        // Faint stars too many to count, where the band is bright.
        const crowd = glow * glow * 0.1;
        const speck = hash(x * 7919 + field.seed, y);
        if (speck < crowd) put(x, y, pick(layout.bandStars, speck / crowd, 0.5));
      }
  }
  if (field.andromeda) {
    const { x: cx, y: cy } = field.andromeda;
    const reach = ANDROMEDA.length + 2;
    const glow = galaxyLight(field.andromeda);
    const { first, steps } = layout.galaxy;
    for (let y = Math.floor(cy - reach); y < cy + reach; y++)
      for (let x = Math.floor(cx - reach); x < cx + reach; x++) {
        const tone = Math.floor(glow(x, y) * steps + threshold(x, y) - 0.5) - 1;
        if (tone >= 0) put(x, y, first + Math.min(tone, steps - 1));
      }
  }
  const rays = (distance: number) =>
    [
      [distance, 0],
      [-distance, 0],
      [0, distance],
      [0, -distance],
    ] as const;
  const stars: Drawing["stars"] = [];
  const { perStar, bright, colored: inColor } = field.far ? FAR : NEAR;
  for (let count = Math.round((width * height) / perStar); count > 0; count--) {
    const x = Math.floor(next() * width);
    const y = Math.floor(next() * height);
    const kind = next();
    const lit: [number, number, number][] = [];
    if (kind > bright) {
      put(x, y, layout.brightStar.first);
      for (const [dx, dy] of rays(1)) put(x + dx, y + dy, layout.brightStarRays.first);
      lit.push([x, y, layout.glimmerHeart.first]);
      for (const [dx, dy] of rays(1)) lit.push([x + dx, y + dy, layout.glimmerRays.first]);
      for (const [dx, dy] of rays(2)) lit.push([x + dx, y + dy, layout.glimmerFarRays.first]);
    } else if (kind > inColor) {
      put(x, y, layout.accentStar.first);
      lit.push([x, y, layout.glimmerAccent.first]);
    } else {
      const tier = kind / inColor;
      put(x, y, pick(layout.stars, field.far ? tier * tier : tier, 0.5));
      lit.push([x, y, layout.glimmerStar.first]);
    }
    stars.push({
      seed: Math.floor(next() * 4294967296),
      offset: Math.floor(next() * GLIMMER.ticks),
      lit: lit.filter(([px, py]) => px >= 0 && py >= 0 && px < width && py < height),
    });
  }
  return { places, stars };
}

/** How many fields stay drawn: the sizes of both backdrops on a screen or two,
 * not every size the window has been. */
const KEPT = 4;
/** Drawn fields by size and field, the most recently used last. */
const drawings = new Map<string, Drawing>();

function drawn(layout: Layout, width: number, height: number, field: Field): Drawing {
  const key = JSON.stringify([width, height, field]);
  const drawing = drawings.get(key) ?? draw(layout, width, height, field);
  drawings.delete(key);
  drawings.set(key, drawing);
  for (const old of drawings.keys()) {
    if (drawings.size <= KEPT) break;
    drawings.delete(old);
  }
  return drawing;
}

/** The still star field: a galaxy band and Andromeda when they are placed, and
 * three tiers of stars, each of which glimmers now and then. One `seed` gives
 * the same field in every theme, so it is drawn once per size and a theme,
 * or another backdrop of that size, only recolors it, without moving a star. */
export function createStarfield(
  palette: ThemePalette,
  width: number,
  height: number,
  field: Field,
): Starfield {
  const { layout, words, color } = inks(palette);
  const { places, stars } = drawn(layout, width, height, field);
  // This field's own, though its drawing is shared.
  const shown = new Uint8Array(stars.length);
  return {
    pixels: { width, height, data: new Uint8ClampedArray(colored(places, words).buffer) },
    glimmer(tick) {
      const changes: SkyChange[] = [];
      stars.forEach(({ seed, offset, lit }, index) => {
        const on = hash(seed, Math.floor((tick + offset) / GLIMMER.ticks)) < GLIMMER.chance ? 1 : 0;
        if (on === shown[index]) return;
        shown[index] = on;
        // Ending restores the painted ink, which a neighbour's may have covered.
        for (const [x, y, place] of lit)
          changes.push({ x, y, color: color(on ? place : (places[y * width + x] as number)) });
      });
      return changes;
    },
  };
}
