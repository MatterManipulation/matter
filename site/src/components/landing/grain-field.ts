import { paintSprites } from "../../../../src/renderer/mark-painter.ts";
import { type StreamInks, streamInks } from "../../../../src/renderer/nucleus-streams.ts";
import { GRAIN_STEP, type Grains } from "../../../../src/renderer/particles/grains.ts";
import { type ThemePalette, themeVariables } from "../../../../src/sdk/appearance.ts";
import { rgb } from "../../../../src/ui/pixel-art.ts";

// The landing's particles move as Matter's own do (src/renderer/particles): the same grains, the
// same springs, the same soft dots. A field runs only while something moves it, the page or the
// pointer, and a little after, so its grains settle and the page is still at rest.

/** How the pointer moves the grains: a little aside, near it only, as a tip's dust. */
const POINTER = { reach: 44, push: 4200 };
/** Seconds a field keeps moving after the last thing that moved it: long enough for a grain to
 * spring home and settle. */
const SETTLES = 1.8;

/** The inks Matter's mark draws with in `palette`, as Matter's window computes them. */
export function inksOf(palette: ThemePalette): StreamInks {
  const variables = themeVariables(palette);
  return streamInks(palette, {
    warn: variables["--matter-warn"] ?? palette.yellow,
    danger: variables["--matter-danger"] ?? palette.red,
  });
}

/** A soft dot in `color`, as Matter's sprites are drawn, for what isn't a grain: a quark's light. */
export function glow(color: string, size = 64): HTMLCanvasElement {
  const sprite = document.createElement("canvas");
  sprite.width = sprite.height = size;
  const context = sprite.getContext("2d");
  if (!context) return sprite;
  const half = size / 2;
  const [r, g, b] = rgb(color);
  const light = context.createRadialGradient(half, half, 0, half, half, half);
  light.addColorStop(0, `rgba(${r},${g},${b},1)`);
  light.addColorStop(0.16, `rgba(${r},${g},${b},0.95)`);
  light.addColorStop(0.4, `rgba(${r},${g},${b},0.28)`);
  light.addColorStop(1, `rgba(${r},${g},${b},0)`);
  context.fillStyle = light;
  context.fillRect(0, 0, size, size);
  return sprite;
}

export interface Field {
  /** Moves the field on for `seconds`, or long enough to settle: something has moved it. */
  wake(seconds?: number): void;
  stop(): void;
}

/**
 * Draws `grains` on `canvas` (`width` × `height` CSS px) while woken: each frame `before` sets where
 * they belong, the grains step at Matter's fixed rate, and `under` draws beneath them.
 * `still` draws once where they belong and never moves.
 */
export function grainField(
  canvas: HTMLCanvasElement,
  grains: Grains,
  options: {
    inks: StreamInks;
    width: () => number;
    height: () => number;
    still: boolean;
    before?: (clock: number) => void;
    under?: (context: CanvasRenderingContext2D) => void;
    /** The dot a grain is drawn with, where it isn't Matter's own. */
    spriteOf?: (grain: number) => HTMLCanvasElement | undefined;
  },
): Field | null {
  const context = canvas.getContext("2d");
  const sprites = paintSprites(options.inks);
  const sprite = sprites?.accent[3];
  if (!context || !sprite) return null;
  // as the mark draws them (mark-painter.ts): multiply, as a tip uses, costs a frame on a GPU-less
  // machine every time the story moves
  const blend = options.inks.light ? "source-over" : "lighter";

  const paint = () => {
    const ratio = window.devicePixelRatio || 1;
    const width = options.width();
    const height = options.height();
    const pixels = [Math.round(width * ratio), Math.round(height * ratio)] as const;
    if (canvas.width !== pixels[0] || canvas.height !== pixels[1]) {
      canvas.width = pixels[0];
      canvas.height = pixels[1];
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.globalCompositeOperation = blend;
    options.under?.(context);
    for (let i = 0; i < grains.count; i++) {
      const light = grains.light[i] as number;
      if (light < 0.01) continue;
      const r = (grains.size[i] as number) * 1.8;
      context.globalAlpha = Math.min(1, light);
      context.drawImage(
        options.spriteOf?.(i) ?? sprite,
        (grains.x[i] as number) - r,
        (grains.y[i] as number) - r,
        r * 2,
        r * 2,
      );
    }
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
  };

  if (options.still) {
    // where everything belongs, as bright as it is to be there, held
    const hold = () => {
      options.before?.(0);
      for (let i = 0; i < grains.count; i++) {
        grains.x[i] = grains.homeX[i] as number;
        grains.y[i] = grains.homeY[i] as number;
        grains.light[i] = grains.lightTo[i] as number;
        grains.size[i] = grains.sizeTo[i] as number;
      }
      paint();
    };
    hold();
    let stopped = false;
    return {
      wake: () => {
        if (!stopped) hold();
      },
      stop() {
        stopped = true;
      },
    };
  }

  /** Whether the canvas shows: in the viewport, and laid out at all. */
  const inSight = () => {
    const box = canvas.getBoundingClientRect();
    return box.width > 0 && box.bottom > 0 && box.top < window.innerHeight;
  };

  let frame = 0;
  let last = 0;
  let awakeUntil = 0;
  let owed = 0;
  const tick = (ms: number) => {
    const clock = ms / 1000;
    // a frame long after the one before (a hidden tab) moves on by one step, never a burst
    owed = Math.min(owed + (last ? clock - last : GRAIN_STEP), 0.1);
    last = clock;
    while (owed >= GRAIN_STEP) {
      options.before?.(grains.clock);
      grains.step();
      owed -= GRAIN_STEP;
    }
    paint();
    // it moves only while it shows: what wakes it off screen waits until it is back
    if (clock < awakeUntil && inSight()) frame = requestAnimationFrame(tick);
    else {
      frame = 0;
      last = 0;
    }
  };
  let stopped = false;
  return {
    wake(seconds = SETTLES) {
      if (stopped || !inSight()) return;
      awakeUntil = Math.max(awakeUntil, performance.now() / 1000 + seconds);
      frame ||= requestAnimationFrame(tick);
    },
    stop() {
      stopped = true;
      cancelAnimationFrame(frame);
      frame = 0;
    },
  };
}

/** Has `grains` lean from the pointer near `canvas`, until the function it returns is called. */
export function leanFromPointer(canvas: HTMLCanvasElement, grains: Grains, field: Field) {
  const pointer = (event: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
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
    if (near || was) field.wake();
  };
  window.addEventListener("pointermove", pointer, { passive: true });
  return () => window.removeEventListener("pointermove", pointer);
}
