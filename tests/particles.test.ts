import { expect, test } from "vitest";
import {
  LINE,
  pickLine,
  SCRIPT,
  spokenAt,
  T,
  TITLE,
  TOUR,
} from "../src/renderer/onboarding/intro/timeline.ts";
import {
  evenly,
  GRAIN_STEP,
  Grains,
  keptLetters,
  LOOSE,
  PUSH_REACH,
} from "../src/renderer/particles/grains.ts";
import { balanced, lettersOf, wrapped } from "../src/renderer/particles/ink.ts";

/** A fixed sequence, so each test plays the same. */
const seeded = () => {
  let value = 0.137;
  return () => {
    value = (value * 9301 + 0.49297) % 1;
    return value;
  };
};
const made = (count = 400) => new Grains(count, seeded(), 1000, 800);
const settle = (grains: Grains, seconds: number) => {
  for (let i = 0; i < seconds / GRAIN_STEP; i++) grains.step();
};
const spots = (count: number, x = 500, y = 400) =>
  Array.from({ length: count }, (_, i) => ({ x: x + (i % 20) * 3, y: y + Math.floor(i / 20) * 3 }));
const look = { size: 3, light: 1, spare: 0.1 };
const ofShape = (grains: Grains, owner: number) =>
  grains.of(owner).map((i) => [grains.x[i] as number, grains.y[i] as number] as const);

test("a shape's grains settle where it says", () => {
  const grains = made();
  const where = spots(100);
  grains.shape(5, where, look, () => 0);
  settle(grains, 6);
  const placed = ofShape(grains, 5);
  expect(placed).toHaveLength(100);
  for (const [x, y] of placed) {
    expect(where.some((spot) => Math.hypot(spot.x - x, spot.y - y) < 3)).toBe(true);
  }
});

test("the number of grains never changes: a smaller shape leaves the rest loose", () => {
  const grains = made();
  grains.shape(5, spots(300), look, () => 0);
  grains.shape(5, spots(50), look, () => 0);
  expect(grains.of(5)).toHaveLength(50);
  expect(grains.of(LOOSE)).toHaveLength(350);
});

test("a shape with more spots than grains shows them thinner, using every grain", () => {
  const grains = made(100);
  grains.shape(5, spots(400), look, () => 0);
  expect(grains.of(5)).toHaveLength(100);
});

test("a grain told to wait stays where it belongs until its moment", () => {
  const grains = made(4);
  const before = grains.homeX[0];
  grains.shape(5, spots(4), look, () => 1);
  settle(grains, 0.5);
  expect(grains.homeX[0]).toBe(before);
  settle(grains, 0.6);
  expect(grains.homeX[0]).toBe(grains.nextX[0]);
  expect(grains.homeX[0]).not.toBe(before);
});

test("the pointer pushes a word's grains away, and they come back", () => {
  const grains = made();
  grains.shape(5, spots(100), look, () => 0);
  settle(grains, 6);
  const i = grains.of(5)[0] as number;
  const homeX = grains.homeX[i] as number;
  const homeY = grains.homeY[i] as number;
  grains.pointer = { x: homeX + 12, y: homeY, reach: PUSH_REACH };
  settle(grains, 0.4);
  expect(
    Math.hypot((grains.x[i] as number) - homeX, (grains.y[i] as number) - homeY),
  ).toBeGreaterThan(5);
  grains.pointer = null;
  settle(grains, 5);
  expect(Math.hypot((grains.x[i] as number) - homeX, (grains.y[i] as number) - homeY)).toBeLessThan(
    3,
  );
});

test("the grain held still doesn't move, whatever hits it", () => {
  const grains = made();
  grains.shape(5, spots(100), look, () => 0);
  settle(grains, 6);
  const i = grains.of(5)[10] as number;
  const x = grains.x[i];
  grains.pinned = i;
  grains.ripple({ x: (x as number) + 1, y: grains.y[i] as number }, 300, 2000);
  settle(grains, 0.5);
  expect(grains.x[i]).toBe(x);
});

test("each shape can stray as far as it is told", () => {
  const grains = made();
  grains.shape(5, spots(100), { ...look, drift: 9 }, () => 0);
  settle(grains, 8);
  let furthest = 0;
  const i = grains.of(5)[0] as number;
  for (let k = 0; k < 4000; k++) {
    grains.step();
    furthest = Math.max(furthest, Math.abs((grains.x[i] as number) - (grains.homeX[i] as number)));
  }
  expect(furthest).toBeGreaterThan(5);
  expect(furthest).toBeLessThan(13);
});

test("a moment plays the same however it is reached", () => {
  const run = (seconds: number) => {
    const grains = made();
    grains.shape(5, spots(100), look, () => 0.2);
    settle(grains, seconds);
    return [...grains.x];
  };
  expect(run(1.5)).toEqual(run(1.5));
  expect(run(1.5)).not.toEqual(run(1));
});

const kept = (from: string, to: string) => keptLetters(lettersOf(from), lettersOf(to));
test("what someone types keeps the letters it can", () => {
  // The first key takes nothing of "Matter"; it starts over.
  expect(kept("Matter", "A")).toEqual([-1]);
  // Typing on keeps what is there.
  expect(kept("Ad", "Ada")).toEqual([0, 1, -1]);
  // Taking back keeps the rest.
  expect(kept("Ada", "Ad")).toEqual([0, 1]);
  // A letter put in the middle keeps both ends.
  expect(kept("Aa", "Ada")).toEqual([0, -1, 1]);
  // The same letter twice is still one each.
  expect(kept("tt", "t")).toEqual([0]);
  expect(kept("Ștefan", "Ștefa")).toEqual([0, 1, 2, 3, 4]);
});

test("a letter is what people call a letter, however it was typed", () => {
  // ș as one character, and as s with a comma put under it
  expect(lettersOf("Ștefan")).toEqual(["Ș", "t", "e", "f", "a", "n"]);
  expect(lettersOf("S\u0326tefan")).toEqual(["Ș", "t", "e", "f", "a", "n"]);
  expect(lettersOf("Țăran Îngrijită")).toHaveLength(15);
  expect(lettersOf("a👩🏽‍💻b")).toEqual(["a", "👩🏽‍💻", "b"]);
  // typing the same name either way changes nothing
  expect(kept("S\u0326tefan", "Ștefan")).toEqual([0, 1, 2, 3, 4, 5]);
});

test("showing past the last step carries each grain on at its speed", () => {
  const grains = made(4);
  grains.vx[0] = 100;
  grains.vy[0] = -50;
  const x = grains.x[0] as number;
  const y = grains.y[0] as number;
  const data = grains.fill(0.01);
  expect(data[0]).toBeCloseTo(x + 1, 3);
  expect(data[1]).toBeCloseTo(y - 0.5, 3);
});

test("taking evenly spreads across all of them", () => {
  expect(evenly([0, 1, 2, 3, 4, 5, 6, 7], 4)).toEqual([0, 2, 4, 6]);
  expect(evenly([0, 1, 2], 0)).toEqual([]);
});

test("a line breaks where it must and nowhere else", () => {
  const measure = (line: string) => line.length * 10;
  expect(wrapped("one two three", 1000, measure)).toEqual(["one two three"]);
  expect(wrapped("one two three", 80, measure)).toEqual(["one two", "three"]);
  expect(wrapped("unbreakablewordhere two", 80, measure)).toEqual(["unbreakablewordhere", "two"]);
});

test("a line that must break leaves no word alone below", () => {
  const measure = (line: string) => line.length * 10;
  const text = "It took gravity billions of years to shape quarks into a galaxy.";
  expect(wrapped(text, 560, measure).at(-1)).toBe("galaxy.");
  const lines = balanced(text, 560, measure);
  expect(lines).toHaveLength(2);
  expect(lines.join(" ")).toBe(text);
  expect((lines[1] as string).split(" ").length).toBeGreaterThan(3);
});

test("it asks them to pick by name, or just asks", () => {
  expect(pickLine("Ada")).toBe("Ada, pick a particle.");
  expect(pickLine("")).toBe("Pick a particle.");
});

test("a screen reader hears what the story says, while it's said", () => {
  expect(spokenAt((SCRIPT[0]?.at ?? 0) - 0.1)).toBe("");
  expect(spokenAt(SCRIPT[0]?.at ?? 0)).toBe(SCRIPT[0]?.line);
  // the star's life has no words
  expect(spokenAt(TOUR + 10)).toBe("");
  expect(spokenAt(SCRIPT[3]?.at ?? 0)).toBe(SCRIPT[3]?.line);
  expect(spokenAt(TOUR + T.word)).toBe(`${TITLE}. ${LINE}.`);
});
