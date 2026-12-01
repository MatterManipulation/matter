// The one timing rule for a wait's line (`src/ui/shown-wait.ts`): it shows
// only once its wait has lasted the delay, then stays its minimum, so a wait
// shorter than the delay shows nothing and no line flashes. Times are given
// as numbers, and the line has stayed its time once a moment reaches it, as
// its timer firing tells the hook: the rule reads no clock.
import { expect, test } from "vitest";
import {
  type ShownWait,
  shownOf,
  shownWaitFor,
  stepShownWait,
  WAIT_HELD_MS,
  WAIT_SHOWN_AFTER_MS,
} from "../src/ui/shown-wait.ts";

/** What a line shows at each moment, its wait's value given at each. */
function shownAt(
  moments: readonly (readonly [at: number, value: string | null])[],
  after = WAIT_SHOWN_AFTER_MS,
) {
  let state: ShownWait<string> = { phase: "idle" };
  let since = 0;
  return moments.map(([at, value]) => {
    const wait = shownWaitFor(state, after);
    const next = stepShownWait(state, value, wait !== null && at >= since + wait, after);
    if (next !== state) since = at;
    state = next;
    return shownOf(state);
  });
}

test("a wait shorter than the delay never shows its line", () => {
  expect(
    shownAt([
      [0, "Loading"],
      [WAIT_SHOWN_AFTER_MS - 1, "Loading"],
      [WAIT_SHOWN_AFTER_MS - 1, null],
      [WAIT_SHOWN_AFTER_MS, null],
      [WAIT_SHOWN_AFTER_MS * 3, null],
    ]),
  ).toEqual([null, null, null, null, null]);
});

test("a line shows only once its wait has lasted the delay", () => {
  expect(
    shownAt([
      [0, "Loading"],
      [WAIT_SHOWN_AFTER_MS - 1, "Loading"],
      [WAIT_SHOWN_AFTER_MS, "Loading"],
    ]),
  ).toEqual([null, null, "Loading"]);
});

test("a wait that ends and starts again waits the whole delay again", () => {
  expect(
    shownAt([
      [0, "Loading"],
      [WAIT_SHOWN_AFTER_MS - 10, null],
      [WAIT_SHOWN_AFTER_MS - 5, "Loading"],
      [WAIT_SHOWN_AFTER_MS + 10, "Loading"],
      [WAIT_SHOWN_AFTER_MS * 2 - 5, "Loading"],
    ]),
  ).toEqual([null, null, null, null, "Loading"]);
});

test("a line that showed stays its minimum after its wait ends, with its last words, then goes", () => {
  const shown = WAIT_SHOWN_AFTER_MS;
  expect(
    shownAt([
      [0, "Loading"],
      [shown, "Loading"],
      [shown + 1, null],
      [shown + WAIT_HELD_MS - 1, null],
      [shown + WAIT_HELD_MS, null],
    ]),
  ).toEqual([null, "Loading", "Loading", "Loading", null]);
});

test("a line that shows changes its words at once, and holds the new ones their minimum", () => {
  const shown = WAIT_SHOWN_AFTER_MS;
  expect(
    shownAt([
      [0, "Starting Matter"],
      [shown, "Starting Matter"],
      [shown + 50, "Connecting to studio"],
      [shown + 50 + WAIT_HELD_MS - 1, null],
      [shown + 50 + WAIT_HELD_MS, null],
    ]),
  ).toEqual([null, "Starting Matter", "Connecting to studio", "Connecting to studio", null]);
});

test("a line with no delay shows from its first moment: one already on screen goes on", () => {
  expect(
    shownAt(
      [
        [0, "Starting Matter"],
        [1, null],
        [WAIT_HELD_MS, null],
      ],
      0,
    ),
  ).toEqual(["Starting Matter", "Starting Matter", null]);
});

test("a wait still in its delay shows at once when its delay becomes 0, as a press asks", () => {
  const pending = stepShownWait<string>(
    { phase: "idle" },
    "Connecting",
    false,
    WAIT_SHOWN_AFTER_MS,
  );
  expect(shownOf(pending)).toBeNull();
  expect(shownOf(stepShownWait(pending, "Connecting", false, 0))).toBe("Connecting");
});

test("a step that changes nothing gives the same state back, so a render can step it every time", () => {
  const after = WAIT_SHOWN_AFTER_MS;
  const pending = stepShownWait<string>({ phase: "idle" }, "Loading", false, after);
  expect(stepShownWait(pending, "Loading", false, after)).toBe(pending);
  const shown = stepShownWait(pending, "Loading", true, after);
  expect(stepShownWait(shown, "Loading", false, after)).toBe(shown);
});
