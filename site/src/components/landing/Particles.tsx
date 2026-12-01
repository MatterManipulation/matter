import { type RefObject, useEffect, useMemo, useRef } from "react";
import { Grains, LOOSE } from "../../../../src/renderer/particles/grains.ts";
import { useStill } from "../../../../src/renderer/use-media.ts";
import type { ThemePalette } from "../../../../src/sdk/appearance.ts";
import { mix, seeded } from "../../../../src/ui/pixel-art.ts";
import { useChoice } from "../../lib/use-choice.ts";
import { type Field, glow, grainField, inksOf } from "./grain-field.ts";
import {
  BOUND,
  centreOf,
  HEIGHT,
  layoutAt,
  placeOf,
  QUARKS,
  rolesOf,
  smooth,
  sourceOf,
  WIDTH,
} from "./story.ts";

// What Matter is made of, in Matter's own particles (story.ts says where each grain belongs). The
// grains spring after the scroll as the app's do and lean from the pointer. Each beat lands once:
// the quarks gather as they're first seen, a gluon's grains leave one quark for the other with
// real momentum and flow a while, and as the last bond closes the grains fall into one shared
// orbit with a brief bloom. Then it rests. Under reduced motion each step is drawn still.

/** A quark's core and the light about it, in units. */
const CORE = 5.2;
const HALO = 24;
/** How the pointer moves the grains: a little aside, near it only, as a tip's dust. */
const POINTER = { reach: 44, push: 4200 };
/** Seconds a beat holds the eye: a gluon flowing once it has bound, matter forming and blooming. */
const BEAT = { bind: 3, form: 1.5, bloom: 1.1 } as const;
/** How hard a gluon's grains are thrown from their quark toward where they go, per px away. */
const THROW = 3.4;

function usePalette(palettes: Record<string, ThemePalette>, fallback: string) {
  const { theme } = useChoice({ built: false });
  return palettes[theme] ?? palettes[fallback];
}

/**
 * The drawing on `canvas`, at the story's `position()`: its grains are told each step where the
 * story puts them, so they follow the scroll with a spring's lag. `wakeOn` hands back what wakes
 * it, for the caller to call as the page moves.
 */
function useStory(
  canvas: RefObject<HTMLCanvasElement | null>,
  palette: ThemePalette | undefined,
  position: () => number,
  wakeOn: (wake: (seconds?: number) => void, target: HTMLCanvasElement) => () => void,
) {
  const still = useStill();
  const read = useRef(position);
  read.current = position;
  const listen = useRef(wakeOn);
  listen.current = wakeOn;
  const roles = useMemo(() => rolesOf(seeded(1873)), []);
  useEffect(() => {
    const target = canvas.current;
    if (!target || !palette) return;
    const width = () => target.clientWidth;
    const height = () => (target.clientWidth * HEIGHT) / WIDTH;
    const scale = () => width() / WIDTH;
    const grains = new Grains(roles.length, seeded(7), width(), height());
    const inks = inksOf(palette);
    const light = inks.light;
    const charges = [palette.red, palette.green, palette.blue];
    const halos = charges.map((color) => glow(color));
    const cores = charges.map((color) => glow(light ? color : mix(color, "#ffffff", 0.6)));
    const shock = light ? palette.accent : mix(palette.accent, "#ffffff", 0.6);
    roles.forEach((role, i) => {
      grains.owner[i] = role.kind === "dust" ? LOOSE : 0;
      grains.drift[i] = role.kind === "dust" ? 10 : 0.4;
      grains.size[i] = grains.sizeTo[i] =
        role.kind === "quark" ? 1.7 : role.kind === "gluon" ? 1.5 : 1;
      grains.light[i] = 0;
    });
    // each beat once: which gluons have bound, and when matter formed, until the reader scrolls
    // back before them
    const bound = [false, false, false];
    let formedAt: number | null = null;
    const drawn = new Uint8Array(roles.length);
    let field: Field | null = null;
    const place = (clock: number) => {
      const s = scale();
      const at = read.current();
      const layout = layoutAt(at);
      layout.gluons.forEach((shown, pair) => {
        if (shown >= 0.98 && !bound[pair]) {
          bound[pair] = true;
          if (!still) field?.wake(BEAT.bind);
        } else if (shown < 0.5) bound[pair] = false;
      });
      if (at >= BOUND && formedAt === null) {
        formedAt = clock;
        if (!still) field?.wake(BEAT.form + BEAT.bloom);
      } else if (at < BOUND - 0.4) formedAt = null;
      const formed = still
        ? at >= BOUND
          ? 1
          : 0
        : formedAt === null
          ? 0
          : smooth((clock - formedAt) / BEAT.form);
      roles.forEach((role, i) => {
        const spot = placeOf(role, at, clock, formed);
        grains.homeX[i] = spot.x * s;
        grains.homeY[i] = spot.y * s;
        grains.lightTo[i] = spot.light;
        if (role.kind !== "gluon") return;
        const shows = spot.light > 0 ? 1 : 0;
        // a grain joining its gluon is thrown from its quark toward where it goes
        if (shows && !drawn[i] && !still) {
          const [sx, sy] = sourceOf(role, at);
          grains.x[i] = sx * s;
          grains.y[i] = sy * s;
          grains.vx[i] = (spot.x - sx) * s * THROW;
          grains.vy[i] = (spot.y - sy) * s * THROW;
        }
        drawn[i] = shows;
      });
    };
    // the quarks' cores follow their orbiting grains, wherever the springs have them
    const centres = Array.from({ length: QUARKS }, () => ({ x: 0, y: 0, n: 0 }));
    const under = (context: CanvasRenderingContext2D) => {
      const s = scale();
      for (const centre of centres) centre.x = centre.y = centre.n = 0;
      roles.forEach((role, i) => {
        if (role.kind !== "quark" || role.shares) return;
        const centre = centres[role.quark] as { x: number; y: number; n: number };
        centre.x += grains.x[i] as number;
        centre.y += grains.y[i] as number;
        centre.n += 1;
      });
      // the cores show as their grains gather
      const shown = Math.min(1, (grains.light[0] as number) / 0.72);
      // as matter forms, a ring of light leaves the three once and the cores flare
      let flare = 0;
      if (formedAt !== null && !still) {
        const k = (grains.clock - formedAt - BEAT.form * 0.55) / BEAT.bloom;
        if (k > 0 && k < 1) {
          flare = (1 - k) ** 2;
          const [gx, gy] = centreOf(layoutAt(read.current()).quarks);
          const grow = smooth(k);
          const ring = (width: number, alpha: number) => {
            context.globalAlpha = alpha * (light ? 0.7 : 1) * (1 - k) ** 2.5;
            context.lineWidth = width * s;
            context.beginPath();
            context.ellipse(
              gx * s,
              gy * s,
              (30 + 16 * grow) * s,
              (26 + 13 * grow) * s,
              0,
              0,
              Math.PI * 2,
            );
            context.stroke();
          };
          context.strokeStyle = shock;
          // a soft band of light, wide and faint about a narrower one, kept inside the drawing
          ring(8, 0.09);
          ring(3.5, 0.16);
        }
      }
      centres.forEach((centre, q) => {
        if (!centre.n) return;
        const x = centre.x / centre.n;
        const y = centre.y / centre.n;
        const halo = HALO * s * (1 + 0.4 * flare);
        context.globalAlpha = Math.min(1, shown * (light ? 0.32 : 0.5) * (1 + flare));
        context.drawImage(halos[q] as HTMLCanvasElement, x - halo, y - halo, halo * 2, halo * 2);
        const core = CORE * s * (1 + 0.6 * flare);
        context.globalAlpha = shown;
        context.drawImage(cores[q] as HTMLCanvasElement, x - core, y - core, core * 2, core * 2);
      });
      context.globalAlpha = 1;
    };
    // on a light theme Matter's ink is dark, so a quark's grains take its own colour, or the three
    // would read as one blue
    const tints = light ? charges.map((color) => glow(color, 32)) : null;
    const spriteOf = tints
      ? (i: number) => {
          const role = roles[i];
          return role?.kind === "quark" ? tints[role.quark] : undefined;
        }
      : undefined;
    field = grainField(target, grains, {
      inks,
      width,
      height,
      still,
      before: place,
      under,
      spriteOf,
    });
    if (!field) return;
    const awake = field;
    const pointer = (event: PointerEvent) => {
      const box = target.getBoundingClientRect();
      const x = event.clientX - box.left;
      const y = event.clientY - box.top;
      const near =
        x > -POINTER.reach &&
        y > -POINTER.reach &&
        x < box.width + POINTER.reach &&
        y < box.height + POINTER.reach;
      const was = grains.pointer;
      grains.pointer = near ? { x, y, ...POINTER } : null;
      // and once it leaves, so what it pushed aside goes back
      if (near || was) awake.wake();
    };
    if (!still) window.addEventListener("pointermove", pointer, { passive: true });
    const unlisten = listen.current(awake.wake, target);
    return () => {
      awake.stop();
      unlisten();
      window.removeEventListener("pointermove", pointer);
    };
  }, [canvas, palette, still, roles]);
}

/** Seconds a narrow screen's drawing takes to play its beat once it is in sight. */
const PLAYS = 1.4;

/** Wakes a drawing each time it reaches the reader, a little above the screen's middle, saying
 * when it first did (`seen`), so it plays its beat there. */
function onSight(wake: (seconds?: number) => void, target: HTMLCanvasElement, seen: () => void) {
  const sight = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      seen();
      wake(PLAYS + 2);
    },
    // as it reaches a band a little above the screen's middle, where the reader is, rather than as
    // it first shows below the beat before; thinner than any drawing, so every one reaches it
    { rootMargin: "-35% 0px -55% 0px" },
  );
  sight.observe(target);
  const resized = () => wake();
  window.addEventListener("resize", resized);
  return () => {
    sight.disconnect();
    window.removeEventListener("resize", resized);
  };
}

/** One step of the story, where a narrow screen shows each beside its words. */
export function Particles({
  step,
  palettes,
  fallback,
  label,
}: {
  step: number;
  palettes: Record<string, ThemePalette>;
  fallback: string;
  label: string;
}) {
  const art = useRef<HTMLCanvasElement>(null);
  const palette = usePalette(palettes, fallback);
  const still = useStill();
  // it plays the beat that leads to its step once it is in sight: from the step before, to its own
  const seenAt = useRef<number | null>(null);
  const position = () => {
    if (still || step === 0) return step;
    const at = seenAt.current;
    return at === null ? step - 1 : step - 1 + smooth((performance.now() / 1000 - at) / PLAYS);
  };
  useStory(art, palette, position, (wake, target) =>
    onSight(wake, target, () => {
      seenAt.current ??= performance.now() / 1000;
    }),
  );
  return <canvas ref={art} className="particles" role="img" aria-label={label} />;
}

/** How far through the beats (`[data-beat]` in the same `.story`) the middle of the screen is:
 * 0 at the first's middle, 1 at the second's, and so on. Each picture holds while its beat is
 * read, and the quarks move between. */
function storyPosition(beats: readonly HTMLElement[]): number {
  const middle = window.innerHeight / 2;
  const centres = beats.map((beat) => {
    const box = beat.getBoundingClientRect();
    return box.top + box.height / 2;
  });
  for (let index = 0; index < centres.length - 1; index += 1) {
    const here = centres[index] as number;
    const next = centres[index + 1] as number;
    if (middle < next) {
      const way = Math.max(0, (middle - here) / (next - here));
      return index + Math.min(1, Math.max(0, (way - 0.22) / 0.56));
    }
  }
  return centres.length - 1;
}

/** The story's drawing beside its beats, held in place on a wide screen: it follows the beats as
 * the page scrolls, and moves only while something moves it. */
export function StoryParticles({
  palettes,
  fallback,
}: {
  palettes: Record<string, ThemePalette>;
  fallback: string;
}) {
  const art = useRef<HTMLCanvasElement>(null);
  const palette = usePalette(palettes, fallback);
  const still = useStill();
  const beats = useRef<HTMLElement[]>([]);
  const position = () => {
    const at = storyPosition(beats.current);
    return still ? Math.round(at) : at;
  };
  useStory(art, palette, position, (wake, target) => {
    beats.current = [
      ...(target.closest(".story")?.querySelectorAll<HTMLElement>("[data-beat]") ?? []),
    ];
    let last = Number.NaN;
    const moved = () => {
      const box = target.getBoundingClientRect();
      if (box.bottom < 0 || box.top > window.innerHeight) return;
      const now = position();
      // a still drawing is drawn again only when its step changes
      if (still && now === last) return;
      last = now;
      wake();
    };
    // a new size or pixel ratio is drawn again whatever the step
    const resized = () => wake();
    moved();
    window.addEventListener("scroll", moved, { passive: true });
    window.addEventListener("resize", resized);
    return () => {
      window.removeEventListener("scroll", moved);
      window.removeEventListener("resize", resized);
    };
  });
  return <canvas ref={art} className="particles" />;
}
