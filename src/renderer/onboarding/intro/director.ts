import { pixelArt } from "@matter/ui";
import type { ThemePalette } from "../../../sdk/appearance.ts";
import { markNow } from "../../clock.ts";
import {
  advance,
  blankDot,
  colorOf,
  createStreams,
  markLayout,
  paintedDot,
  paintedGlow,
  type StreamInks,
  type Streams,
  turnTo,
} from "../../nucleus-streams.ts";
import {
  GRAIN_STEP,
  Grains,
  keptLetters,
  LOOSE,
  PUSH_REACH,
  type Spot,
} from "../../particles/grains.ts";
import { balanced, inkOf, lettersOf, widthOf } from "../../particles/ink.ts";
import {
  type Frame,
  type GrainFrame,
  Layer,
  type Lin,
  Renderer,
  SHAPE,
  STAR_FLOATS,
} from "./renderer.ts";
import {
  ASK,
  BEATS,
  BLAST,
  type Camera,
  CHANGE,
  clamp,
  easeIn,
  easeInOut,
  easeInOutCubic,
  easeInOutSine,
  easeOut,
  FEEDING,
  type Form,
  frac,
  IMPLODE,
  LINE,
  lerp,
  pickLine,
  REST,
  SCENES,
  SCRIPT,
  sceneAt,
  sceneCentre,
  smooth,
  T,
  TITLE,
  TOUR,
} from "./timeline.ts";

/** The time of the frame being drawn, the display's own, which moves on evenly from one frame to
 * the next as the time a frame's work happens to start doesn't; between frames, the time now. */
let frameTime: number | null = null;
const now = () => frameTime ?? markNow();

/** The line's type size: a heading's, not a poster's. */
const lineSize = (width: number) => Math.round(clamp(width * 0.032, 30, 46));
/** How many particles there are, for everything the first open writes. */
const GRAINS = 9000;
/** How bright a grain with no word to hold is: enough to see the air isn't empty. */
const DUST = 0.13;
/** How bright the rest are once the story is under way: hardly there. */
const AIR = 0.05;
/** How far the pointer stirs the word while the person chooses a particle of it. */
const PICK_REACH = 26;
/** How far the view moves in on the picked particle, as a ratio. */
const DIVE = 90;
/** The colour charges a quark's light turns through, in its own slow time. */
const CHARGES = ["#ff7d97", "#68e6b0", "#7ea6ff"] as const;
/** Who holds a grain: the line, what the cards lie in; each letter of the word has an owner of its
 * own from here up. */
const OWN_LINE = 0;
const OWN_HALO = 1;
const OWN_LETTERS = 2;
/** Who holds every grain once the first open has ended, going home into the galaxy. */
const HOME = -2;
/** How many of the script's lines are said before the star's life; the rest come after it. */
const STORY_LINES = 3;
/** How many particles lie across the window under the cards, how large and how bright. */
const HALO = 3600;
const HALO_SIZE = 3.4;
const HALO_LIGHT = 0.95;
const HALO_DRIFT = 9;

/** How dark the sky is while the name waits and the cloud gathers: the star's light lifts it. */
export const DARK = 0.82;
const STARS = 24000;
/** How many frames the page multiplies the sky by the blank canvas before the word shows: a frame
 * the display skips still leaves one it draws. */
const DARKENING_FRAMES = 2;
/** How many frames the intro waits for its GPU, at its start or after the GPU took its context
 * away, before the first open goes on without it: about a second. One that only draws in software
 * never gives it a context. */
export const CONTEXT_FRAMES = 60;
/** The flight home at the end, on the particles' clock: what hasn't reached the galaxy by then
 * fades where it is, so the intro's last frame is empty. */
const FLIGHT = 1;
/** How hard each pulls toward the galaxy on its way home: the farthest gets there in a FLIGHT. */
const HOMING = 400;
/** The longest the word waits for the warm-up, in seconds from when the shaders are ready: what
 * is left of it is drawn beside the word's first frames, long before the story needs it. */
const WORD_WAITS = 1;
/** Steps through the cloud each ray takes: enough for its billows to read as a volume. */
const VOLUME_STEPS = 110;
/** How far the new star has blown its cloud away: most of it while it is young, the rest pushed
 * slowly out as it swells, so a shell is left for the red supergiant to light and the supernova
 * to sweep away. */
const blownAt = (t: number) =>
  t > T.ignite
    ? 0.85 * easeInOut((t - T.ignite) / (T.swell - T.ignite)) +
      0.1 * easeInOut((t - T.swell) / (T.fail - T.swell))
    : 0;
/** How far the star has blown its cloud away when it goes supernova. */
const BLOWN_AT_NOVA = blownAt(SCENES[1]?.at ?? T.fail);

/** The camera moves in on the cloud as it falls in, so it fills the view as it gathers, and back as
 * the star clears it. */
function dolly(t: number) {
  if (t < T.ignite)
    return lerp(0.92, 1.42, easeInOutSine((t - T.collapse) / (T.ignite - T.collapse)));
  return lerp(1.42, 1, easeInOutSine((t - T.ignite) / (T.fail - T.ignite)));
}
/** And swings slowly round it while a star forms, so the cloud shows its depth; then holds. */
const orbit = (t: number) => 0.4 * (easeInOutSine(t / (T.fail + 0.2)) - 0.5);
const GAS = 3000;
/** Seconds into the tour its cloud starts to show. */
const CLOUD_SHOWS = BEATS.cloud - TOUR;
/** The planets the new star's disk makes: how far out each goes round (in units, the red
 * supergiant reaching 0.36, so it swallows the inner two), how big each is across, and where on
 * its orbit it starts. */
const PLANETS = [
  { at: 0.22, size: 0.026, from: 0.4 },
  { at: 0.32, size: 0.036, from: 2.6 },
  { at: 0.6, size: 0.075, from: 4.4 },
  { at: 0.85, size: 0.05, from: 3.6 },
] as const;
/** How fast the innermost goes round, radians a second; the others as Kepler's third law has it. */
const INNERMOST = 1.6;
/** The ringed planet, which the supernova throws at the viewer. */
const RINGED = 2;
/** Its flight: seconds after the supernova its shock reaches it, how long it flies, and how many
 * times its size it is as it passes the viewer. */
const THROW = { starts: 0.5, takes: 2.6, grows: 45 };
/** The ringed planet's moons, in its widths: how far out each goes round, in the rings' plane and
 * past them, how big each is, and where on its orbit it starts. */
const MOONS = [
  { at: 1.5, size: 0.1, from: 0.8 },
  { at: 1.95, size: 0.15, from: 3.4 },
  { at: 2.6, size: 0.08, from: 5.3 },
  { at: 3.4, size: 0.2, from: 2.0 },
] as const;
/** How fast the innermost moon goes round, radians a second. */
const INNERMOST_MOON = 2.6;

const TAU = Math.PI * 2;

const FORMS: Record<Form, number> = { star: 0, pulsar: 1, blackHole: 2, galaxy: 3 };
const BLACK: Lin = [0, 0, 0];

/** A theme colour, from sRGB 0–255 to linear light. */
const linear = (color: readonly number[] | undefined): Lin => {
  const [r = 255, g = 255, b = 255] = color ?? [];
  return [(r / 255) ** 2.2, (g / 255) ** 2.2, (b / 255) ** 2.2];
};
const mixed = (a: Lin, b: Lin, k: number): Lin => [
  lerp(a[0], b[0], k),
  lerp(a[1], b[1], k),
  lerp(a[2], b[2], k),
];

/** The intro's colours, from the theme. */
interface Palette {
  accent: Lin[];
  warm: Lin;
  pink: Lin;
  /** The red supergiant's face: the theme's own warning and danger colours, not their pale tints. */
  giant: Lin;
  hole: Lin;
  ring: Lin;
  /** A nebula's colours, in the theme's own: glowing hydrogen and oxygen, dust, and the blue of the light it reflects. */
  hydrogen: Lin;
  oxygen: Lin;
  dust: Lin;
  reflected: Lin;
}
/** A theme colour, `#rrggbb`, in linear light. */
const hex = (color: string): Lin => {
  const value = Number.parseInt(color.slice(1), 16);
  return linear([(value >> 16) & 255, (value >> 8) & 255, value & 255]);
};
/** A nebula's colours in a theme's own: glowing hydrogen and oxygen, dust, and the blue of the
 * light it reflects. */
function nebulaOf(theme: ThemePalette) {
  return {
    hydrogen: mixed(hex(theme.red), hex(theme.magenta), 0.35),
    oxygen: mixed(hex(theme.cyan), hex(theme.green), 0.25),
    dust: hex(theme.yellow),
    reflected: hex(theme.blue),
  };
}
function paletteFrom(inks: StreamInks, theme: ThemePalette): Palette {
  return {
    accent: inks.ramps.accent.map(linear),
    warm: linear(inks.ramps.warn[3]),
    pink: linear(inks.ramps.danger[3]),
    giant: mixed(linear(inks.ramps.warn[2]), linear(inks.ramps.danger[2]), 0.45),
    hole: linear(inks.hole),
    ring: linear(inks.ring),
    ...nebulaOf(theme),
  };
}

/** Where the camera is in world space: the same turn the shaders make, for what the
 * director places itself (beams, the hot spot). */
function toCamera(
  camera: { elevation: number; azimuth: number; roll: number },
  w: readonly [number, number, number],
) {
  const [x, y, z] = w;
  const ca = Math.cos(camera.azimuth);
  const sa = Math.sin(camera.azimuth);
  const qx = x * ca + z * sa;
  const qz = -x * sa + z * ca;
  const se = Math.sin(camera.elevation);
  const ce = Math.cos(camera.elevation);
  const X = qx;
  const Y = qz * se - y * ce;
  const D = qz * ce + y * se;
  const cr = Math.cos(camera.roll);
  const sr = Math.sin(camera.roll);
  return { x: X * cr - Y * sr, y: X * sr + Y * cr, depth: D };
}

/** Where the page sets the word and the line under it; the particles write them there. */
export interface IntroBoxes {
  word: DOMRect | null;
  line: DOMRect | null;
}

/** What the page around the canvas shows this frame: how dark the sky goes,
 * and where the black hole's shadow is (CSS px). */
export interface IntroFrame {
  dim: number;
  hole: { x: number; y: number; radius: number; alpha: number } | null;
  /** The particles darken the sky rather than add to it. */
  darkening: boolean;
}

/** Directs the intro: what happens when, where the camera is, which effects show, and what Matter's
 * particles write; the renderer simulates the bodies and lights the picture. Every moment after a
 * particle is picked is a function of the time into it, the particles stepped there at a fixed
 * step, and `node scripts/intro-frames.mjs` draws any one on its own, to check by eye. */
export class IntroDirector {
  streams: Streams;
  /** When the word first showed, and when a particle was picked: before then, only the particles draw. */
  shown: number | null = null;
  started: number | null = null;
  inks: StreamInks;
  palette: Palette;
  renderer?: Renderer;
  layers = { back: new Layer(), hole: new Layer(), front: new Layer(), top: new Layer() };
  width = window.innerWidth;
  height = window.innerHeight;
  scene = -1;
  look = {
    form: "star" as Form,
    was: "star" as Form,
    since: 0,
    camera: { from: SCENES[0].camera, to: SCENES[0].camera },
  };

  /** Each of the galaxy's dots in turn, as it hands over to the title bar's. */
  private dot = blankDot();

  /** The galaxy's width at rest in the title bar, the font the words are set in, and where the
   * word and the line under it are on the page. */
  private markWidth: number;
  private font: string;
  private boxes: () => IntroBoxes;
  /** Steps through the cloud each ray takes. */
  /** The theme is light: the intro plays in the dark all the same, and gives the sky back at its end. */
  private light: boolean;

  /** Matter's particles, stepped up to `steppedTo` on the mark's clock. */
  private grains: Grains;
  private haloSeeds: { u: number; v: number }[];
  private steppedTo = 0;
  /** The shimmer's own time, which stops as they come to rest; and when it last moved on. */
  private shimmer = 0;
  private shimmeredAt = 0;
  /** How long since the last frame, and how far the particles should show past their last step. */
  private gap = 0;
  private ahead = 0;
  /** The glow on the particle the pointer is on, gliding from one to the next. */
  private hoverGlow = { x: 0, y: 0, light: 0 };
  /** For the frame harness: how far it has stepped. */
  private heldAt = 0;
  private random = pixelArt.seeded(0x71756172);
  /** The word as written, and who holds each of its letters. */
  private wordText = "";
  private letterOwners: number[] = [];
  private nextOwner = OWN_LETTERS;
  /** The particle the pointer is on, which a click would pick; and the one picked, and where it was. */
  private hovered = -1;
  private pickedAt: Spot | null = null;
  /** How far the script has got. */
  private said = 0;
  private flown = false;
  private poured = false;
  private wordBack = false;
  private underBack = false;
  /** When the person went on from the end, on the mark's clock. */
  private lettingGo: number | null = null;
  /** The cards have come: only the particles draw, and how they draw on this sky. */
  private cards = false;
  private cardInk: { ink: Lin; glint: Lin; darkening: boolean } = {
    ink: [1, 1, 1],
    glint: [1, 1, 1],
    darkening: false,
  };
  private inkWas = this.cardInk;
  private inkSince = Number.NEGATIVE_INFINITY;

  /** The galaxy at rest in the title bar has another width: the intro flies home to it. */
  setMarkWidth(width: number) {
    this.markWidth = width;
  }

  constructor(
    inks: StreamInks,
    theme: ThemePalette,
    markWidth: number,
    font: string,
    boxes: () => IntroBoxes,
  ) {
    this.streams = createStreams(now());
    this.inks = inks;
    this.palette = paletteFrom(inks, theme);
    this.light = theme.mode === "light";
    this.markWidth = markWidth;
    this.font = font;
    this.boxes = boxes;
    this.grains = new Grains(GRAINS, pixelArt.seeded(0x6772), this.width, this.height);
    this.haloSeeds = haloSeeds();
  }

  /** Draws on `canvas`. A GPU that sleeps, restarts or resets takes the canvas's context away:
   * from then on nothing of the canvas shows (the browser's lost-canvas image is opaque white,
   * which the page adds to the sky as white), and the first open's own ground does, until the
   * context is back and the renderer is built again on it, the story going on from where it is. */
  attach(canvas: HTMLCanvasElement) {
    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      canvas.hidden = true;
      this.lostFor = 0;
    });
    canvas.addEventListener("webglcontextrestored", () => {
      this.renderer = new Renderer(canvas);
      this.layout();
      this.lostFor = null;
    });
    this.canvas = canvas;
    this.renderer = new Renderer(canvas);
    this.layout();
  }
  private canvas?: HTMLCanvasElement;
  /** Frames since the canvas lost its context, while it is without one. */
  private lostFor: number | null = null;

  /** Whether the canvas has been without its context for CONTEXT_FRAMES: the first open goes on
   * without it, as where it never had one. */
  withoutContext() {
    return this.lostFor !== null && this.lostFor >= CONTEXT_FRAMES;
  }

  /** Lets the GPU have back what the intro held. */
  dispose() {
    this.renderer?.dispose();
    this.renderer = undefined;
  }

  /** The window's size, and the bodies' fixed attributes. */
  layout() {
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    if (!this.renderer) return;
    const random = pixelArt.seeded(0x6d61747);
    const bell = () => (random() + random() + random() - 1.5) / 1.5;
    const role = () => {
      const roll = random();
      return roll < 0.05 ? 1 : roll < 0.15 ? 2 : roll < 0.27 ? 3 : roll < 0.3 ? 4 : 0;
    };
    const bodies = (count: number, gas: boolean) => {
      const data = new Float32Array(count * STAR_FLOATS);
      for (let i = 0; i < count; i++) {
        const o = i * STAR_FLOATS;
        const roll = random();
        const kind = gas ? (roll < 0.86 ? 0 : 2) : roll < 0.62 ? 0 : roll < 0.9 ? 1 : 2;
        const tint = random();
        const depth = gas ? bell() * 0.8 : bell() * (random() < 0.7 ? 0.85 : 1.8);
        data.set(
          [
            random(),
            random() * 2 - 1,
            depth,
            0.7 + random() * 0.6,
            random(),
            random(),
            random() * 1000,
            kind,
            role(),
            kind === 2 && tint < 0.35 ? 1 : kind === 0 && tint < 0.02 ? 2 : 0,
            random() < 0.35 ? 1 : 0,
            random(),
          ],
          o,
        );
      }
      return data;
    };
    this.renderer.setBodies(bodies(STARS, false), bodies(GAS, true));
  }

  /** Shows the word, gathering out of the dust from now, and what it asks, once the page says
   * where they go. `name`, already known, forms by itself. */
  show(name: string) {
    if (this.shown !== null) return;
    this.shown = now();
    this.steppedTo = this.shown;
    this.shimmeredAt = this.shown;
    for (let i = 0; i < this.grains.count; i++) this.grains.lightTo[i] = DUST;
    this.writeWord(name.trim() || TITLE, false, 0.35);
    this.writeLine(ASK, this.lineY(), 1.1);
  }

  /** Seconds since the word first showed. */
  titleTime() {
    return this.shown === null ? 0 : now() - this.shown;
  }

  /** The person's name so far: the word reshapes into it as they type; nothing gives "Matter" back,
   * and what they take back blows apart, its dust there for the next letter. */
  typed(text: string) {
    const word = text.trim().normalize("NFC") || TITLE;
    if (word === this.wordText) return;
    const shrank =
      lettersOf(word).length < lettersOf(this.wordText).length && this.wordText !== TITLE;
    this.writeWord(word, shrank, 0, undefined, true);
  }

  /** The person said who they are, or didn't: it asks them to pick a particle. */
  named(name: string) {
    this.writeLine(pickLine(name.trim()), this.lineY(), 0);
  }

  /** Where the pointer is; null once it has left. Marks the particle under it for picking. */
  pointAt(spot: Spot | null, picking: boolean) {
    // choosing one, the pointer only stirs them: it isn't to push away what it is reaching for
    this.grains.pointer =
      spot && (this.pickedAt === null || this.flown)
        ? { ...spot, reach: picking ? PICK_REACH : PUSH_REACH }
        : null;
    if (!spot || !picking) {
      this.hovered = -1;
      return;
    }
    this.hovered = this.grains.nearest(spot, this.letterOwners)?.index ?? -1;
  }

  /** The particle at `spot`, or the middle of the word, is picked, and the story starts from it. */
  pick(spot: Spot | null) {
    const box = this.boxes().word;
    const aim = spot ?? {
      x: this.width / 2,
      y: box ? box.top + box.height / 2 : this.height * 0.44,
    };
    const index = this.grains.nearest(aim, this.letterOwners)?.index ?? 0;
    const from = { x: this.grains.x[index] as number, y: this.grains.y[index] as number };
    this.pickedAt = from;
    this.hovered = -1;
    this.grains.pinned = index;
    this.grains.pointer = null;
    // it answers: everything near it is pushed gently away
    this.grains.ripple(from, 220, 260);
    this.started = now();
    this.scene = -1;
  }

  /** Goes straight to the end of the story, the word and the line in place. */
  skip() {
    const started = this.started ?? now();
    this.started = Math.min(started, now() - TOUR - T.next);
    this.pickedAt ??= { x: this.width / 2, y: this.height * 0.44 };
    // nothing still to come is said; what is written now is what the first card lands in
    this.flown = true;
    this.said = SCRIPT.length;
    this.poured = true;
    this.wordBack = true;
    this.underBack = true;
    this.lettingGo = now();
    this.grains.pinned = -1;
    // the scenes it skipped would have left it a galaxy
    turnTo(this.streams, { shape: "galaxy", ink: "accent", growth: 1 }, now());
  }

  /** The way on at the end: what the person wrote there settles back into "Matter". */
  letGo() {
    this.lettingGo = now();
    this.writeWord(TITLE, false, 0);
  }

  /** The cards have come: the particles, thrown out by the landing of the one at `card`, lie
   * across the window, under it as anywhere. */
  toCards(card: DOMRect, look: { ink: Lin; glint: Lin; darkening: boolean }) {
    if (this.leavingTo) return;
    this.cards = true;
    this.cardInk = look;
    this.inkWas = {
      ink: this.palette.accent[3] ?? look.ink,
      glint: this.palette.accent[4] ?? look.glint,
      darkening: false,
    };
    this.inkSince = now();
    const grains = this.grains;
    grains.pinned = -1;
    // whatever is written is thrown out by its landing, bright as it was, and only then falls
    // into place or fades
    grains.ripple(
      { x: card.left + card.width / 2, y: card.top + card.height / 2 },
      this.width * 0.6,
      3400,
    );
    for (let i = 0; i < grains.count; i++) {
      if ((grains.owner[i] as number) === OWN_HALO) continue;
      grains.owner[i] = LOOSE;
      grains.tell(
        i,
        grains.x[i] as number,
        grains.y[i] as number,
        HALO_SIZE,
        0,
        0.5 + 0.5 * (((grains.phase[i] as number) * 2.3) % 1),
      );
    }
    this.letterOwners = [];
    this.wordText = "";
    const after = look.darkening ? 1.75 : 0.55;
    const random = this.random;
    this.grains.shape(
      OWN_HALO,
      this.haloSeeds.map(({ u, v }) => ({ x: u * this.width, y: v * this.height })),
      { size: HALO_SIZE, light: HALO_LIGHT, spare: 0, drift: HALO_DRIFT },
      () => after + random() * 0.4,
    );
  }

  /** The theme the particles lie on has changed: its colours flow across them. */
  cardLook(look: { ink: Lin; glint: Lin; darkening: boolean }) {
    this.inkWas = this.cardInk;
    this.inkSince = now();
    this.cardInk = look;
  }

  /** The first open has ended: the particles go home into the galaxy, at `home` on the page, the
   * nearest first, each gone as it reaches it (`stepTo`), all within a FLIGHT; `gone` says when.
   * Nothing shapes them after. */
  leave(home: Spot) {
    if (this.leavingTo) return;
    const grains = this.grains;
    const to = home;
    this.leavingTo = to;
    this.leftAt = this.steppedTo;
    for (let i = 0; i < grains.count; i++) {
      const far = Math.hypot((grains.x[i] as number) - to.x, (grains.y[i] as number) - to.y);
      const phase = grains.phase[i] as number;
      // each comes in its own time, as one of a shape, so it cruises home rather than wanders
      grains.owner[i] = HOME;
      grains.stiff[i] = HOMING;
      grains.tell(
        i,
        to.x + Math.cos(phase) * 3,
        to.y + Math.sin(phase) * 2,
        (grains.sizeTo[i] as number) * 0.6,
        grains.lightTo[i] as number,
        Math.min(0.35, far / 3000) + ((phase * 1.7) % 1) * 0.12,
        0,
      );
    }
  }
  /** Where the particles are going home to, once the first open has ended, and when they left, on
   * their clock. */
  private leavingTo: Spot | null = null;
  private leftAt = 0;

  /** Whether they have all gone home: the intro's last frame shows nothing of them. */
  gone() {
    if (!this.leavingTo) return false;
    const { light, size, count } = this.grains;
    for (let i = 0; i < count; i++)
      if ((light[i] as number) > 0.02 && (size[i] as number) > 0.15) return false;
    return true;
  }

  /** Whether it only waits for the person to begin, with nothing but its drift to show, which
   * is as smooth at 60 frames a second as at 120: from the story on, every frame counts, the
   * cards' included. `everyFrame` false is the rule as it was, for comparing (`firstOpenTrial`). */
  waiting(everyFrame = true) {
    if (this.shown === null) return false;
    return (
      this.started === null || (!everyFrame && (this.cards || this.elapsed() >= TOUR + T.next))
    );
  }

  /** Writes `word` in the place of "Matter": each letter it shares with what is there keeps its
   * grains, what goes lets go of them, or is blown apart if `blown`, and what is new takes the
   * nearest loose ones, from `after` seconds on. */
  private writeWord(
    word: string,
    blown: boolean,
    after = 0,
    place?: { x: number; y: number; size: number },
    /** They are typing: it answers each key at once, rather than as it reads. */
    quick = false,
  ) {
    const box = this.boxes().word;
    const cx = place?.x ?? this.width / 2;
    const cy = place?.y ?? (box ? box.top + box.height / 2 : this.height * 0.44);
    const room = this.width * 0.86;
    const full = place?.size ?? box?.height ?? 96;
    const wide = widthOf(word, this.font, full);
    const size = wide > room ? (full * room) / wide : full;
    const { letters } = inkOf(word, this.font, size, size / 34, cx, cy, this.random);
    const kept = keptLetters(lettersOf(this.wordText), lettersOf(word));
    const staying = new Set(kept);
    this.letterOwners.forEach((owner, i) => {
      if (staying.has(i)) return;
      const grains = this.grains.of(owner);
      if (blown) this.grains.burst(grains, 520, DUST);
      else this.grains.loosen(grains, DUST);
    });
    this.letterOwners = kept.map((from) =>
      from >= 0 ? (this.letterOwners[from] as number) : this.nextOwner++,
    );
    const left = cx - (wide * size) / full / 2;
    const span = Math.max(1, (wide * size) / full);
    this.letterOwners.forEach((owner, i) => {
      this.grains.shape(
        owner,
        letters[i] ?? [],
        { size: size * 0.06, light: 1, spare: DUST },
        (spot) =>
          quick
            ? this.random() * 0.05
            : after + 0.5 * clamp((spot.x - left) / span) + this.random() * 0.25,
      );
    });
    this.wordText = word;
  }

  /** Writes `text` around height `y`, breaking it to fit, from what wrote the line before, as it
   * reads: each line reshapes into the next. */
  private writeLine(text: string, y: number, after: number) {
    const size = lineSize(this.width);
    const room = Math.min(this.width * 0.86, 1120);
    const lines = balanced(text, room, (line) => widthOf(line, this.font, size));
    const spots = lines.flatMap(
      (line, k) =>
        inkOf(
          line,
          this.font,
          size,
          size / 23,
          this.width / 2,
          y + (k - (lines.length - 1) / 2) * size * 1.3,
          this.random,
        ).letters.flat() as Spot[],
    );
    const xs = spots.map((spot) => spot.x);
    const left = Math.min(...xs);
    const span = Math.max(1, Math.max(...xs) - left);
    this.grains.shape(
      OWN_LINE,
      spots,
      { size: size * 0.085, light: 1, spare: AIR },
      (spot) => after + 0.4 * ((spot.x - left) / span) + this.random() * 0.2,
    );
  }

  /** Where the line under the word goes. */
  private lineY() {
    const box = this.boxes().line;
    return box ? box.top + box.height / 2 : this.height * 0.62;
  }

  /** The beats the particles act on, which `t`, seconds into the story, has reached. */
  private cue(t: number) {
    const grains = this.grains;
    if (!this.flown && t >= BEATS.flown) this.fly();
    while (this.said < SCRIPT.length && t >= (SCRIPT[this.said]?.at ?? 0)) {
      const index = this.said++;
      const beat = SCRIPT[index];
      if (!beat) break;
      const story = index < STORY_LINES;
      // the first line after the star's life rises out of the galaxy; the next reshapes from it
      if (index === STORY_LINES) this.outOfTheGalaxy(beat.at);
      const { y } = sceneCentre(this.width, this.height);
      const across = Math.min(this.width, this.height);
      this.writeLine(beat.line, story ? y + across * 0.2 : y + across * 0.37, 0);
    }
    if (!this.poured && t >= BEATS.pour) {
      this.poured = true;
      // what is left of the words falls into the cloud
      const middle = sceneCentre(this.width, this.height);
      for (let i = 0; i < grains.count; i++) {
        const a = (grains.phase[i] as number) * 5.1;
        const r = 30 + 90 * (((grains.phase[i] as number) * 1.7) % 1);
        grains.tell(
          i,
          middle.x + Math.cos(a) * r,
          middle.y + Math.sin(a) * r,
          grains.size[i] as number,
          0,
          (((grains.phase[i] as number) * 2.9) % 1) * 0.8,
        );
        grains.stiff[i] = 18 + (grains.stiff[i] as number) * 0.2;
      }
    }
    if (!this.wordBack && t >= TOUR + T.word) {
      this.wordBack = true;
      this.letterOwners = [];
      this.wordText = "";
      for (let i = 0; i < grains.count; i++)
        grains.stiff[i] = 26 + ((grains.phase[i] as number) % 30);
      grains.loosen(grains.of(OWN_LINE), AIR);
      this.writeWord(TITLE, false, 0);
    }
    if (!this.underBack && t >= TOUR + T.under) {
      this.underBack = true;
      this.writeLine(LINE, this.lineY(), 0);
    }
  }

  /** The view has moved all the way in: the word has flown past, and its grains, off screen where
   * they went, are ready to come back for what is said next. */
  private fly() {
    this.flown = true;
    const grains = this.grains;
    for (let i = 0; i < grains.count; i++) {
      if (i === grains.pinned) continue;
      const phase = grains.phase[i] as number;
      // the air it flew through: faint, everywhere, there for what is said next to gather from
      const x = ((phase * 1.37) % 1) * this.width;
      const y = ((phase * 2.11) % 1) * this.height;
      grains.x[i] = grains.homeX[i] = grains.nextX[i] = x;
      grains.y[i] = grains.homeY[i] = grains.nextY[i] = y;
      grains.vx[i] = grains.vy[i] = 0;
      grains.light[i] = 0;
      grains.lightTo[i] = grains.nextLight[i] = AIR;
      grains.wait[i] = -1;
      grains.owner[i] = LOOSE;
    }
    if (grains.pinned >= 0) grains.light[grains.pinned] = grains.lightTo[grains.pinned] = 0;
    this.letterOwners = [];
    this.wordText = "";
  }

  /** What gives the line after the star's life its particles: they rise out of the galaxy's own
   * place, unseen until they move. */
  private outOfTheGalaxy(at: number) {
    const grains = this.grains;
    const clock = (this.started ?? now()) + at;
    const { unit, centre, view } = this.stage(at - TOUR, this.cameraAt(clock));
    const flat = Math.sin(view.elevation);
    for (let i = 0; i < grains.count; i++) {
      const phase = grains.phase[i] as number;
      const r = 0.25 + 0.85 * ((phase * 2.1) % 1);
      const a = phase * 3.3;
      grains.x[i] = centre.x + unit * r * Math.cos(a);
      grains.y[i] = centre.y + unit * r * Math.sin(a) * flat;
      grains.vx[i] = grains.vy[i] = 0;
      grains.stiff[i] = 26 + (phase % 30);
      grains.lightTo[i] = 0;
      grains.light[i] = 0;
    }
    grains.loosen(grains.of(OWN_LINE), 0);
  }

  /** Steps the particles to `until` on the mark's clock, each beat in its place. A frame long late
   * (a hidden window) doesn't catch up: what they were told still happens, as they move on. */
  private stepTo(until: number) {
    let steps = Math.max(0, Math.floor((until - this.steppedTo) / GRAIN_STEP));
    if (!this.scrubbing && steps > 16) {
      this.steppedTo = until - 16 * GRAIN_STEP;
      steps = 16;
    }
    for (let k = 0; k < steps; k++) {
      this.steppedTo += GRAIN_STEP;
      if (this.started !== null) this.cue(this.steppedTo - this.started);
      this.grains.step();
    }
    // going home, each goes out as it reaches the galaxy, and any still on its way at the end of the
    // flight where it is
    const home = this.leavingTo;
    if (home) {
      const late = this.steppedTo - this.leftAt >= FLIGHT;
      const grains = this.grains;
      for (let i = 0; i < grains.count; i++)
        if (
          late ||
          Math.hypot((grains.x[i] as number) - home.x, (grains.y[i] as number) - home.y) < 18
        ) {
          grains.lightTo[i] = 0;
          grains.sizeTo[i] = 0;
        }
    }
    this.ahead = clamp(until - this.steppedTo, 0, GRAIN_STEP);
  }

  /** The frame harness jumps to a moment: every step up to it is taken at once. */
  scrubbing = false;

  /** For the frame harness: `at` seconds into the story, from wherever it has got to, and held. */
  hold(at: number) {
    const clock = markNow();
    this.started = clock - at;
    this.scrubbing = true;
    this.steppedTo = this.started + this.heldAt;
    this.stepTo(clock);
    this.scrubbing = false;
    this.heldAt = at;
    this.steppedTo = clock;
    this.ahead = 0;
  }

  /** Seconds into the intro, from when the person began; before then, less than zero. The
   * tour's times (T) are from TOUR. */
  elapsed() {
    return this.started === null ? -1 : now() - this.started;
  }

  /** Starts scene `index` at its time: everything turns to its form, and the camera moves from where it is. */
  enter(index: number, clock: number) {
    const scene = SCENES[index];
    if (!scene) return;
    const when = (this.started ?? clock) + TOUR + scene.at;
    turnTo(
      this.streams,
      { shape: scene.form === "star" ? "pulsar" : scene.form, ink: "accent", growth: 1 },
      when,
    );
    this.look = {
      form: scene.form,
      was: this.scene < 0 ? scene.form : this.look.form,
      since: when,
      camera: { from: this.scene < 0 ? scene.camera : this.cameraAt(clock), to: scene.camera },
    };
    this.scene = index;
  }

  cameraAt(clock: number): Camera {
    const k = easeInOutSine((clock - this.look.since) / 2.8);
    const { from, to } = this.look.camera;
    return {
      zoom: lerp(from.zoom, to.zoom, k),
      elevation: lerp(from.elevation, to.elevation, k),
      roll: lerp(from.roll, to.roll, k),
      perspective: lerp(from.perspective, to.perspective, k),
    };
  }

  /** Where the galaxy is drawn, and from where it is seen, for the time into the intro. */
  stage(t: number, camera: Camera) {
    const rest = markLayout(this.markWidth, this.streams.growth.to);
    // the camera drifts in, and around, slowly, the whole tour long
    // its drift runs on into the rise, whose own easing brings it to rest
    const tour = Number.isFinite(t) ? Math.min(t, T.rise + T.riseFor) : T.rise + T.riseFor;
    const big =
      Math.min(this.width * 0.24, this.height * 0.34) *
      camera.zoom *
      (1 + 0.005 * tour) *
      dolly(t) *
      // the view draws back out of the cloud, which it starts well inside
      4.5 ** (1 - easeInOutCubic((t - CLOUD_SHOWS) / 3.8));
    const k = easeInOutSine((t - T.rise) / T.riseFor);
    // a zoom reads as even when its scale changes by the same ratio each moment
    const unit = big * (rest.unit / big) ** k;
    // the fine stars draw the spiral until it is nearly the mark's size; only
    // then do the mark's own particles take over
    const fine = clamp((k - 0.55) / 0.4);
    return {
      unit,
      centre: { x: this.width / 2, y: lerp(this.height * 0.44, rest.centre.y, k) },
      // dots keep nearly their size: the forms grow finer, not blobbier
      scale: (rest.unit / unit) ** 0.85,
      view: {
        elevation: lerp(camera.elevation, REST.elevation, k),
        azimuth: lerp(0.035 * tour + orbit(tour), 0, k),
        roll: lerp(camera.roll, REST.roll, k),
        perspective: lerp(camera.perspective, REST.perspective, k),
      },
      // how much of what the galaxy is too small to show still shows
      detail: 1 - fine * fine * (3 - 2 * fine),
      rising: k,
    };
  }

  /** Matter's particles as they show now, `intro` seconds into the story. */
  private grainFrame(intro: number, ink: Lin, glint: Lin): GrainFrame {
    const middle = sceneCentre(this.width, this.height);
    const from = this.pickedAt ?? middle;
    const moving = this.pickedAt !== null && !this.flown;
    const going = moving ? easeInOutSine((intro - BEATS.lean) / (BEATS.flown - BEATS.lean)) : 0;
    const across = moving ? easeInOutSine(intro / 1.5) : 1;
    const to = this.pickedAt && moving ? mixedSpot(from, middle, across) : from;
    return {
      data: this.grains.fill(this.ahead),
      from: moving ? [from.x, from.y] : [0, 0],
      to: moving ? [to.x, to.y] : [0, 0],
      zoom: moving ? DIVE ** going : 1,
      // whatever hasn't flown out of sight by the end of the dive has faded by then
      fade: moving ? 1 - smooth(BEATS.flown - 0.8, BEATS.flown - 0.05, intro) : 1,
      darkening: false,
      time: this.shimmer,
      ink,
      glint,
      inkWas: ink,
      glintWas: glint,
      wave: 1,
    };
  }

  /** The point of light the view has moved in on, and the particle the pointer is on. */
  private lightOfTheQuark(intro: number, top: Layer, at: Spot) {
    const glow = this.hoverGlow;
    const over = this.hovered;
    if (over >= 0) {
      const x = this.grains.x[over] as number;
      const y = this.grains.y[over] as number;
      const glide = glow.light < 0.02 ? 1 : 1 - Math.exp(-this.gap * 30);
      glow.x += (x - glow.x) * glide;
      glow.y += (y - glow.y) * glide;
    }
    glow.light +=
      ((over >= 0 ? 1 : 0) - glow.light) * (1 - Math.exp(-this.gap * (over >= 0 ? 14 : 7)));
    if (glow.light > 0.01) {
      const breath = 1 + 0.08 * Math.sin(now() * 5);
      const white = this.palette.accent[4] ?? [1, 1, 1];
      top.put(SHAPE.glow, glow.x, glow.y, 34 * breath, white, 1.5 * glow.light, 1, 0, 1);
    }
    if (this.pickedAt === null || intro < 0) return;
    const arrived = easeInOut(intro / BEATS.flown);
    const gone = easeInOutSine((intro - BEATS.cloud - 0.2) / 2);
    if (gone >= 1) return;
    const radius = lerp(14, 96, arrived) * (1 + 0.035 * Math.sin(intro * 2.6)) * lerp(1, 0.3, gone);
    // it never sits still: its light turns slowly through the colour charges
    const turn = ((intro * 0.22) % 1) * CHARGES.length;
    const charge = mixed(
      hex(CHARGES[Math.floor(turn) % CHARGES.length] as string),
      hex(CHARGES[(Math.floor(turn) + 1) % CHARGES.length] as string),
      turn % 1,
    );
    const shine = lerp(1.4, 2.2, arrived) * (1 - gone) * smooth(0, 0.35, intro);
    // a halo in its colour around a point too hot to have one
    top.put(SHAPE.glow, at.x, at.y, radius * 2, charge, shine * 0.55, 1, 0, 0);
    top.put(SHAPE.glow, at.x, at.y, radius * 0.5, [1, 1, 1], shine * 1.4, 1, 0, 1);
  }

  /** The word before the story, and the point of light the story starts on: only the particles
   * draw, in the dark. */
  private drawQuiet(renderer: Renderer, intro: number): IntroFrame {
    const accent = this.palette.accent;
    const grains = this.grainFrame(intro, accent[3] ?? [1, 1, 1], accent[4] ?? [1, 1, 1]);
    const at = this.pickedAt
      ? mixedSpot(
          this.pickedAt,
          sceneCentre(this.width, this.height),
          this.flown ? 1 : easeInOutSine(intro / 1.5),
        )
      : { x: 0, y: 0 };
    this.lightOfTheQuark(intro, this.layers.top, at);
    const lifted = easeInOutSine(intro);
    renderer.render({
      touring: false,
      stars: false,
      soft: false,
      lensing: false,
      volume: false,
      shafts: null,
      dust: 0,
      layers: this.layers,
      grains,
      scene: {},
      post: {
        exposure: 1.05,
        // its light spills softly once the story starts
        bloom: lerp(0.55, 0.75, lifted),
        threshold: lerp(0.9, 0.55, lifted),
        chroma: 0,
        ripples: [],
        shadow: [0, 0, 0],
        grain: 0,
        time: now() % 1000,
      },
    });
    return { dim: DARK, hole: null, darkening: false };
  }

  /** One frame, of the display's frame at `stamp` seconds on the mark's clock. Says what the page
   * around the canvas should show. */
  draw(stamp?: number): IntroFrame {
    frameTime = stamp ?? null;
    try {
      return this.drawFrame();
    } finally {
      frameTime = null;
    }
  }

  /** Frames left of the canvas multiplying the sky, as it does under a light theme's card; and
   * when the shaders were ready. */
  private darkeningLeft = DARKENING_FRAMES;
  private readyAt: number | null = null;

  /**
   * Once the shaders are ready, a step a frame: has the page multiply the sky by the blank canvas
   * for a few frames, which it otherwise first does on a light theme's card, and composite the
   * mark beside it (onboarding.css); then draws each of the story's passes once
   * (`Renderer.warm`). So none is first met while something moves. Answers what the page shows
   * while the canvas is blank, or null once the word may show: all is done, or WORD_WAITS has
   * passed, the rest then drawn a pass a frame with the word's own frames. `trial` leaves either
   * out.
   */
  prepare(trial: { intro: boolean; page: boolean }): { darkening: boolean } | null {
    if (this.lostFor !== null) {
      this.lostFor += 1;
      return { darkening: false };
    }
    const renderer = this.renderer;
    if (!renderer?.ready()) return { darkening: false };
    // back from a lost context, it shows again once its programs are ready to draw
    if (this.canvas) this.canvas.hidden = false;
    this.readyAt ??= now();
    renderer.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio);
    if (trial.page && this.darkeningLeft > 0) {
      this.darkeningLeft -= 1;
      renderer.blank(true);
      return { darkening: true };
    }
    const warming = trial.intro && renderer.warm();
    return warming && this.shown === null && now() - this.readyAt < WORD_WAITS
      ? { darkening: false }
      : null;
  }

  private drawFrame(): IntroFrame {
    const renderer = this.renderer;
    if (!renderer) return { dim: 0, hole: null, darkening: false };
    renderer.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio);
    const { palette } = this;
    const { back, hole: horizon, front, top } = this.layers;
    for (const layer of Object.values(this.layers)) layer.clear();
    const intro = this.elapsed();
    if (this.shown !== null) {
      const clock = now();
      this.gap = clamp(clock - this.shimmeredAt, 0, 0.1);
      this.shimmer += this.gap;
      this.shimmeredAt = clock;
      this.stepTo(clock);
    }
    if (this.cards) return this.drawCards(renderer);
    if (intro < BEATS.cloud) return this.drawQuiet(renderer, intro);
    // the tour, from where its cloud starts to show
    const t = intro - TOUR;
    const clock = (this.started ?? now()) + intro;
    const touring = t < T.rise + T.riseFor;
    if (touring) {
      const index = sceneAt(t);
      if (index !== this.scene) this.enter(index, clock);
    }
    const stage = this.stage(t, this.cameraAt(clock));
    const { unit, view } = stage;
    // the cloud comes up out of the dark around the point of light
    const dawn = easeInOutSine((intro - BEATS.cloud) / T.dawn);
    // the soft spill of light gives way to the tour's crisp one as it comes
    const handed = easeInOutSine((intro - BEATS.cloud) / 3.35);
    const { form, was, since } = this.look;
    const u = clock - since;
    const accent = palette.accent;
    const white = accent[4] ?? [1, 1, 1];
    const bright = accent[3] ?? [1, 1, 1];

    // ── the moments it changes, and how they shake the view ──
    const nova = SCENES[1]?.at ?? 0;
    const collapse = SCENES[2]?.at ?? 0;
    const collapsed = collapse + IMPLODE;
    const opened = (SCENES[3]?.at ?? 0) + 0.5;
    const moments: [number, number, number][] = [
      [T.ignite, 0.3, 0.3], // the star igniting
      [nova, 1, 0.1], // the supernova
      [collapsed, 0.55, 0.12], // the collapse, and its burst
      [opened, 0.2, 0.4], // the galaxy opening
    ];
    const flash = touring
      ? Math.max(
          0,
          // each comes up over a few frames, however sudden it is, and dies away
          ...moments.map(([at, power, rise]) =>
            t >= at && t < at + 0.9
              ? power * easeInOutSine((t - at) / rise) * (1 - (t - at) / 0.9) ** 2
              : 0,
          ),
        )
      : 0;
    // a blow shakes the view at once, but never in a single frame's jump
    const shakeOf = (at: number, amp: number) =>
      t >= at && t < at + 0.9
        ? amp * easeInOutSine((t - at) / 0.04) * (1 - (t - at) / 0.9) ** 2
        : 0;
    const shake = touring ? shakeOf(nova, 7) + shakeOf(collapsed, 5) : 0;
    const centre = {
      x: stage.centre.x + shake * Math.sin(t * 93),
      y: stage.centre.y + shake * Math.cos(t * 71),
    };
    /** The world, as the camera sees it, on screen. */
    const seen = (w: readonly [number, number, number]) => {
      const c = toCamera(view, w);
      const near = 1 / Math.max(0.25, 1 - view.perspective * c.depth);
      return { x: centre.x + unit * near * c.x, y: centre.y + unit * near * c.y, depth: c.depth };
    };

    // ── the pulsar feeds on its nebula and spins up, faster and faster, until it collapses ──
    const feeding = clamp((t - (collapse - FEEDING)) / FEEDING, 0, 1 + IMPLODE / FEEDING);
    const spin = 2.1 * clock + 7 * feeding ** 3;
    const pull = feeding ** 2;
    const gathering = clamp((t - T.collapse) / (T.ignite - T.collapse));
    const fall = easeInOut(gathering);
    const starForm = touring && form === "star";
    // the cocoon, blown away by the new star's light and wind
    // slowly at first, the light breaking out along the outflow, then most of it
    const blown = starForm ? blownAt(t) : 1;
    // the protostar's warmth, its disk's dark lane, the hourglass its outflow carves, and the star's light on all of it
    const heat = starForm ? clamp((gathering - 0.15) / 0.65) ** 1.5 : 0;
    const lane = starForm ? clamp((gathering - 0.4) / 0.3) * (1 - clamp((t - T.ignite) / 1.2)) : 0;
    const outflow = starForm ? clamp((gathering - 0.45) / 0.4) : 0;
    const lit = starForm && t > T.ignite ? easeInOutSine((t - T.ignite) / 0.7) : 0;

    // how much of each form shows
    const cloudy = starForm ? lerp(0.22, 1, gathering ** 2) : 1;
    // the star shines from its ignition until the supernova, which outshines it at once
    const shining = touring
      ? form === "star"
        ? easeInOutSine((t - T.ignite) / 0.8)
        : was === "star"
          ? 1 - clamp(u / 0.15)
          : 0
      : 0;
    // its fuel spent, it swells slowly into a red supergiant, steadily enough to see it grow;
    // then its core gives way
    const swell = starForm
      ? easeInOutSine((t - T.swell) / (T.fail - T.swell))
      : was === "star"
        ? 1
        : 0;
    const failing = starForm ? easeIn((t - T.fail) / (nova - T.fail)) : was === "star" ? 1 : 0;
    const pulsing = touring
      ? form === "pulsar"
        ? clamp(u / 1.2)
        : was === "pulsar" && form === "blackHole"
          ? 1 - easeIn(u / IMPLODE)
          : 0
      : 0;
    const shadow = touring
      ? form === "blackHole"
        ? { size: easeOut((u - IMPLODE + 0.05) / 1.3), alpha: 1 }
        : was === "blackHole" && form === "galaxy"
          ? { size: lerp(1, 0.25, easeInOut(u / 2.8)), alpha: 1 - easeInOut(u / 2.8) }
          : { size: 0, alpha: 0 }
      : { size: 1, alpha: 0 };
    const disk = touring ? shadow.size * shadow.alpha * stage.detail : 0;
    const swallowed =
      touring && form === "blackHole"
        ? u < IMPLODE
          ? easeIn(u / IMPLODE)
          : 1 - clamp((u - IMPLODE) / 0.6)
        : 0;
    const galaxyFormed = touring && form === "galaxy" ? easeInOut(u / 2.6) : 0;
    const open = clamp((view.elevation - 0.25) / 0.6) * galaxyFormed;
    const remnantAge = t - nova;
    const remnant =
      touring && (form === "pulsar" || (form === "blackHole" && u < 2.2))
        ? easeOut(remnantAge / 0.6) *
          (form === "blackHole" ? 1 - clamp(u / 2.2) : 1) *
          (0.55 + 0.45 * Math.exp(-remnantAge * 0.4))
        : 0;
    const lens = 0.26 * 1.12 * shadow.size * shadow.alpha;
    // the supernova's shock front, racing out
    const blastAge = t - nova;
    const shockAt = 0.05 + blastAge * 1.1;
    const shock =
      touring && blastAge >= 0 && blastAge < 1.8
        ? [
            shockAt,
            0.5 * (1 - blastAge / 1.8) ** 1.6 * easeInOutSine(blastAge / 0.12) * stage.detail,
            blastAge,
          ]
        : [0, 0, 0];
    // what is left of the cloud, lit by the blast an instant before its shock blows it away
    const ejecting = touring && form === "pulsar" && was === "star" && blastAge < 0.8;
    const blastLight = ejecting
      ? 16 * (1 - blastAge / 0.8) ** 2 * easeInOutSine(blastAge / 0.1)
      : 0;
    // the eye takes the flash, then sees in it, darker a while after
    const glare =
      touring && blastAge >= 0 ? easeInOutSine(blastAge / 0.14) * Math.exp(-blastAge / 0.9) : 0;

    // ── light behind everything ──
    const glow = (layer: Layer, radius: number, intensity: number, color: Lin = white) =>
      layer.put(SHAPE.haze, centre.x, centre.y, radius * 2, color, intensity * stage.detail);
    // the forming star's jets: a thin beam through its poles, brightest near it, knots of hotter
    // gas running out along it, until it shines
    const jets = outflow * (1 - clamp((t - T.ignite) / 0.8));
    if (jets > 0) {
      const axis = toCamera(view, [0, 1, 0]);
      const across = Math.hypot(axis.x, axis.y) || 1;
      const angle = Math.atan2(axis.x, -axis.y);
      const reach = unit * 0.5 * (0.1 + 0.85 * outflow);
      const thin = unit * 0.02;
      back.put(
        SHAPE.haze,
        centre.x,
        centre.y,
        thin,
        mixed(palette.warm, bright, 0.5),
        0.07 * jets * stage.detail,
        (2 * reach) / thin,
        angle,
      );
      for (const side of [1, -1]) {
        const near = side * axis.depth > 0 ? 1 : 0.4;
        for (let i = 0; i < 9; i++) {
          const d = frac(i / 9 + clock * 0.11);
          const at = reach * (0.05 + 0.75 * d);
          back.put(
            SHAPE.haze,
            centre.x + (side * at * axis.x) / across,
            centre.y + (side * at * axis.y) / across,
            unit * (0.02 + 0.035 * d),
            mixed(palette.warm, bright, d),
            0.07 * jets * near * (1 - d) ** 2 * clamp(d / 0.08) * stage.detail,
            2.4,
            angle,
          );
        }
      }
    }
    // the planets its disk makes once it shines: lit on the side that faces it, so they show as
    // crescents near it; hidden behind it, dark against it in front; red-hot and swallowed as it
    // swells past them; lit by its blast and carried off by it, the ringed one straight at the
    // viewer, dark against the blast, its rim lit
    const swollen =
      (1 + 4.5 * swell) * (1 + 0.04 * swell * Math.sin(clock * 1.6)) * (1 - 0.85 * failing);
    const formed = touring
      ? starForm
        ? smooth(T.ignite + 0.6, T.ignite + 2.4, t)
        : was === "star" && form === "pulsar" && blastAge < THROW.starts + THROW.takes
          ? 1
          : 0
      : 0;
    if (formed > 0 && stage.detail > 0) {
      // how far the star reaches, in units: a point while it shines, the supergiant's face after
      const reach = 0.065 * swollen;
      const light = mixed([1, 1, 1], palette.giant, starForm ? swell : 0);
      const inks = [
        mixed(palette.dust, [1, 1, 1], 0.25),
        accent[2] ?? bright,
        palette.warm,
        palette.reflected,
      ];
      PLANETS.forEach((planet, i) => {
        const ringed = i === RINGED;
        // a zoom reads as even when its scale changes by the same ratio each moment
        const flung =
          ringed && form === "pulsar" ? clamp((blastAge - THROW.starts) / THROW.takes) : 0;
        const nearing = THROW.grows ** (flung ** 1.4);
        const heat = smooth(planet.at * 0.55, planet.at, reach);
        const swallowed = smooth(planet.at * 0.95, planet.at * 1.08, reach);
        const swept =
          blastAge >= 0 && !ringed ? smooth(planet.at - 0.02, planet.at + 0.3, shockAt) : 0;
        const shows = formed * (1 - swallowed) * (1 - swept) * (1 - smooth(0.93, 1, flung));
        if (shows <= 0.001) return;
        const until = ringed ? Math.min(t, nova + THROW.starts) : t;
        const turned =
          planet.from + INNERMOST * (PLANETS[0].at / planet.at) ** 1.5 * (until - T.ignite);
        const out = planet.at + 0.5 * swept;
        const w = [out * Math.cos(turned), 0, out * Math.sin(turned)] as const;
        const on = seen(w);
        const toStar = toCamera(view, [-w[0], -w[1], -w[2]]);
        const length = Math.hypot(toStar.x, toStar.y, toStar.depth) || 1;
        // flung: from where it was, nearly straight at the eye, so it stays in view as it grows
        const fromStar = Math.hypot(on.x - centre.x, on.y - centre.y) || 1;
        const miss = unit * 0.14 * (nearing - 1);
        const x = on.x + (miss * (on.x - centre.x)) / fromStar;
        const y = on.y + (miss * (on.y - centre.y)) / fromStar + 0.4 * miss;
        const across =
          unit * planet.size * nearing * (1 / Math.max(0.25, 1 - view.perspective * on.depth));
        const inFront = on.depth >= 0 || flung > 0;
        // behind the star, hidden where its face covers it
        const covered = inFront
          ? 0
          : 1 -
            smooth(
              unit * reach * 0.92,
              unit * reach * 1.04,
              Math.hypot(on.x - centre.x, on.y - centre.y),
            );
        const layer = inFront ? front : back;
        const blastLit = ringed
          ? blastAge >= 0
            ? Math.exp(-blastAge * 1.2)
            : 0
          : Math.sin(Math.PI * swept);
        const ink = mixed(mixed(inks[i] ?? bright, palette.giant, 0.6 * heat), [1, 1, 1], blastLit);
        const color: Lin = [ink[0] * light[0], ink[1] * light[1], ink[2] * light[2]];
        const amount = shows * (1 - covered) * stage.detail;
        // forming: a clump of the disk's dust drawing in on itself
        const clump = Math.sin(Math.PI * clamp(formed)) * (1 - swept);
        if (clump > 0.01)
          layer.put(
            SHAPE.haze,
            x,
            y,
            across * (5 - 3 * formed),
            palette.dust,
            0.12 * clump * (1 - covered),
          );
        const towardStar = Math.atan2(centre.y - y, centre.x - x);
        const night = mixed(palette.reflected, palette.hydrogen, 0.3);
        const tilt = view.roll + 0.7 * flung;
        // the bands of its clouds, turned with its rings
        const bands = ringed ? 1 + ((((tilt - towardStar) % TAU) + TAU) % TAU) : 0;
        // its rings open as it nears; the far half goes behind it and the near half before it
        const opened = Math.sin(view.elevation + flung) + 0.02;
        const sunk = Math.sqrt(Math.max(0, 1 - opened * opened));
        // the star's light, toward it: across the screen, and out of it toward the viewer
        const lightZ = lerp(toStar.depth / length, -0.92, easeOut(flung * 4));
        const lightAcross = Math.sqrt(Math.max(0, 1 - lightZ * lightZ));
        const lx = Math.cos(towardStar) * lightAcross;
        const ly = Math.sin(towardStar) * lightAcross;
        // where the planet's shadow falls on its rings, away from the star, in their own plane
        const shadowOn = Math.atan2(
          -(-Math.sin(tilt) * opened * lx + Math.cos(tilt) * opened * ly + sunk * lightZ),
          -(Math.cos(tilt) * lx + Math.sin(tilt) * ly),
        );
        const rings = (half: Layer, angle: number) =>
          half.put(
            SHAPE.rings,
            x,
            y,
            across * 2.3,
            mixed(color, [1, 1, 1], 0.3),
            (0.5 + 2.5 * blastLit) * amount,
            opened,
            tilt + angle,
            shadowOn - angle,
          );
        if (ringed) rings(back, Math.PI);
        if (inFront) horizon.put(SHAPE.disc, x, y, across * 0.96, BLACK, shows);
        layer.put(
          SHAPE.planet,
          x,
          y,
          across,
          color,
          (0.95 + 2 * blastLit + 0.8 * clamp(flung * 4)) * amount,
          1,
          towardStar,
          lightZ,
          bands,
        );
        // its night side, just lit by the nebula's light, as it nears
        if (flung > 0)
          layer.put(
            SHAPE.planet,
            x,
            y,
            across,
            night,
            0.05 * amount * clamp(flung * 5),
            1,
            towardStar,
            1,
            bands,
          );
        // the supergiant's heat on it, as it nears
        if (heat > 0.01)
          layer.put(SHAPE.haze, x, y, across * 3, palette.giant, 0.4 * heat * amount);
        if (ringed) rings(layer, 0);
        if (!ringed) return;
        // its moons, in the rings' plane, lit as it is, dark in its shadow, hidden behind it
        const moonInks = [
          mixed(palette.reflected, [1, 1, 1], 0.6),
          mixed(palette.dust, [1, 1, 1], 0.55),
          [0.86, 0.86, 0.88] as Lin,
          mixed(palette.warm, palette.giant, 0.35),
        ];
        const major = [Math.cos(tilt), Math.sin(tilt)] as const;
        const minor = [-Math.sin(tilt), Math.cos(tilt)] as const;
        MOONS.forEach((moon, m) => {
          const round =
            moon.from + INNERMOST_MOON * (MOONS[0].at / moon.at) ** 1.5 * (t - T.ignite);
          const along = across * moon.at * Math.cos(round);
          const out = across * moon.at * Math.sin(round);
          const up = out * opened;
          const ox = along * major[0] + up * minor[0];
          const oy = along * major[1] + up * minor[1];
          const oz = out * sunk;
          const far = oz < 0;
          // behind the planet from the star, it is in the planet's shadow
          const behind = -(ox * lx + oy * ly + oz * lightZ);
          const off = Math.hypot(ox + behind * lx, oy + behind * ly, oz + behind * lightZ);
          const shaded = behind > 0 ? 1 - smooth(across * 0.44, across * 0.56, off) : 0;
          const hidden = far ? 1 - smooth(across * 0.46, across * 0.52, Math.hypot(ox, oy)) : 0;
          const shown = amount * (1 - hidden);
          if (shown <= 0.001) return;
          const mx = x + ox;
          const my = y + oy;
          const wide = Math.max(2.4, across * moon.size);
          const moonInk = mixed(moonInks[m] ?? bright, [1, 1, 1], blastLit);
          const moonColor: Lin = [
            moonInk[0] * light[0],
            moonInk[1] * light[1],
            moonInk[2] * light[2],
          ];
          const moonLayer = far ? back : layer;
          if (!far && inFront) horizon.put(SHAPE.disc, mx, my, wide * 0.96, BLACK, shows);
          moonLayer.put(
            SHAPE.moon,
            mx,
            my,
            wide,
            moonColor,
            (1.1 + 2 * blastLit + 0.8 * clamp(flung * 4)) * shown * (1 - 0.92 * shaded),
            1,
            towardStar,
            lightZ,
            m * 1.7 - towardStar + 0.05 * clock,
          );
          if (flung > 0)
            moonLayer.put(
              SHAPE.moon,
              mx,
              my,
              wide,
              night,
              0.05 * shown * clamp(flung * 5),
              1,
              towardStar,
              1,
              m * 1.7 - towardStar + 0.05 * clock,
            );
        });
      });
    }
    // the star: a hot point with a corona and diffraction spikes; swelling into a red supergiant,
    // its cooler face boiling and slowly pulsing, until its core gives way
    if (shining > 0) {
      const size = swollen;
      const tone = mixed(white, palette.giant, swell);
      back.put(
        SHAPE.star,
        centre.x,
        centre.y,
        unit * 0.12 * size,
        tone,
        2.4 * shining * ((1 - swell) ** 2 + 0.6 * failing) * stage.detail,
      );
      glow(
        back,
        unit * 0.2 * size,
        0.2 * shining * (1 - 0.7 * swell),
        mixed(bright, palette.giant, swell),
      );
      back.put(
        SHAPE.face,
        centre.x,
        centre.y,
        unit * 0.13 * size,
        palette.giant,
        0.3 * swell * shining * (1 - failing) * stage.detail,
        1,
        0,
        clock,
      );
      for (let i = 0; i < 6 && swell > 0; i++) {
        const a = (i * Math.PI) / 3 + clock * 0.3;
        const off = unit * 0.05 * size * (0.6 + 0.4 * Math.sin(clock * 1.3 + i * 2.1));
        back.put(
          SHAPE.haze,
          centre.x + Math.cos(a) * off,
          centre.y + Math.sin(a) * off,
          unit * 0.2 * size,
          i % 2 ? palette.giant : palette.pink,
          0.1 * swell * shining * (1 - failing) * stage.detail,
        );
      }
      top.put(
        SHAPE.rays,
        centre.x,
        centre.y,
        unit * 0.75 * (1 + 0.3 * swell),
        white,
        0.6 * shining * (1 - swell) ** 2 * (1 - failing) * stage.detail,
        1,
        0.08,
        520,
      );
    }

    // the pulsar: a tiny, fierce star; its beams sweep round with it, and pulse each time one faces the viewer
    if (pulsing > 0 && stage.detail > 0) {
      const m = [
        Math.sin(1.15) * Math.cos(spin),
        Math.cos(1.15),
        Math.sin(1.15) * Math.sin(spin),
      ] as const;
      const tip = seen([m[0] * 1.3, m[1] * 1.3, m[2] * 1.3]);
      const length = Math.hypot(tip.x - centre.x, tip.y - centre.y);
      const angle = Math.atan2(tip.x - centre.x, -(tip.y - centre.y));
      const facing = Math.abs(toCamera(view, m).depth) ** 14;
      back.put(
        SHAPE.cone,
        centre.x,
        centre.y,
        length * 0.3,
        bright,
        (0.5 + 1.2 * facing) * pulsing * stage.detail,
        1 / 0.15,
        angle,
      );
      back.put(SHAPE.star, centre.x, centre.y, unit * 0.05, white, 2.6 * pulsing * stage.detail);
      glow(back, unit * 0.09, 0.22 * pulsing, bright);
      // the pulse
      back.put(
        SHAPE.star,
        centre.x,
        centre.y,
        unit * 0.1,
        white,
        3.5 * facing * pulsing * stage.detail,
      );
      top.put(
        SHAPE.rays,
        centre.x,
        centre.y,
        unit * 0.5,
        white,
        0.6 * facing * pulsing * stage.detail,
        1,
        0.1,
        320,
      );
    }

    // the black hole: its disk's hot inner edge, the horizon, the light bent around it, a hot spot
    if (disk > 0) {
      const radius = 0.26 * unit * shadow.size;
      back.put(
        SHAPE.haze,
        centre.x,
        centre.y,
        radius * 6.4,
        bright,
        0.35 * disk,
        Math.sin(view.elevation) + 0.02,
      );
      horizon.put(SHAPE.disc, centre.x, centre.y, radius * 2, BLACK, shadow.alpha);
      front.put(
        SHAPE.ring,
        centre.x,
        centre.y,
        (radius * 1.04 * 2) / 0.9,
        palette.ring,
        1.4 * disk,
        1,
        0,
        0.02,
      );
      const r = 1.42;
      const theta = clock * (2.4 / r ** 1.5) * 1.1;
      const spot = seen([r * Math.cos(theta) * 0.26, 0, r * Math.sin(theta) * 0.26]);
      const lit = 0.5 + 0.5 * Math.max(0, Math.cos(theta));
      (spot.depth < 0 ? back : front).put(
        SHAPE.haze,
        spot.x,
        spot.y,
        unit * 0.12,
        bright,
        1.2 * disk * lit,
      );
      (spot.depth < 0 ? back : front).put(
        SHAPE.star,
        spot.x,
        spot.y,
        unit * 0.04,
        white,
        3 * disk * lit,
      );
    }
    // as it shrinks into the title bar, its own particles take over as the stars
    // fade, together always the whole of it; then the galaxy up there takes over
    if (touring && stage.detail < 1) {
      const frame = advance(this.streams, clock, false);
      const handOff = clamp((t - (T.rise + T.riseFor - T.handOff)) / T.handOff);
      const handover = (1 - stage.detail) * (1 - handOff);
      // its glow too, behind its dots, as the mark paints it
      for (const each of frame.glows) {
        const glow = paintedGlow(each, unit, centre, this.inks, this.dot);
        back.put(
          SHAPE.haze,
          glow.x,
          glow.y,
          glow.size,
          linear(colorOf(this.inks, glow) ?? [0, 0, 0]),
          glow.alpha * 1.4 * handover,
        );
      }
      for (const p of frame.dots) {
        const dot = paintedDot(p, unit, centre, this.dot);
        front.put(
          SHAPE.star,
          dot.x,
          dot.y,
          dot.size * 1.3,
          linear(this.inks.ramps[dot.ink][dot.step]),
          dot.alpha * 1.4 * handover,
        );
      }
    }

    // flashes come from outside any horizon: behind it
    if (touring)
      for (const [at, power, rise] of moments) {
        const age = t - at;
        if (age >= 0 && age < 1.2) {
          const fade = easeInOutSine(age / rise) * (1 - age / 1.2) ** 2;
          back.put(
            SHAPE.star,
            centre.x,
            centre.y,
            unit * 0.25,
            white,
            12 * power * power * fade * stage.detail,
          );
          glow(back, unit * 0.9, 0.35 * power * fade);
          // light too bright to look at spikes in the eye; a black hole's comes from behind its horizon, unseen
          if (at !== collapsed)
            top.put(
              SHAPE.rays,
              centre.x,
              centre.y,
              unit * 2.2 * power,
              white,
              0.7 * power * power * fade * stage.detail,
              1,
              0.08,
              900,
            );
        }
      }

    // ── over everything: shells, the burst, ripples, anamorphic streaks, the galaxy's foreground ──
    const ripples: number[] = [];
    if (touring && stage.detail > 0) {
      // the collapse's gamma-ray burst: two blinding beams out of the poles
      const burst = t - collapsed;
      if (burst >= 0 && burst < 1.6) {
        const fade = easeInOutSine(burst / 0.14) * (1 - burst / 1.6) ** 2;
        const reach = unit * (0.5 + burst * 3.2);
        // soft cones out of its poles, behind the horizon: a line across the black hole reads as a scratch
        back.put(SHAPE.cone, centre.x, centre.y, reach * 0.24, bright, 1.3 * fade, 1 / 0.12, 0);
      }
      // the ripples a black hole's birth sends through space, bending the light they cross
      for (let i = 0; i < 4; i++) {
        const age = t - collapsed - i * 0.22;
        if (age < 0 || age > 3) continue;
        const radius = unit * (0.3 + age * 0.85);
        const strength = 2.2 * easeInOutSine(age / 0.06) * (1 - age / 3) ** 1.2;
        ripples.push(centre.x, centre.y, radius, strength);
      }
      // bright stars in front of the galaxy, twinkling like the sky's own
      if (open > 0) {
        const random = pixelArt.seeded(0x5ca7);
        for (let i = 0; i < 9; i++) {
          const angle = random() * Math.PI * 2;
          const r = 0.45 + random() * 0.85;
          const at = seen([
            Math.cos(angle) * r * 1.2,
            0.15 + random() * 0.2,
            Math.sin(angle) * r * 1.2,
          ]);
          const twinkle = 0.75 + 0.25 * Math.sin(clock * 2.2 + i * 1.7);
          const size = unit * (0.07 + 0.08 * random()) * twinkle;
          top.put(
            SHAPE.rays,
            at.x,
            at.y,
            size,
            white,
            1.4 * open * twinkle * stage.detail,
            1,
            0,
            300,
          );
        }
      }
    }

    this.lightOfTheQuark(intro, top, centre);
    // its heart heats as it gathers, a warm glow deep in the gas well before there is a star
    if (heat > 0 && lit < 1)
      front.put(
        SHAPE.glow,
        centre.x,
        centre.y,
        unit * (0.3 + 0.55 * heat),
        mixed(palette.pink, palette.warm, 0.6),
        1.25 * heat * heat * (1 - lit) * stage.detail,
        1,
        0,
        0.35,
      );
    const frame: Frame = {
      touring,
      stars: touring,
      grains: this.grainFrame(intro, bright, white),
      soft:
        stage.detail > 0 &&
        (remnant > 0 || galaxyFormed > 0 || disk > 0 || form === "pulsar" || (shock[1] ?? 0) > 0),
      lensing: lens > 0.001,
      volume: (starForm && dawn > 0 && blown < 0.999) || ejecting,
      volumeFit: starForm
        ? lerp(0.45, 0.66, easeInOutCubic((t - CLOUD_SHOWS) / 4.8) ** 3) + 0.34 * gathering ** 2
        : 1,
      // once it shines, its light breaks through the gaps in the cloud as it clears
      shafts:
        lit > 0 && blown < 0.999
          ? {
              x: centre.x,
              y: centre.y,
              radius: unit * 0.06,
              strength: 1.1 * lit * (1 - blown) ** 0.6 * stage.detail,
              color: mixed(white, bright, 0.3),
            }
          : null,
      dust: touring ? open * stage.detail : 0,
      layers: this.layers,
      scene: {
        uCentre: [centre.x, centre.y],
        uUnit: unit,
        uCamera: [view.elevation, view.azimuth, view.roll, view.perspective],
        uLens: lens,
        uHole: 0.26 * shadow.size * shadow.alpha,
        uClock: clock,
        uT: t,
        uU: u,
        uForm: FORMS[form],
        uWas: FORMS[was],
        uGathering: gathering,
        uSpin: spin,
        uPull: pull,
        uGrown: 1 + 0.035 * Math.max(0, remnantAge),
        uIgnite: T.ignite,
        uImplode: IMPLODE,
        uBlast: BLAST,
        uChange: CHANGE,
        uScale: stage.scale,
        uDetail: stage.detail,
        uRising: stage.rising,
        uDawn: dawn,
        uCloudy: cloudy,
        "uAccent[0]": accent.flat(),
        uWarm: palette.warm,
        uPink: palette.pink,
        // inside it the whole window is cloud, the dearest it ever is to draw, but all soft: its
        // detail comes as the view draws back
        uCloud: [
          starForm || ejecting ? 1 : 0,
          // and thin, so every ray goes all the way through: it is at its dearest while it is wide
          Math.round(
            VOLUME_STEPS *
              (lerp(0.42, 0.6, easeInOutCubic((t - CLOUD_SHOWS) / 4.8) ** 2) +
                0.4 * gathering ** 2),
          ),
          clock * 0.02,
          ejecting ? 1 : heat,
        ],
        // dimmer while the view is inside it, so what is said there stays readable
        uShow: starForm ? dawn * lerp(0.5, 1, easeInOutCubic((t - CLOUD_SHOWS) / 3.8)) : 1,
        // the red supergiant's light on the cloud, and the blast's
        uBurst: [swell, blastLight],
        uHydrogen: palette.hydrogen,
        uOxygen: palette.oxygen,
        uGold: palette.dust,
        uReflected: palette.reflected,
        uCloudFall: fall,
        uLife: ejecting
          ? [0, Math.max(BLOWN_AT_NOVA, ((shock[0] ?? 0) * 1.15) / 0.95), 0, 1]
          : [outflow, blown, lane, lit],
        uShock: shock,
        uRemnant: [
          remnant,
          (0.06 + 0.6 * easeOut(remnantAge / 2.6)) *
            (1 + 0.035 * Math.max(0, remnantAge)) *
            (1 - 0.3 * pull),
          remnant * pulsing,
          pulsing * (1 - pull),
        ],
        uGalaxy: [galaxyFormed * stage.detail, Math.max(0.05, galaxyFormed)],
        uDust: open * stage.detail,
      },
      post: {
        exposure: 1.05 * (1 + 0.45 * flash) * (1 - 0.15 * swallowed) * (1 - 0.55 * glare),
        bloom: lerp(0.75, 0.55, handed) + 1.0 * flash,
        threshold: lerp(0.55, 0.9, handed),
        // only the brightest moments split the light; at rest, the galaxy stays crisp
        chroma: 1.2 * flash,
        ripples,
        // the horizon stays black: the glare around it doesn't spill in
        shadow: disk > 0 ? [centre.x, centre.y, 0.26 * unit * shadow.size] : [0, 0, 0],
        grain: 0,
        time: clock % 1000,
      },
    };
    renderer.render(frame);
    // light adds to the sky, so the shadow can't darken it: a disc behind the
    // canvas does, where the horizon is
    const shade = disk > 0;
    return {
      // the cloud starts in the dark and the new star lights the sky; a light theme's stays dark
      // under the whole of it, until the person goes on from the end
      dim: Math.max(
        this.light ? DARK * (1 - this.letGoing()) : 0,
        (starForm ? DARK * (1 - blown) : 0) + 0.25 * swallowed,
      ),
      hole: shade
        ? { x: centre.x, y: centre.y, radius: 0.26 * unit * shadow.size, alpha: shadow.alpha }
        : null,
      darkening: false,
    };
  }

  /** How far the sky has come back since the person went on from the end (0–1). */
  private letGoing() {
    return this.lettingGo === null ? 0 : easeInOutSine((now() - this.lettingGo) / 1.6);
  }

  /** The cards' frame: the particles alone, on the sky as it is, through the same picture as the
   * story's, so nothing about them changes as the cards come. A light sky darkens under them, once
   * it has come back and what was added to its dark has faded. */
  private drawCards(renderer: Renderer): IntroFrame {
    const { ink, glint } = this.cardInk;
    const wave = clamp((now() - this.inkSince) / 1.1);
    const back = this.letGoing();
    const darkening = this.cardInk.darkening && back >= 1;
    this.lightOfTheQuark(-1, this.layers.top, { x: 0, y: 0 });
    renderer.render({
      touring: false,
      stars: false,
      soft: false,
      lensing: false,
      volume: false,
      shafts: null,
      dust: 0,
      layers: this.layers,
      grains: {
        data: this.grains.fill(this.ahead),
        from: [0, 0],
        to: [0, 0],
        zoom: 1,
        fade: 1,
        darkening,
        time: this.shimmer,
        ink,
        glint,
        inkWas: this.inkWas.ink,
        glintWas: this.inkWas.glint,
        wave,
      },
      scene: {},
      post: {
        exposure: 1.05,
        bloom: 0.55,
        threshold: 0.9,
        chroma: 0,
        ripples: [],
        shadow: [0, 0, 0],
        grain: 0,
        time: now() % 1000,
      },
    });
    return { dim: this.light ? DARK * (1 - back) : 0, hole: null, darkening };
  }
}

/** Where the particles lie under the cards, as shares of the window's width and height: all
 * across it, in uneven clumps. No card moves them: its glass has the sky under it. */
function haloSeeds() {
  const random = pixelArt.seeded(0x68616c6f);
  const seeds: { u: number; v: number }[] = [];
  for (let tries = 0; seeds.length < HALO && tries < HALO * 8; tries++) {
    const u = random();
    const v = random();
    const clump =
      0.5 + 0.5 * Math.sin(u * 23 + 2 * Math.sin(v * 9)) * Math.cos(v * 19 + 2 * Math.sin(u * 7));
    if (random() < 0.2 + 0.8 * clump * clump) seeds.push({ u, v });
  }
  return seeds;
}

const mixedSpot = (a: Spot, b: Spot, k: number): Spot => ({
  x: lerp(a.x, b.x, k),
  y: lerp(a.y, b.y, k),
});
