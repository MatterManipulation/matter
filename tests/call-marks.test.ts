// What a call's failure says of where the call got to, as it crosses to the
// page, set where Matter raises it: `mayHaveRun` once the call could have
// reached its handler (stopped under it, past its time, cut under way, the
// socket gone after it left, a failure of Matter's out of the handler);
// `notNow` where it surely didn't run and can go later (its computer away,
// its quark not running now, started again since, between processes, the
// page's port of that run gone). Anything else of Matter's carries neither:
// surely not run, and waiting won't change it. A quark's own failure is its
// own, unmarked. An agent's read, cut by its quark's end or its time, is one
// its tool declares changes nothing: `mayHaveRun` false, in words that give
// that declaration as the reason, never a fact Matter can't check.
import * as Cause from "effect/Cause";
import { expect, test } from "vitest";
import type { InstalledQuark } from "../src/home/registry.ts";
import { startedAgainSince, startingAgain } from "../src/quark-host/failures.ts";
import {
  callStopped,
  callTimedOut,
  endedUnder,
  notRunning,
  notRunningNow,
} from "../src/quark-host/process-calls.ts";
import { NOT_RUNNING, ranInHandler } from "../src/quark-host/settled.ts";
import { didntAnswer, notSent } from "../src/renderer/reach.ts";
import { CodedError, matterFailure } from "../src/sdk/coded-error.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { failureOf, INTERRUPTED } from "../src/sdk/errors.ts";
import { UnexpectedFailure } from "../src/sdk/failures.ts";

const board = { manifest: { id: "board", title: "Board" } } as InstalledQuark;
const descriptor = {
  manifest: { id: "board", title: "Board" },
  status: "ready",
} as QuarkDescriptor;
const studio = { id: "studio-id", name: "studio" };
const detailOf = (error: unknown) => failureOf(error).detail as Record<string, unknown> | undefined;

test("what may have run says so on the wire", () => {
  expect(detailOf(callTimedOut("Board", "save", 30_000))).toMatchObject({ mayHaveRun: true });
  expect(detailOf(callStopped(true))).toMatchObject({ mayHaveRun: true });
  expect(detailOf(notRunning(board, "it died"))).toMatchObject({ mayHaveRun: true });
  expect(INTERRUPTED.detail).toEqual({ mayHaveRun: true });
  expect(didntAnswer(studio).detail).toEqual({ mayHaveRun: true });
  expect(new UnexpectedFailure({ mayHaveRun: true }).mayHaveRun).toBe(true);
});

test("an agent's read cut by its quark's end or its time says its tool only reads; a change may have run", () => {
  const ended = endedUnder(board, "ended", "it died");
  expect(failureOf(ended("read"))).toMatchObject({
    code: "QUARK_NOT_RUNNING",
    message: "Board stopped before answering. That tool only reads, so call it again once it runs.",
    detail: { quark: "board", mayHaveRun: false, end: "ended" },
  });
  expect(failureOf(ended("write"))).toMatchObject({
    message: "Board stopped before answering. Whether it took effect is unknown.",
    detail: { mayHaveRun: true },
  });
  expect(failureOf(ended(undefined)).detail).toMatchObject({ mayHaveRun: true });
  const late = failureOf(callTimedOut("Board", "wait", 30_000, "read"));
  expect(late).toMatchObject({ code: "QUARK_TIMEOUT", detail: { mayHaveRun: false } });
  expect(late.guidance).toBe("That tool only reads, so try again.");
  expect(late.agentGuidance).toContain("That tool only reads, so make the same call again.");
});

test("what surely didn't run and can go later says not now", () => {
  expect(detailOf(notRunningNow(board))).toMatchObject({ notNow: true });
  expect(detailOf(startedAgainSince("board", "Board"))).toMatchObject({ notNow: true });
  expect(detailOf(startingAgain(descriptor))).toMatchObject({ notNow: true });
  expect(NOT_RUNNING.detail).toMatchObject({ notNow: true });
  expect(notSent(studio).detail).toEqual({ notNow: true });
});

class InputRefused extends matterFailure<InputRefused>()("INVALID_INPUT", {
  message: "That input doesn't fit.",
}) {}
class Full extends CodedError<Full>()("BOARD_FULL", { message: "The board is full." }) {}

test("a failure of Matter's out of a handler may have run; the quark's own and a refusal stay unmarked", () => {
  const out = (error: unknown) => ranInHandler(failureOf(error), Cause.fail(error));
  expect(out(new InputRefused()).detail).toMatchObject({ mayHaveRun: true });
  expect(out(new Full()).detail).toBeUndefined();
  expect(detailOf(new InputRefused())).toBeUndefined();
});

test("a handler that met a provider between runs may have run: its failure never says not now", () => {
  const met = notRunningNow(board);
  const out = ranInHandler(failureOf(met), Cause.fail(met)).detail as Record<string, unknown>;
  expect(out.mayHaveRun).toBe(true);
  expect("notNow" in out).toBe(false);
});
