import { useEffect, useRef } from "react";
import { Grains, type Spot } from "../../../../src/renderer/particles/grains.ts";
import { useStill } from "../../../../src/renderer/use-media.ts";
import type { ThemePalette } from "../../../../src/sdk/appearance.ts";
import { seeded } from "../../../../src/ui/pixel-art.ts";
import { useChoice } from "../../lib/use-choice.ts";
import { grainField, inksOf } from "./grain-field.ts";
import { smooth } from "./story.ts";

// Matter's name on the landing has crisp words. Faint dust from the galaxy
// settles about them and leans from the pointer; reduced motion leaves the words alone.

/** The dust leaves the galaxy over this many seconds, the nearest first: a thin stream. */
const STAGGER = 0.9;
/** Once it has arrived it takes one slow breath, brighter and larger and back, so the eye finds it
 * once: when it peaks and ends, seconds from the start, and how much brighter and larger it gets. */
const BREATH = { peak: 1.9, ends: 4.4, light: 1.8, size: 0.5 } as const;
/** How much dust lies about a line: one grain for so many px of its width, within bounds; the
 * name has more than the line under it. */
const DUST = { per: [5, 11] as const, least: 18, most: 110 };
/** How the pointer moves it: a little aside, near it only. */
const POINTER = { reach: 44, push: 4200 };

/** Where dust lies about a line `width` wide whose middle is `middle`, set at `size` px: loosely
 * around it, on an ellipse pushed out a little, so the words stay clear (as a tip's). */
function dustAbout(
  middle: Spot,
  width: number,
  size: number,
  per: number,
  random: () => number,
): Spot[] {
  const count = Math.round(Math.min(DUST.most, Math.max(DUST.least, width / per)));
  const half = { x: width / 2 + size * 0.5, y: size * 0.75 };
  return Array.from({ length: count }, () => {
    const angle = random() * Math.PI * 2;
    const out = 1 + random() ** 2 * 0.7;
    return {
      x: middle.x + Math.cos(angle) * half.x * out,
      y: middle.y + Math.sin(angle) * half.y * out,
    };
  });
}

/** The dust about the hero's name and line (`.hero-title`, `.hero-line` in the same `.hero`). */
export function HeroDust({
  palettes,
  fallback,
}: {
  palettes: Record<string, ThemePalette>;
  fallback: string;
}) {
  const art = useRef<HTMLCanvasElement>(null);
  const { theme } = useChoice({ built: false });
  const palette = palettes[theme] ?? palettes[fallback];
  const still = useStill();
  useEffect(() => {
    const target = art.current;
    const hero = target?.closest(".hero");
    if (!target || !hero || !palette || still) return;
    const lines = [...hero.querySelectorAll<HTMLElement>(".hero-title, .hero-line")];
    /** Where the dust belongs, about each line as it is set now, in the canvas's px. */
    const spots = () => {
      const random = seeded(29);
      const box = target.getBoundingClientRect();
      return lines.flatMap((line, index) => {
        const range = document.createRange();
        range.selectNodeContents(line);
        const words = range.getBoundingClientRect();
        const size = Number.parseFloat(getComputedStyle(line).fontSize);
        const middle = {
          x: words.left + words.width / 2 - box.left,
          y: words.top + words.height / 2 - box.top,
        };
        return dustAbout(
          middle,
          words.width,
          size,
          index === 0 ? DUST.per[0] : DUST.per[1],
          random,
        );
      });
    };
    let homes = spots();
    const random = seeded(31);
    const grains = new Grains(homes.length, random, 0, 0);
    // out of the galaxy, if it is in sight above the words; otherwise already there
    const box = target.getBoundingClientRect();
    const mark = document.querySelector(".nucleus-mark")?.getBoundingClientRect();
    const from =
      mark && box.top > -box.height / 2
        ? { x: mark.left + mark.width / 2 - box.left, y: mark.top + mark.height / 2 - box.top }
        : null;
    const far = (spot: Spot) => (from ? Math.hypot(spot.x - from.x, spot.y - from.y) : 0);
    const order = homes
      .map((_, i) => i)
      .sort((a, b) => far(homes[a] as Spot) - far(homes[b] as Spot));
    const looks = homes.map(() => ({ size: 0.8 + random() * 0.9, light: 0.25 + random() * 0.35 }));
    order.forEach((i, rank) => {
      const home = homes[i] as Spot;
      const look = looks[i] as { size: number; light: number };
      grains.owner[i] = 0;
      grains.x[i] = from ? from.x + (random() - 0.5) * 6 : home.x;
      grains.y[i] = from ? from.y + (random() - 0.5) * 6 : home.y;
      // full size from the start, so its way down from the galaxy shows as it lights
      grains.size[i] = grains.sizeTo[i] = look.size;
      grains.light[i] = from ? 0 : look.light;
      const delay = from ? (STAGGER * rank) / homes.length + random() * 0.06 : 0;
      grains.tell(i, home.x, home.y, look.size, look.light, delay, 2.4);
    });
    /** How far into its breath the dust is, 0 to 1 and back, `clock` seconds in. */
    const breath = (clock: number) =>
      clock < BREATH.peak
        ? smooth(clock / BREATH.peak)
        : 1 - smooth((clock - BREATH.peak) / (BREATH.ends - BREATH.peak));
    const field = grainField(target, grains, {
      inks: inksOf(palette),
      width: () => target.clientWidth,
      height: () => target.clientHeight,
      still: false,
      before(clock) {
        if (!from || clock > BREATH.ends) return;
        const deep = breath(clock);
        looks.forEach((look, i) => {
          // only what has arrived breathes
          if ((grains.wait[i] as number) >= 0) return;
          grains.lightTo[i] = look.light * (1 + BREATH.light * deep);
          grains.sizeTo[i] = look.size * (1 + BREATH.size * deep);
        });
      },
    });
    if (!field) return;
    // until the stream has arrived and breathed
    field.wake(BREATH.ends + 0.6);
    const replace = () => {
      homes = spots();
      homes.forEach((home, i) => {
        const look = looks[i];
        if (look) grains.tell(i, home.x, home.y, look.size, look.light, 0, 2.4);
      });
      field.wake();
    };
    // a page opened further down has it drawn only once the reader scrolls up to it
    const sight = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) field.wake(BREATH.ends + 0.6);
    });
    sight.observe(target);
    const resized = new ResizeObserver(replace);
    resized.observe(hero);
    void document.fonts.ready.then(replace);
    const pointer = (event: PointerEvent) => {
      const at = target.getBoundingClientRect();
      const x = event.clientX - at.left;
      const y = event.clientY - at.top;
      const near = x > 0 && y > 0 && x < at.width && y < at.height;
      const was = grains.pointer;
      grains.pointer = near ? { x, y, ...POINTER } : null;
      // and once it leaves, so what it pushed aside goes back
      if (near || was) field.wake();
    };
    window.addEventListener("pointermove", pointer, { passive: true });
    return () => {
      field.stop();
      sight.disconnect();
      resized.disconnect();
      window.removeEventListener("pointermove", pointer);
    };
  }, [palette, still]);
  return still ? null : <canvas ref={art} className="hero-dust" />;
}
