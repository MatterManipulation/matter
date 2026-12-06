import { pixelArt } from "@matter/ui";
import type { ThemePalette } from "../../../sdk/appearance.ts";
import { markNow } from "../../clock.ts";
import type { StreamInks } from "../../nucleus-streams.ts";
import {
  GRAIN_STEP,
  Grains,
  keptLetters,
  LOOSE,
  PUSH_REACH,
  type Spot,
} from "../../particles/grains.ts";
import { balanced, inkOf, lettersOf, widthOf } from "../../particles/ink.ts";
import { type GrainFrame, type Lin, Renderer } from "./renderer.ts";
import { ASK, BEATS, clamp, easeInOutSine, endFor, TITLE } from "./timeline.ts";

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
/** Who holds a grain: the line, what the cards lie in; each letter of the word has an owner of its
 * own from here up. */
const OWN_LINE = 0;
const OWN_HALO = 1;
const OWN_LETTERS = 2;
/** Who holds every grain once the first open has ended, going home into the galaxy. */
const HOME = -2;
/** How many particles lie across the window under the cards, how large and how bright. */
const HALO = 3600;
const HALO_SIZE = 3.4;
const HALO_LIGHT = 0.95;
const HALO_DRIFT = 9;

/** How dark the sky is while the name waits. */
export const DARK = 0.82;
/** Seconds the dark takes to lift off a dark theme's sky as the word gathers, and off a light
 * theme's once the person goes on from the end. */
const LIFT = 1.6;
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

/** A theme colour, from sRGB 0–255 to linear light. */
const linear = (color: readonly number[] | undefined): Lin => {
  const [r = 255, g = 255, b = 255] = color ?? [];
  return [(r / 255) ** 2.2, (g / 255) ** 2.2, (b / 255) ** 2.2];
};

/** Where the page sets the word and the line under it; the particles write them there. */
export interface IntroBoxes {
  word: DOMRect | null;
  line: DOMRect | null;
}

/** What the page around the canvas shows this frame: how dark the sky goes. */
export interface IntroFrame {
  dim: number;
  /** The particles darken the sky rather than add to it. */
  darkening: boolean;
}

/** Directs the intro: what Matter's particles write, and when; the renderer lights the picture.
 * Every moment after the name is a function of the time since, the particles stepped there at a
 * fixed step, and `node scripts/intro-frames.mjs` draws any one on its own, to check by eye. */
export class IntroDirector {
  /** When the word first showed, and when the person gave their name: before then, it asks. */
  shown: number | null = null;
  started: number | null = null;
  /** The name the person gave, which the intro ends on; empty, it ends on "Matter". */
  name = "";
  renderer?: Renderer;
  width = window.innerWidth;
  height = window.innerHeight;

  /** The particles' own colours: the accent's two brightest, in linear light. */
  private accent: { ink: Lin; glint: Lin };
  /** The font the words are set in, and where the word and the line under it are on the page. */
  private font: string;
  private boxes: () => IntroBoxes;
  /** The theme is light: the intro plays in the dark all the same, and gives the sky back at its end. */
  private light: boolean;

  /** Matter's particles, stepped up to `steppedTo` on the mark's clock. */
  private grains: Grains;
  private haloSeeds: { u: number; v: number }[];
  private steppedTo = 0;
  /** The shimmer's own time, which stops as they come to rest; and when it last moved on. */
  private shimmer = 0;
  private shimmeredAt = 0;
  /** How far the particles should show past their last step. */
  private ahead = 0;
  /** For the frame harness: how far it has stepped. */
  private heldAt = 0;
  private random = pixelArt.seeded(0x71756172);
  /** The word as written, and who holds each of its letters. */
  private wordText = "";
  private letterOwners: number[] = [];
  private nextOwner = OWN_LETTERS;
  /** Whether the word and the line under it have been written at the end. */
  private wordBack = false;
  private underBack = false;
  /** When the person went on from the end, on the mark's clock. */
  private lettingGo: number | null = null;
  /** The cards have come: how the particles draw on this sky. */
  private cards = false;
  private cardInk: { ink: Lin; glint: Lin; darkening: boolean } = {
    ink: [1, 1, 1],
    glint: [1, 1, 1],
    darkening: false,
  };
  private inkWas = this.cardInk;
  private inkSince = Number.NEGATIVE_INFINITY;

  constructor(inks: StreamInks, theme: ThemePalette, font: string, boxes: () => IntroBoxes) {
    this.accent = {
      ink: linear(inks.ramps.accent[3]),
      glint: linear(inks.ramps.accent[4]),
    };
    this.light = theme.mode === "light";
    this.font = font;
    this.boxes = boxes;
    this.grains = new Grains(GRAINS, pixelArt.seeded(0x6772), this.width, this.height);
    this.haloSeeds = haloSeeds();
  }

  /** Draws on `canvas`. A GPU that sleeps, restarts or resets takes the canvas's context away:
   * from then on nothing of the canvas shows (the browser's lost-canvas image is opaque white,
   * which the page adds to the sky as white), and the first open's own ground does, until the
   * context is back and the renderer is built again on it, the particles going on from where they
   * are. */
  attach(canvas: HTMLCanvasElement) {
    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      canvas.hidden = true;
      this.lostFor = 0;
    });
    canvas.addEventListener("webglcontextrestored", () => {
      this.renderer = new Renderer(canvas);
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

  /** The window's size. */
  layout() {
    this.width = window.innerWidth;
    this.height = window.innerHeight;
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

  /** The person's name so far, or at the end anything: the word reshapes into it as they type;
   * nothing gives back the word it stands in for, and what they take back blows apart, its dust
   * there for the next letter. */
  typed(text: string) {
    const blank = this.started === null ? TITLE : endFor(this.name).word;
    const word = text.trim().normalize("NFC") || blank;
    if (word === this.wordText) return;
    const shrank =
      lettersOf(word).length < lettersOf(this.wordText).length && this.wordText !== blank;
    this.writeWord(word, shrank, 0, true);
  }

  /** The person said who they are (`name`), or didn't: what was asked goes back to dust, which
   * gathers into the line under the word (`cue`). Their name stays as they wrote it; with none, the
   * word goes back to dust too and gathers into "Matter" again. */
  named(name: string) {
    if (this.started !== null) return;
    this.started = now();
    this.name = name.trim().normalize("NFC");
    this.grains.loosen(this.grains.of(OWN_LINE), DUST);
    if (this.name && this.wordText === this.name) return;
    for (const owner of this.letterOwners) this.grains.loosen(this.grains.of(owner), DUST);
    this.letterOwners = [];
    this.wordText = "";
  }

  /** Where the pointer is; null once it has left. */
  pointAt(spot: Spot | null) {
    this.grains.pointer = spot ? { ...spot, reach: PUSH_REACH } : null;
  }

  /** Goes straight to the end: nothing still to come is written, and what is written now is what
   * the first card lands in. */
  skip() {
    this.started = Math.min(this.started ?? now(), now() - BEATS.next);
    this.wordBack = true;
    this.underBack = true;
    this.lettingGo = now();
  }

  /** The way on at the end: what the person wrote there settles back into the end's word. */
  letGo() {
    this.lettingGo = now();
    this.writeWord(endFor(this.name).word, false, 0);
  }

  /** The cards have come: the particles, thrown out by the landing of the one at `card`, lie
   * across the window, under it as anywhere. */
  toCards(card: DOMRect, look: { ink: Lin; glint: Lin; darkening: boolean }) {
    if (this.leavingTo) return;
    this.cards = true;
    this.cardInk = look;
    this.inkWas = { ...this.accent, darkening: false };
    this.inkSince = now();
    const grains = this.grains;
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
   * is as smooth at 60 frames a second as at 120: from the name on, every frame counts, the
   * cards' included. `everyFrame` false is the rule as it was, for comparing (`firstOpenTrial`). */
  waiting(everyFrame = true) {
    if (this.shown === null) return false;
    return this.started === null || (!everyFrame && (this.cards || this.elapsed() >= BEATS.next));
  }

  /** Writes `word` in the place of "Matter": each letter it shares with what is there keeps its
   * grains, what goes lets go of them, or is blown apart if `blown`, and what is new takes the
   * nearest loose ones, from `after` seconds on. */
  private writeWord(
    word: string,
    blown: boolean,
    after = 0,
    /** They are typing: it answers each key at once, rather than as it reads. */
    quick = false,
  ) {
    const box = this.boxes().word;
    const cx = this.width / 2;
    const cy = box ? box.top + box.height / 2 : this.height * 0.44;
    const room = this.width * 0.86;
    const full = box?.height ?? 96;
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
      { size: size * 0.085, light: 1, spare: DUST },
      (spot) => after + 0.4 * ((spot.x - left) / span) + this.random() * 0.2,
    );
  }

  /** Where the line under the word goes. */
  private lineY() {
    const box = this.boxes().line;
    return box ? box.top + box.height / 2 : this.height * 0.62;
  }

  /** The beats the particles act on, which `t`, seconds from the name, has reached: the dust
   * gathers into the word, if it went, then into the line under it, at once under a name. */
  private cue(t: number) {
    const end = endFor(this.name);
    if (!this.wordBack && t >= BEATS.word) {
      this.wordBack = true;
      if (this.wordText !== end.word) this.writeWord(end.word, false, 0);
    }
    if (!this.underBack && t >= (this.name ? BEATS.word : BEATS.under)) {
      this.underBack = true;
      this.writeLine(end.line, this.lineY(), 0);
    }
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

  /** For the frame harness: `at` seconds from the name, from wherever it has got to, and held. */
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

  /** Seconds since the person gave their name; before then, less than zero. */
  elapsed() {
    return this.started === null ? -1 : now() - this.started;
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

  /** Frames left of the canvas multiplying the sky, as it does under a light theme's card. */
  private darkeningLeft = DARKENING_FRAMES;

  /**
   * Once the shaders are ready, a step a frame: has the page multiply the sky by the blank canvas
   * for a few frames, which it otherwise first does on a light theme's card, and composite the
   * mark beside it (onboarding.css), so neither is first met while something moves. Answers what
   * the page shows while the canvas is blank, or null once the word may show. `trial` leaves it
   * out.
   */
  prepare(trial: { page: boolean }): { darkening: boolean } | null {
    if (this.lostFor !== null) {
      this.lostFor += 1;
      return { darkening: false };
    }
    const renderer = this.renderer;
    if (!renderer?.ready()) return { darkening: false };
    // back from a lost context, it shows again once its programs are ready to draw
    if (this.canvas) this.canvas.hidden = false;
    renderer.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio);
    if (trial.page && this.darkeningLeft > 0) {
      this.darkeningLeft -= 1;
      renderer.blank(true);
      return { darkening: true };
    }
    return null;
  }

  private drawFrame(): IntroFrame {
    const renderer = this.renderer;
    if (!renderer) return { dim: 0, darkening: false };
    renderer.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio);
    if (this.shown !== null) {
      const clock = now();
      this.shimmer += clamp(clock - this.shimmeredAt, 0, 0.1);
      this.shimmeredAt = clock;
      this.stepTo(clock);
    }
    if (this.cards) return this.drawCards(renderer);
    const { ink, glint } = this.accent;
    renderer.render({
      data: this.grains.fill(this.ahead),
      darkening: false,
      time: this.shimmer,
      ink,
      glint,
      inkWas: ink,
      glintWas: glint,
      wave: 1,
    });
    // the sky is dark while the name waits; a dark theme's lifts as the word gathers, and a light
    // theme's stays dark until the person goes on from the end
    return {
      dim: this.light
        ? DARK * (1 - this.letGoing())
        : DARK * (1 - easeInOutSine((this.elapsed() - BEATS.word) / LIFT)),
      darkening: false,
    };
  }

  /** How far the sky has come back since the person went on from the end (0–1). */
  private letGoing() {
    return this.lettingGo === null ? 0 : easeInOutSine((now() - this.lettingGo) / LIFT);
  }

  /** The cards' frame: the particles alone, on the sky as it is, through the same picture as the
   * end's, so nothing about them changes as the cards come. A light sky darkens under them, once
   * it has come back and what was added to its dark has faded. */
  private drawCards(renderer: Renderer): IntroFrame {
    const { ink, glint } = this.cardInk;
    const wave = clamp((now() - this.inkSince) / 1.1);
    const back = this.letGoing();
    const darkening = this.cardInk.darkening && back >= 1;
    const frame: GrainFrame = {
      data: this.grains.fill(this.ahead),
      darkening,
      time: this.shimmer,
      ink,
      glint,
      inkWas: this.inkWas.ink,
      glintWas: this.inkWas.glint,
      wave,
    };
    renderer.render(frame);
    return { dim: this.light ? DARK * (1 - back) : 0, darkening };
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
