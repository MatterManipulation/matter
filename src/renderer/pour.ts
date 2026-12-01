import { pixelArt } from "@matter/ui";
import type { WindowRect } from "../sdk/windows.ts";

/** How matter pours from the galaxy into a window an agent opens: motes leave
 * over `stagger` seconds, each flies for `flight`, fast at first so it is
 * seen leaving on the first frame, then lingers where it landed for
 * `linger`, fading, so together they trace the window. */
const POUR = { motes: 360, stagger: 0.25, flight: 0.55, linger: 0.5 } as const;
/** How long a whole pour lasts, in seconds. */
export const POUR_SECONDS = POUR.stagger + POUR.flight + POUR.linger;
/** When the last mote lands, in seconds into the pour. */
const LANDED = POUR.stagger + POUR.flight;

/** The window taking shape as the pour lands in it, on the pour's clock:
 * faint while the motes fly, whole as the last one lands. Its web pages wait
 * it out (`page-placement.ts`). */
export const WINDOW_ARRIVAL: {
  keyframes: { opacity: number; offset?: number }[];
  ms: number;
  id: string;
} = {
  keyframes: [{ opacity: 0 }, { opacity: 0.25, offset: POUR.flight / LANDED }, { opacity: 1 }],
  ms: LANDED * 1000,
  id: "matter-window-arrival",
};

/** Every window still taking shape, whole at once: what a capture takes is
 * the window as it stays. */
export function arriveNow() {
  for (const motion of document.getAnimations?.() ?? [])
    if (motion.id === WINDOW_ARRIVAL.id) motion.finish();
}
/** Where a window's title line is, below its top edge, in CSS px. */
const TITLE_LINE = 40;

interface Point {
  x: number;
  y: number;
}

/** One mote: where it starts, the point its curve bends toward, where it
 * lands, when it leaves and how big it is (CSS px). */
export interface Mote {
  from: Point;
  bend: Point;
  to: Point;
  delay: number;
  size: number;
}

/** The motes of one pour from `from` into `rect`: most land on its edge, the
 * rest on its title line. */
export function motesFor(rect: WindowRect, from: Point, seed: number): Mote[] {
  const random = pixelArt.seeded(seed);
  const around = 2 * (rect.width + rect.height);
  const onEdge = (along: number): Point => {
    const d = along * around;
    if (d < rect.width) return { x: rect.x + d, y: rect.y };
    if (d < rect.width + rect.height) return { x: rect.x + rect.width, y: rect.y + d - rect.width };
    if (d < 2 * rect.width + rect.height)
      return { x: rect.x + rect.width - (d - rect.width - rect.height), y: rect.y + rect.height };
    return { x: rect.x, y: rect.y + rect.height - (d - 2 * rect.width - rect.height) };
  };
  return Array.from({ length: POUR.motes }, () => {
    const to =
      random() < 0.8
        ? onEdge(random())
        : { x: rect.x + random() * rect.width, y: rect.y + Math.min(TITLE_LINE, rect.height) };
    return {
      from,
      bend: {
        x: from.x + (to.x - from.x) * 0.35 + (random() - 0.5) * 260,
        y: from.y + (to.y - from.y) * 0.2 + random() * 80,
      },
      to,
      delay: random() * POUR.stagger,
      size: 1.6 + random() * 2.4,
    };
  });
}

/** The motes of a window an agent closes going home, from where it was into the galaxy at `to`:
 * from its edge and its title line, as they came. */
export function motesHome(rect: WindowRect, to: Point, seed: number): Mote[] {
  return motesFor(rect, to, seed).map((mote) => ({
    from: mote.to,
    bend: {
      x: mote.to.x + (to.x - mote.to.x) * 0.65 + (mote.bend.x - mote.from.x) * 0.4,
      y: mote.to.y + (to.y - mote.to.y) * 0.8 + (mote.bend.y - mote.from.y) * 0.4,
    },
    to,
    delay: mote.delay,
    size: mote.size,
  }));
}

/** How far a mote leans from the pointer, and how much at most. */
const LEAN = { reach: 64, most: 14 };

/** Where a mote at `at` shows with the pointer at `pointer`: pushed a little aside, more the
 * nearer it is. */
export function leaning(at: Point, pointer: Point | null): Point {
  if (!pointer) return at;
  const dx = at.x - pointer.x;
  const dy = at.y - pointer.y;
  const d = Math.hypot(dx, dy);
  if (d >= LEAN.reach || d === 0) return at;
  const k = ((1 - d / LEAN.reach) ** 2 * LEAN.most) / d;
  return { x: at.x + dx * k, y: at.y + dy * k };
}

const ease = (k: number) => 1 - (1 - k) ** 3;

/** Where a mote is `age` seconds into its pour, and how much of it shows;
 * null before it leaves and after it has faded. */
export function moteAt(mote: Mote, age: number): (Point & { alpha: number; size: number }) | null {
  const flown = (age - mote.delay) / POUR.flight;
  if (flown <= 0) return null;
  if (flown < 1) {
    const k = ease(flown);
    const { from, bend, to } = mote;
    return {
      x: (1 - k) ** 2 * from.x + 2 * (1 - k) * k * bend.x + k * k * to.x,
      y: (1 - k) ** 2 * from.y + 2 * (1 - k) * k * bend.y + k * k * to.y,
      alpha: 0.9,
      size: mote.size,
    };
  }
  const resting = (age - mote.delay - POUR.flight) / POUR.linger;
  if (resting >= 1) return null;
  return { ...mote.to, alpha: 0.9 * (1 - resting), size: mote.size * 0.7 };
}
