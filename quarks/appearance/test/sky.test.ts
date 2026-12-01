import { pixelArt } from "@matter/ui";
import { expect, test } from "vitest";
import { createPlanet, createSky, PLANET } from "../ui/sky-art.ts";
import { createStarfield, type SkyChange } from "../ui/starfield.ts";
import { tokyoNight } from "./fixtures/palettes.ts";

test("the planet's visible dome is fully painted at any point in its spin", () => {
  const palette = tokyoNight;
  const planet = createPlanet(palette);
  const { width, height, data } = planet.pixels;
  // The bottom-left corner of the canvas is well inside the planet.
  const inside = ((height - 1) * width + 1) * 4;
  for (const step of [0, 1, -7, PLANET.columns * 1000 + 3]) {
    planet.draw(step);
    expect(data[inside + 3], `step ${step}`).toBe(255);
  }
});

test("space is the sky's colour and stars, and nothing else, on most of it", () => {
  const { pixels } = createStarfield(tokyoNight, 300, 200, { seed: 7, far: true });
  const [r, g, b] = pixelArt.rgb(tokyoNight.darker_background);
  let sky = 0;
  for (let i = 0; i < pixels.data.length; i += 4)
    if (pixels.data[i] === r && pixels.data[i + 1] === g && pixels.data[i + 2] === b) sky += 1;
  const total = 300 * 200;
  // a star to every few hundred pixels: dark, with a scatter, and no band of light through it
  expect(sky / total).toBeGreaterThan(0.98);
  expect(sky / total).toBeLessThan(1);
});

test("glimmering stars always return to the painted sky", () => {
  const palette = tokyoNight;
  const apply = (data: Uint8ClampedArray, width: number, changes: SkyChange[]) => {
    for (const { x, y, color } of changes) data.set(color, (y * width + x) * 4);
  };
  // A sky that glimmered for a minute looks the same as one painted fresh at
  // that moment.
  const running = createSky(palette, 160, 100);
  const { width, data } = running.pixels;
  let changed = 0;
  for (let tick = 0; tick < 480; tick++) {
    const changes = running.glimmer(tick);
    changed += changes.length;
    apply(data, width, changes);
  }
  const fresh = createSky(palette, 160, 100);
  apply(fresh.pixels.data, width, fresh.glimmer(479));
  expect(changed).toBeGreaterThan(0);
  expect(data).toEqual(fresh.pixels.data);
});
