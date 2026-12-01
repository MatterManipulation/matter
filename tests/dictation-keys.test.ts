import { expect, test } from "vitest";
import {
  type DictationKey,
  dictationKeys,
  HOLD_MS,
  type KeyEffect,
  SECOND_TAP_MS,
} from "../src/shell/dictation-keys.ts";

type Step =
  | [
      at: number,
      "down" | "up",
      key?: "option" | "other" | "escape" | "shift-option" | "repeat" | "command-a",
    ]
  | [at: number, "blur"]
  | [at: number, "pointer"]
  | [at: number, "stop"];

/** Plays keys at the given times, with a clock and timers of its own, and
 * returns every effect with when it came and which keys were kept from the page. */
function play(steps: readonly Step[]) {
  let now = 0;
  let timers: { at: number; run: () => void }[] = [];
  const effects: [number, KeyEffect][] = [];
  const swallowed: number[] = [];
  const keys = dictationKeys((effect) => effects.push([now, effect]), {
    set: (run, ms) => {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return timer;
    },
    clear: (timer) => {
      timers = timers.filter((each) => each !== timer);
    },
    now: () => now,
  });
  const advance = (to: number) => {
    for (;;) {
      const due = timers.filter((timer) => timer.at <= to).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers = timers.filter((timer) => timer !== due);
      now = due.at;
      due.run();
    }
    now = to;
  };
  for (const step of steps) {
    advance(step[0]);
    if (step[1] === "blur") keys.blur();
    else if (step[1] === "pointer") {
      const effect = keys.pointer();
      if (effect) effects.push([now, effect]);
    } else if (step[1] === "stop") keys.stop();
    else {
      const which = step[2] ?? "option";
      const key: DictationKey = {
        type: step[1],
        dictation: which === "option" || which === "shift-option" || which === "repeat",
        modified: which === "shift-option",
        shortcut: which === "command-a",
        repeat: which === "repeat",
        escape: which === "escape",
      };
      const outcome = keys.key(key);
      if (outcome.effect) effects.push([now, outcome.effect]);
      if (outcome.swallow) swallowed.push(now);
    }
  }
  advance(10_000);
  return { effects, swallowed };
}

test("held alone past the hold, the key listens until it is let go, which writes", () => {
  const { effects, swallowed } = play([
    [0, "down"],
    [50, "down", "repeat"],
    [1500, "up"],
  ]);
  expect(effects).toEqual([
    [HOLD_MS, "start-held"],
    [1500, "write"],
  ]);
  // The release that wrote is the take's: the page never hears it.
  expect(swallowed).toEqual([1500]);
});

test("a shortcut with the key never listens and reaches the page whole", () => {
  expect(
    play([
      [0, "down"],
      [80, "down", "other"],
      [120, "up", "other"],
      [600, "up"],
    ]),
  ).toEqual({ effects: [], swallowed: [] });
  // Another modifier with it makes it a shortcut too.
  expect(
    play([
      [0, "down", "shift-option"],
      [900, "up", "shift-option"],
    ]).effects,
  ).toEqual([]);
});

test("another key while listening writes, Escape cancels, and only Escape is kept from the page", () => {
  expect(
    play([
      [0, "down"],
      [700, "down", "other"],
      [750, "up", "other"],
      [800, "up"],
    ]),
  ).toEqual({
    effects: [
      [HOLD_MS, "start-held"],
      [700, "write"],
    ],
    // The key's release after the take ended is still the take's.
    swallowed: [800],
  });
  const escaped = play([
    [0, "down"],
    [700, "down", "escape"],
    [800, "up"],
  ]);
  expect(escaped.effects).toEqual([
    [HOLD_MS, "start-held"],
    [700, "cancel"],
  ]);
  expect(escaped.swallowed).toEqual([700, 800]);
});

test("a double-tap listens hands-free until the key is pressed again, which writes", () => {
  const { effects, swallowed } = play([
    [0, "down"],
    [80, "up"],
    [80 + SECOND_TAP_MS - 10, "down"],
    [80 + SECOND_TAP_MS + 60, "up"],
    [5000, "down"],
    [5080, "up"],
  ]);
  expect(effects).toEqual([
    [80 + SECOND_TAP_MS + 60, "start-hands-free"],
    [5000, "write"],
  ]);
  expect(swallowed).toEqual([80 + SECOND_TAP_MS + 60, 5000, 5080]);
});

test("taps too far apart are two taps, and a second press held is a hold", () => {
  expect(
    play([
      [0, "down"],
      [80, "up"],
      [80 + SECOND_TAP_MS + 1, "down"],
      [80 + SECOND_TAP_MS + 60, "up"],
    ]).effects,
  ).toEqual([]);
  expect(
    play([
      [0, "down"],
      [80, "up"],
      [200, "down"],
      [1000, "up"],
    ]).effects,
  ).toEqual([
    [200 + HOLD_MS, "start-held"],
    [1000, "write"],
  ]);
});

test("hands-free, typing writes what was heard and the key's next press starts afresh", () => {
  expect(
    play([
      [0, "down"],
      [50, "up"],
      [150, "down"],
      [200, "up"],
      [900, "down", "other"],
      [950, "up", "other"],
      [2000, "down"],
      [2600, "up"],
    ]).effects,
  ).toEqual([
    [200, "start-hands-free"],
    [900, "write"],
    [2000 + HOLD_MS, "start-held"],
    [2600, "write"],
  ]);
});

test("losing the window ends a take with what it heard, and a press it didn't see end counts for nothing", () => {
  expect(
    play([
      [0, "down"],
      [600, "blur"],
      [700, "up"],
    ]).effects,
  ).toEqual([
    [HOLD_MS, "start-held"],
    [600, "aside"],
  ]);
  expect(
    play([
      [0, "down"],
      [100, "blur"],
      [1000, "up"],
    ]).effects,
  ).toEqual([]);
});

test("a take stopped without a key leaves the key's release to it", () => {
  const { effects, swallowed } = play([
    [0, "down"],
    [400, "stop"],
    [900, "up"],
  ]);
  expect(effects).toEqual([[HOLD_MS, "start-held"]]);
  expect(swallowed).toEqual([900]);
});

test("a shortcut while listening sets what was heard aside rather than writing it", () => {
  expect(
    play([
      [0, "down"],
      [700, "down", "command-a"],
      [800, "up"],
    ]).effects,
  ).toEqual([
    [HOLD_MS, "start-held"],
    [700, "aside"],
  ]);
});

test("an Option-click never listens, and a click while held sets what was heard aside", () => {
  const clicked = play([
    [0, "down"],
    [120, "pointer"],
    [900, "up"],
  ]);
  expect(clicked.effects).toEqual([]);
  // Its release is the click's, never a tap.
  expect(clicked.swallowed).toEqual([900]);
  expect(
    play([
      [0, "down"],
      [700, "pointer"],
      [900, "up"],
    ]).effects,
  ).toEqual([
    [HOLD_MS, "start-held"],
    [700, "aside"],
  ]);
  // Hands-free, a click only moves the caret.
  expect(
    play([
      [0, "down"],
      [50, "up"],
      [150, "down"],
      [200, "up"],
      [900, "pointer"],
    ]).effects,
  ).toEqual([[200, "start-hands-free"]]);
});
