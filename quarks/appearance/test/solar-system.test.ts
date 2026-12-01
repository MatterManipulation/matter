import { expect, test } from "vitest";
import { SMALL_PIXEL, smallStage } from "../ui/small-stage.ts";
import { createOrrery, orreryDate, orreryTime, PIXEL, paintSun } from "../ui/solar-art.ts";
import { tokyoNight } from "./fixtures/palettes.ts";

/** Matter's clock: a step every 125 ms. */
const TICK_MS = 125;
/** Where the title row's room ends in a stage `width` wide, under an overlay whose title bar area is `area`. */
const roomEnd = (width: number, area: { x: number; width: number } | null) =>
  area && area.width > 0 ? Math.min(width, area.x + area.width) : width;

const HOUR = 3_600_000;
/** A 1440 × 888 window, in art pixels, with all of its title row to draw in, as on a Mac. */
const STAGE = { width: 1440 / PIXEL, height: 888 / PIXEL, titleRowEnd: 1440, tickMs: TICK_MS };
const DAY = 24 * HOUR;

test("an hour runs a year, starting from the real day when Matter starts, and again each midnight", () => {
  const started = new Date(2026, 9, 6, 15).getTime();
  expect(orreryTime(started, started)).toBe(started);
  expect(orreryTime(started + HOUR, started)).toBe(started + 365.25 * DAY);
  // Still running at midnight, it starts again from the real date.
  const next = new Date(2026, 9, 7).getTime();
  expect(orreryTime(next, started)).toBe(next);
  expect(orreryTime(next + HOUR, started)).toBe(next + 365.25 * DAY);
});

test("an orrery drawn tick by tick looks the same as one painted fresh at that moment", () => {
  const palette = tokyoNight;
  const sun = paintSun(palette);
  // From 05:00, so the year turns (at 05:14) while it runs.
  const now = new Date(2026, 9, 6, 5).getTime();
  const orrery = () => createOrrery({ palette, sun, ...STAGE, now, started: now });
  const start = Math.floor(now / TICK_MS);
  const running = orrery();
  const { width, height } = running.pixels;
  expect(running.draw(start)).toEqual([{ x: 0, y: 0, width, height }]);
  // A tick later only the Sun has changed, not the whole canvas.
  const area = running.draw(start + 1).reduce((sum, rect) => sum + rect.width * rect.height, 0);
  expect(area).toBeLessThan((width * height) / 20);
  // Twenty minutes of ticks, a third of a year, so every planet moves.
  let tick = start + 1;
  for (; tick < start + HOUR / 3 / TICK_MS; tick += 7) running.draw(tick);
  const fresh = orrery();
  fresh.draw(tick - 7);
  expect(running.pixels.data).toEqual(fresh.pixels.data);
});

test("the date shown is the one the planets stand in, a day just under every ten seconds", () => {
  const midnight = new Date(2026, 9, 6).getTime();
  // Started the day before, so the day runs from midnight.
  const started = midnight - HOUR;
  const at = (hours: number, minutes = 0, seconds = 0) =>
    orreryDate(new Date(2026, 9, 6, hours, minutes, seconds).getTime(), started);
  expect(orreryDate(midnight, started)).toBe("2026-10-06");
  expect(at(0, 0, 9)).toBe("2026-10-06");
  expect(at(0, 0, 10)).toBe("2026-10-07");
  // The year turns between 00:14 and 00:15.
  expect(at(0, 14)).toBe("2026-12-30");
  expect(at(0, 15)).toBe("2027-01-05");
  expect(at(5)).toBe("2031-10-06");
  expect(at(23, 59)).toBe("2050-09-29");
  // Started in the afternoon, it shows that real day first.
  const afternoon = new Date(2026, 9, 6, 15).getTime();
  expect(orreryDate(afternoon, afternoon)).toBe("2026-10-06");
});

test("the top-right corner shows the date, repainted as each day turns", () => {
  const palette = tokyoNight;
  const midnight = new Date(2026, 9, 6).getTime();
  const orrery = createOrrery({
    palette,
    sun: paintSun(palette),
    ...STAGE,
    now: midnight,
    started: midnight,
  });
  const corner = () => {
    const { width, data } = orrery.pixels;
    return Array.from({ length: 10 }, (_, y) =>
      data.slice((y * width + width - 50) * 4, (y + 1) * width * 4),
    );
  };
  const at = (seconds: number) => {
    orrery.draw(Math.floor((midnight + seconds * 1000) / TICK_MS));
    return corner();
  };
  const sixth = at(0);
  expect(at(5)).toEqual(sixth);
  const seventh = at(10);
  expect(seventh).not.toEqual(sixth);
  expect(at(12)).toEqual(seventh);
});

test("off a Mac the date keeps clear of the window's buttons, at whichever end they are", () => {
  const palette = tokyoNight;
  const sun = paintSun(palette);
  const midnight = new Date(2026, 9, 6).getTime();
  const window = STAGE.width * PIXEL;
  /** The CSS pixels the date spans across the title row, under an overlay
   * whose title bar area is `area`. */
  const dateSpan = (area: { x: number; width: number } | null) => {
    const orrery = createOrrery({
      palette,
      sun,
      ...STAGE,
      now: midnight,
      started: midnight,
      titleRowEnd: roomEnd(window, area),
    });
    orrery.draw(Math.floor(midnight / TICK_MS));
    const { width, data } = orrery.pixels;
    const columns: number[] = [];
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3]) columns.push(x);
    return { from: Math.min(...columns) * PIXEL, to: (Math.max(...columns) + 1) * PIXEL };
  };
  // A Mac has no overlay: the date is in the corner.
  const corner = dateSpan(null);
  expect(corner.to).toBeGreaterThan(window - 30);
  // Windows draws the buttons over the right end: the date ends as far from them, whole.
  const buttons = dateSpan({ x: 0, width: window - 138 });
  expect(buttons.to).toBeLessThanOrEqual(corner.to - 138);
  expect(buttons.to - buttons.from).toBe(corner.to - corner.from);
  // Some Linux desktops put them at the left end: the corner stays the date's.
  expect(dateSpan({ x: 138, width: window - 138 })).toEqual(corner);
});

test("a stage is small by its own shape, upright or on its side, whatever the screen", () => {
  const small = (width: number, height: number) => smallStage({ width, height });
  expect([small(360, 780), small(780, 360), small(915, 412), small(599, 900)]).toEqual([
    true,
    true,
    true,
    true,
  ]);
  expect([small(600, 900), small(1440, 888)]).toEqual([false, false]);
});

test("on a small stage, upright or on its side, the whole system shows, Neptune's orbit clear of every edge, and no date", () => {
  for (const [across, down] of [
    [360, 780],
    [780, 360],
    [412, 915],
  ] as const) {
    const [width, height] = [Math.ceil(across / SMALL_PIXEL), Math.ceil(down / SMALL_PIXEL)];
    const orrery = createOrrery({
      palette: tokyoNight,
      sun: paintSun(tokyoNight),
      width,
      height,
      now: 0,
      started: 0,
      titleRowEnd: 0,
      tickMs: TICK_MS,
    });
    orrery.draw(0);
    const drawn = (x: number, y: number) => orrery.pixels.data[(y * width + x) * 4 + 3] !== 0;
    for (let x = 0; x < width; x++)
      expect([drawn(x, 0), drawn(x, height - 1)]).toEqual([false, false]);
    for (let y = 0; y < height; y++)
      expect([drawn(0, y), drawn(width - 1, y)]).toEqual([false, false]);
  }
});
