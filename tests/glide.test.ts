import { expect, test } from "vitest";
import { glideStep } from "../src/ui/conversation/glide.ts";

/** Where the view is, frame by frame at 60 a second, gliding from `offset` behind the end. */
function frames(offset: number, count: number, most = 1_000) {
  const seen: number[] = [];
  let at = { offset, speed: 0 };
  for (let frame = 0; frame < count; frame++) {
    at = glideStep(at.offset, at.speed, 1 / 60, most);
    seen.push(at.offset);
  }
  return seen;
}

test("the view glides to the end without passing it, and is there within a third of a second", () => {
  const seen = frames(-200, 20);
  expect(Math.max(...seen)).toBeLessThanOrEqual(0);
  expect(seen.every((offset, frame) => frame === 0 || offset >= (seen[frame - 1] ?? -200))).toBe(
    true,
  );
  expect(Math.abs(seen.at(-1) ?? -200)).toBeLessThan(0.5);
});

test("far behind the end, the view comes up at once to trail it by no more than its limit", () => {
  const [first] = frames(-900, 1, 240);
  expect(first).toBeGreaterThanOrEqual(-240);
  expect(first).toBeLessThan(-200);
});
