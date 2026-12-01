import { expect, test } from "vitest";
import type { Entry } from "../src/home/transcript.ts";
import { CUT_OFF_MAX_AGE, continueId, cutOffTurn } from "../src/sdk/cut-off.ts";

const ended = (id: string, more: object): Entry => ({ kind: "turn", id, at: 1, ...more }) as Entry;
const said = (id: string): Entry =>
  ({ kind: "matter", id, at: 2, text: "carry on", delivery: { state: "queued" } }) as Entry;

test("the last turn carries on only when Matter's end cut it off and nothing waits after it", () => {
  const cut = ended("t2", { outcome: "interrupted", cutOff: true });
  expect(cutOffTurn([ended("t1", { outcome: "completed" }), cut], 0, 3)).toEqual({
    kind: "now",
    turn: "t2",
  });
  // Something the person sent waits: it starts the next turn instead.
  expect(cutOffTurn([cut], 1, 3)).toBeUndefined();
  // Stopped by its quark, its engine moved, or by the person: nothing carries on.
  expect(cutOffTurn([ended("t2", { outcome: "interrupted" })], 0, 3)).toBeUndefined();
  expect(cutOffTurn([ended("t2", { outcome: "cancelled" })], 0, 3)).toBeUndefined();
  // An earlier cut-off turn, followed by one that finished, is over.
  expect(cutOffTurn([cut, ended("t3", { outcome: "completed" })], 0, 3)).toBeUndefined();
});

const cut = (id: string, at = 10): Entry => ended(id, { at, outcome: "interrupted", cutOff: true });
const start = (turn: string): Entry => ({
  kind: "start",
  id: `start:${turn}`,
  at: 5,
  turn,
  engine: "claude",
});

test.each([
  ["ordinary", [cut("t")], 0, 11, { kind: "now", turn: "t" }],
  [
    "again",
    [cut("before"), said(continueId("before")), start("t"), cut("t")],
    0,
    11,
    { kind: "held", turn: "t", reason: "again" },
  ],
  ["exact age boundary", [cut("t")], 0, 10 + CUT_OFF_MAX_AGE, { kind: "now", turn: "t" }],
  ["old", [cut("t")], 0, 11 + CUT_OFF_MAX_AGE, { kind: "held", turn: "t", reason: "old" }],
  ["already continued", [cut("t"), said(continueId("t"))], 0, 11, undefined],
  ["waiting", [cut("t")], 1, 11, undefined],
  [
    "similar id",
    [cut("before"), said(`${continueId("before")}:other`), start("t"), cut("t")],
    0,
    11,
    { kind: "now", turn: "t" },
  ],
] as const)("cut-off rule: %s", (_name, entries, waiting, now, expected) => {
  expect(cutOffTurn(entries, waiting, now)).toEqual(expected);
});
