import { expect, test } from "vitest";
import type { Entry } from "../src/home/transcript.ts";
import { CUT_OFF_MAX_AGE, continueId, cutOffTurn } from "../src/sdk/cut-off.ts";
import type { ResumeMode } from "../src/sdk/preferences.ts";

const ended = (id: string, more: object): Entry => ({ kind: "turn", id, at: 1, ...more }) as Entry;
const said = (id: string): Entry =>
  ({ kind: "matter", id, at: 2, text: "carry on", delivery: { state: "queued" } }) as Entry;

const cleanCut = (id: string, at = 10): Entry =>
  ended(id, {
    at,
    outcome: "interrupted",
    reason: "Matter updated",
    cutOff: true,
    cutOffKind: "clean",
  });
const crashCut = (id: string, at = 10): Entry =>
  ended(id, { at, outcome: "interrupted", cutOff: true, cutOffKind: "crash" });
const start = (turn: string): Entry => ({
  kind: "start",
  id: `start:${turn}`,
  at: 5,
  turn,
  engine: "claude",
});

test("non-cut-off turns and already-finished conversations never trigger cutOffTurn", () => {
  const cut = cleanCut("t2");
  expect(cutOffTurn([ended("t1", { outcome: "completed" }), cut], 0, 11)).toEqual({
    kind: "now",
    turn: "t2",
    hasQueued: false,
  });
  // Disabled/removed quark or manual Stop: nothing carries on.
  expect(cutOffTurn([ended("t2", { outcome: "interrupted" })], 0, 11)).toBeUndefined();
  expect(cutOffTurn([ended("t2", { outcome: "cancelled" })], 0, 11)).toBeUndefined();
  // An earlier cut-off turn followed by a finished turn is over.
  expect(cutOffTurn([cut, ended("t3", { outcome: "completed" })], 0, 11)).toBeUndefined();
});

test.each([
  [
    "clean under always",
    [cleanCut("t")],
    0,
    11,
    "always",
    { kind: "now", turn: "t", hasQueued: false },
  ],
  [
    "clean under clean",
    [cleanCut("t")],
    0,
    11,
    "clean",
    { kind: "now", turn: "t", hasQueued: false },
  ],
  [
    "clean under ask",
    [cleanCut("t")],
    0,
    11,
    "ask",
    { kind: "held", turn: "t", reason: "ask", hasQueued: false },
  ],
  [
    "crash under always",
    [crashCut("t")],
    0,
    11,
    "always",
    { kind: "now", turn: "t", hasQueued: false },
  ],
  [
    "crash under clean",
    [crashCut("t")],
    0,
    11,
    "clean",
    { kind: "held", turn: "t", reason: "crash", hasQueued: false },
  ],
  [
    "crash under ask",
    [crashCut("t")],
    0,
    11,
    "ask",
    { kind: "held", turn: "t", reason: "ask", hasQueued: false },
  ],
  [
    "back-to-back clean updates still resume",
    [cleanCut("before"), said(continueId("before")), start("t"), cleanCut("t")],
    0,
    11,
    "always",
    { kind: "now", turn: "t", hasQueued: false },
  ],
  [
    "back-to-back crashes pause (crash loop)",
    [crashCut("before"), said(continueId("before")), start("t"), crashCut("t")],
    0,
    11,
    "always",
    { kind: "held", turn: "t", reason: "again", hasQueued: false },
  ],
  [
    "queued follow-up under always carries on with hasQueued",
    [cleanCut("t")],
    1,
    11,
    "always",
    { kind: "now", turn: "t", hasQueued: true },
  ],
  [
    "queued follow-up under ask is held with hasQueued",
    [cleanCut("t")],
    1,
    11,
    "ask",
    { kind: "held", turn: "t", reason: "ask", hasQueued: true },
  ],
  [
    "exact age boundary",
    [cleanCut("t")],
    0,
    10 + CUT_OFF_MAX_AGE,
    "always",
    { kind: "now", turn: "t", hasQueued: false },
  ],
  [
    "over 24h always waits",
    [cleanCut("t")],
    0,
    11 + CUT_OFF_MAX_AGE,
    "always",
    { kind: "held", turn: "t", reason: "old", hasQueued: false },
  ],
  ["already continued", [cleanCut("t"), said(continueId("t"))], 0, 11, "always", undefined],
  [
    "legacy crash entry without cutOffKind inferred as crash",
    [ended("t", { at: 10, outcome: "interrupted", cutOff: true })],
    0,
    11,
    "clean",
    { kind: "held", turn: "t", reason: "crash", hasQueued: false },
  ],
  [
    "legacy quit entry without cutOffKind inferred as clean",
    [ended("t", { at: 10, outcome: "interrupted", reason: "Matter quit", cutOff: true })],
    0,
    11,
    "clean",
    { kind: "now", turn: "t", hasQueued: false },
  ],
] as readonly [
  string,
  readonly Entry[],
  number,
  number,
  ResumeMode,
  ReturnType<typeof cutOffTurn>,
][])("cut-off rule: %s", (_name, entries, waiting, now, mode, expected) => {
  expect(cutOffTurn(entries, waiting, now, mode)).toEqual(expected);
});
