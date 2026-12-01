/** A point on the screen, CSS px. */
export interface Spot {
  x: number;
  y: number;
}

/** What the renderer gets for each grain: x, y (CSS px), size (CSS px), how bright, a phase and how
 * near it is (which sets how soon it flies past as the view moves in). */
export const GRAIN_FLOATS = 6;

/** The simulation's fixed step: the same whatever the display's rate, so a moment plays the same
 * however it is reached. */
export const GRAIN_STEP = 1 / 120;

/** Who a grain answers to: nobody (it drifts), or a shape it has been given. */
export const LOOSE = -1;

/** How fast a grain gets anywhere: its pull grows with the distance up to this many px, and is
 * steady beyond, so a far grain cruises and a near one springs into place. */
const REACH = 170;
/** How far a grain strays from where it belongs: enough to see a word is alive, not to blur it; a
 * loose one further. */
const WORD_DRIFT = 1.1;
const LOOSE_DRIFT = 22;
/** How far the pointer pushes a shaped grain, unless told otherwise, and how hard. */
export const PUSH_REACH = 96;
const PUSH = 15000;
/** How far off a loose grain notices the pointer, and how hard it comes. */
const CURIOUS_RADIUS = 340;
const CURIOUS = 1500;

/**
 * Matter's particles: one fixed set, for every word the first open shows. Each is simple: a spring
 * toward where it belongs, a little damping and a curl on its way there, and the pointer's push.
 * Everything playful follows from that: words gather, reshape into each other, wobble when touched
 * and blow apart, and a loose grain drifts until a word needs it.
 */
export class Grains {
  readonly count: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  /** Where it belongs now, how large and bright it is to be there, and how hard it goes. */
  readonly homeX: Float32Array;
  readonly homeY: Float32Array;
  readonly size: Float32Array;
  readonly sizeTo: Float32Array;
  readonly light: Float32Array;
  readonly lightTo: Float32Array;
  readonly stiff: Float32Array;
  /** How far it strays from where it belongs, for nothing here is ever quite still, and is told to. */
  readonly drift: Float32Array;
  readonly nextDrift: Float32Array;
  /** What it is told to do next, in `wait` seconds, each grain from its own moment. */
  readonly nextX: Float32Array;
  readonly nextY: Float32Array;
  readonly nextSize: Float32Array;
  readonly nextLight: Float32Array;
  readonly wait: Float32Array;
  readonly phase: Float32Array;
  readonly near: Float32Array;
  /** The shape it answers to, or LOOSE. */
  readonly owner: Int32Array;
  /** The one held still, the one the view moves in on. */
  pinned = -1;
  clock = 0;
  /** The pointer, how far it pushes what it meets, and how hard (the first open's push unless
   * told). */
  pointer: (Spot & { reach: number; push?: number }) | null = null;
  /** What the GPU gets, written by `fill`. */
  readonly data: Float32Array;

  constructor(count: number, random: () => number, width: number, height: number) {
    this.count = count;
    const floats = () => new Float32Array(count);
    this.x = floats();
    this.y = floats();
    this.vx = floats();
    this.vy = floats();
    this.homeX = floats();
    this.homeY = floats();
    this.size = floats();
    this.sizeTo = floats();
    this.light = floats();
    this.lightTo = floats();
    this.stiff = floats();
    this.drift = floats();
    this.nextDrift = floats();
    this.nextX = floats();
    this.nextY = floats();
    this.nextSize = floats();
    this.nextLight = floats();
    this.wait = floats();
    this.phase = floats();
    this.near = floats();
    this.owner = new Int32Array(count).fill(LOOSE);
    this.data = new Float32Array(count * GRAIN_FLOATS);
    for (let i = 0; i < count; i++) {
      this.x[i] = this.homeX[i] = this.nextX[i] = random() * width;
      this.y[i] = this.homeY[i] = this.nextY[i] = random() * height;
      this.size[i] = this.sizeTo[i] = this.nextSize[i] = 2;
      this.drift[i] = this.nextDrift[i] = LOOSE_DRIFT;
      this.stiff[i] = 26 + random() * 30;
      this.phase[i] = random() * 1000;
      this.near[i] = random();
      this.wait[i] = -1;
    }
  }

  /** The grains of a shape, or the loose ones. */
  of(owner: number): number[] {
    const grains: number[] = [];
    for (let i = 0; i < this.count; i++) if (this.owner[i] === owner) grains.push(i);
    return grains;
  }

  /** Lets go of `grains`: they drift apart from where they are, so no word's shape is left behind,
   * as dim as `light` says. */
  loosen(grains: readonly number[], light: number, size = 2) {
    for (const i of grains) {
      this.owner[i] = LOOSE;
      const phase = this.phase[i] as number;
      const a = phase * 4.3;
      const away = 24 + 90 * ((phase * 1.9) % 1);
      this.tell(
        i,
        (this.x[i] as number) + Math.cos(a) * away,
        (this.y[i] as number) + Math.sin(a) * away,
        size,
        light,
        ((phase * 2.3) % 1) * 0.15,
      );
    }
  }

  /** Blows `grains` apart from where they are: they go loose, flung out at around `speed` px/s. */
  burst(grains: readonly number[], speed: number, light: number) {
    for (const i of grains) {
      const a = (this.phase[i] as number) * 7.3;
      const v = speed * (0.35 + 0.65 * (((this.phase[i] as number) * 3.1) % 1));
      this.vx[i] = (this.vx[i] as number) + Math.cos(a) * v;
      this.vy[i] = (this.vy[i] as number) + Math.sin(a) * v;
    }
    this.loosen(grains, light);
  }

  /**
   * Gives `owner` the shape `spots`: its own grains first, keeping their order across the screen so
   * each goes to somewhere near; the nearest loose ones if it needs more; what it doesn't need goes
   * loose. Each moves after `delay(spot)` seconds.
   */
  shape(
    owner: number,
    spots: readonly Spot[],
    look: { size: number; light: number; spare?: number; drift?: number },
    delay: (spot: Spot) => number,
  ) {
    const mine = this.of(owner);
    // the loose ones are looked for only if it needs them: a word's kept letters don't
    const spare = spots.length > mine.length ? this.of(LOOSE).filter((i) => i !== this.pinned) : [];
    const wanted = Math.min(spots.length, mine.length + spare.length);
    // A shape with more spots than grains shows them thinner, evenly.
    const chosen = wanted === spots.length ? [...spots] : evenly([...spots].sort(byX), wanted);
    chosen.sort(byX);
    const byPlace = (a: number, b: number) => (this.x[a] as number) - (this.x[b] as number);
    let grains = mine;
    if (mine.length < wanted) {
      // the nearest of the loose ones come
      let cx = 0;
      let cy = 0;
      for (const spot of chosen) {
        cx += spot.x / wanted;
        cy += spot.y / wanted;
      }
      // far from the shape's middle, and which grain, in one number: this runs for every letter
      const keys = new Float64Array(spare.length);
      spare.forEach((i, k) => {
        const dx = (this.x[i] as number) - cx;
        const dy = (this.y[i] as number) - cy;
        keys[k] = Math.floor(Math.min(dx * dx + dy * dy, 1e8)) * 16384 + i;
      });
      keys.sort();
      const nearest: number[] = [];
      for (let k = 0; k < wanted - mine.length; k++) nearest.push((keys[k] as number) % 16384);
      grains = [...mine, ...nearest];
    } else if (mine.length > wanted) {
      mine.sort(byPlace);
      const kept = new Set(evenly(mine, wanted));
      this.loosen(
        mine.filter((i) => !kept.has(i)),
        look.spare ?? 0.14,
      );
      grains = [...kept];
    }
    grains.sort(byPlace);
    for (let k = 0; k < wanted; k++) {
      const i = grains[k] as number;
      const spot = chosen[k] as Spot;
      this.owner[i] = owner;
      this.tell(i, spot.x, spot.y, look.size, look.light, delay(spot), look.drift ?? WORD_DRIFT);
    }
  }

  /** A blow at `spot`: everything within `radius` px is thrown outward, hardest at the middle. */
  ripple(spot: Spot, radius: number, speed: number) {
    for (let i = 0; i < this.count; i++) {
      if (i === this.pinned) continue;
      const dx = (this.x[i] as number) - spot.x;
      const dy = (this.y[i] as number) - spot.y;
      const r = Math.hypot(dx, dy) || 1;
      if (r > radius) continue;
      const k = 1 - r / radius;
      const v = (speed * k * k) / r;
      this.vx[i] = (this.vx[i] as number) + dx * v;
      this.vy[i] = (this.vy[i] as number) + dy * v;
    }
  }

  /** Tells a grain where to go, after `wait` seconds. */
  tell(
    i: number,
    x: number,
    y: number,
    size: number,
    light: number,
    wait: number,
    drift = LOOSE_DRIFT,
  ) {
    this.nextDrift[i] = drift;
    this.nextX[i] = x;
    this.nextY[i] = y;
    this.nextSize[i] = size;
    this.nextLight[i] = light;
    this.wait[i] = wait;
  }

  /** Moves everything on one step. */
  step() {
    const dt = GRAIN_STEP;
    this.clock += dt;
    const { pointer, pinned } = this;
    for (let i = 0; i < this.count; i++) {
      let wait = this.wait[i] as number;
      if (wait >= 0) {
        wait -= dt;
        this.wait[i] = wait;
        if (wait < 0) {
          this.homeX[i] = this.nextX[i] as number;
          this.homeY[i] = this.nextY[i] as number;
          this.sizeTo[i] = this.nextSize[i] as number;
          this.lightTo[i] = this.nextLight[i] as number;
          this.drift[i] = this.nextDrift[i] as number;
        }
      }
      let light = this.light[i] as number;
      const lightTo = this.lightTo[i] as number;
      let size = this.size[i] as number;
      const sizeTo = this.sizeTo[i] as number;
      if (light !== lightTo) {
        light += (lightTo - light) * Math.min(1, dt * 3.2);
        if (Math.abs(lightTo - light) < 0.002) light = lightTo;
        this.light[i] = light;
      }
      if (size !== sizeTo) {
        size += (sizeTo - size) * Math.min(1, dt * 5);
        if (Math.abs(sizeTo - size) < 0.01) size = sizeTo;
        this.size[i] = size;
      }
      if (light === 0 && lightTo === 0) continue;
      if (i === pinned) continue;
      const x = this.x[i] as number;
      const y = this.y[i] as number;
      let vx = this.vx[i] as number;
      let vy = this.vy[i] as number;
      const shaped = (this.owner[i] as number) !== LOOSE;
      const phase = this.phase[i] as number;
      let ax: number;
      let ay: number;
      // nothing is ever quite still: each wanders about where it belongs, in its own slow time
      const stray = this.drift[i] as number;
      const homeX =
        (this.homeX[i] as number) +
        Math.sin(this.clock * (0.23 + ((phase * 0.37) % 0.3)) + phase) * stray;
      const homeY =
        (this.homeY[i] as number) +
        Math.cos(this.clock * (0.19 + ((phase * 0.53) % 0.3)) + phase * 1.3) * stray;
      if (shaped) {
        const dx = homeX - x;
        const dy = homeY - y;
        const d = Math.hypot(dx, dy);
        const stiff = this.stiff[i] as number;
        const pull = stiff / (1 + d / REACH);
        const damp = 2 * 0.72 * Math.sqrt(stiff);
        ax = dx * pull - vx * damp;
        ay = dy * pull - vy * damp;
        // far from home it curls in, rather than coming straight
        if (d > 24) {
          const swirl = (Math.min(1, (d - 24) / 220) * 700 * (0.4 + ((phase * 3.7) % 1))) / d;
          ax -= dy * swirl;
          ay += dx * swirl;
        }
      } else {
        // a loose grain goes there in no hurry
        ax = (homeX - x) * 0.9 - vx * 1.1;
        ay = (homeY - y) * 0.9 - vy * 1.1;
      }
      if (pointer) {
        const px = x - pointer.x;
        const py = y - pointer.y;
        const r = Math.hypot(px, py) || 1;
        if (shaped) {
          if (r < pointer.reach) {
            const k = 1 - r / pointer.reach;
            const push = ((pointer.push ?? PUSH) * k * k) / r;
            ax += px * push;
            ay += py * push;
          }
        } else if (r < CURIOUS_RADIUS && (phase * 0.91) % 1 < 0.2) {
          // a few of the loose ones follow it, circling a little, like something curious
          const pull = ((1 - r / CURIOUS_RADIUS) * CURIOUS) / r;
          ax += -px * pull - py * pull * 0.35;
          ay += -py * pull + px * pull * 0.35;
        }
      }
      vx += ax * dt;
      vy += ay * dt;
      this.vx[i] = vx;
      this.vy[i] = vy;
      this.x[i] = x + vx * dt;
      this.y[i] = y + vy * dt;
    }
  }

  /** Writes what the GPU gets, each grain carried on `ahead` seconds past its last step, so what
   * shows moves evenly whatever the display's rate. */
  fill(ahead = 0): Float32Array {
    const d = this.data;
    for (let i = 0; i < this.count; i++) {
      const o = i * GRAIN_FLOATS;
      d[o] = (this.x[i] as number) + (this.vx[i] as number) * ahead;
      d[o + 1] = (this.y[i] as number) + (this.vy[i] as number) * ahead;
      d[o + 2] = this.size[i] as number;
      d[o + 3] = this.light[i] as number;
      d[o + 4] = this.phase[i] as number;
      d[o + 5] = this.near[i] as number;
    }
    return d;
  }

  /** The grain nearest `spot` that shows, and how far off it is. */
  nearest(spot: Spot, owners?: readonly number[]): { index: number; distance: number } | null {
    let index = -1;
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.count; i++) {
      if ((this.light[i] as number) < 0.3) continue;
      if (owners && !owners.includes(this.owner[i] as number)) continue;
      const dx = (this.x[i] as number) - spot.x;
      const dy = (this.y[i] as number) - spot.y;
      const d = dx * dx + dy * dy;
      if (d < best) {
        best = d;
        index = i;
      }
    }
    return index < 0 ? null : { index, distance: Math.sqrt(best) };
  }
}

const byX = (a: Spot, b: Spot) => a.x - b.x;

/** `count` of `items`, spread evenly across them. */
export function evenly<T>(items: readonly T[], count: number): T[] {
  if (count <= 0) return [];
  const taken: T[] = [];
  const step = items.length / count;
  for (let k = 0; k < count; k++) {
    const item = items[Math.floor(k * step)];
    if (item !== undefined) taken.push(item);
  }
  return taken;
}

/**
 * How the letters of `from` map to those of `to` as someone types: what both start with stays, what
 * both end with stays, and the middle changes. Each entry of the result is the index in `from` of
 * the letter that becomes that letter of `to`, or -1 for a new one.
 */
export function keptLetters(from: readonly string[], to: readonly string[]): number[] {
  let head = 0;
  while (head < from.length && head < to.length && from[head] === to[head]) head++;
  let tail = 0;
  while (
    tail < from.length - head &&
    tail < to.length - head &&
    from[from.length - 1 - tail] === to[to.length - 1 - tail]
  )
    tail++;
  return to.map((_, i) =>
    i < head ? i : i >= to.length - tail ? from.length - (to.length - i) : -1,
  );
}
