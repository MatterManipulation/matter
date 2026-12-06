import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Logger from "effect/Logger";
import * as Scope from "effect/Scope";
import { expect, test } from "vitest";
import type { InstalledQuark } from "../src/home/registry.ts";
import { notRunning } from "../src/quark-host/failures.ts";
import { notRunningNow } from "../src/quark-host/process-calls.ts";
import { expectedFailure, ranInHandler } from "../src/quark-host/settled.ts";
import {
  CodedError,
  isCodedFailure,
  isMatterFailure,
  matterFailure,
  matterFailureOf,
} from "../src/sdk/coded-error.ts";
import { failureError, failureOf, refusal } from "../src/sdk/errors.ts";
import { problemOf } from "../src/sdk/index.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import { doorCalls } from "./door-calls.ts";

test("a coded failure crosses coded, from any copy of the kit; a raw error's code stays behind", () => {
  const coded = matterFailureOf({
    code: "ROWS_TOO_MANY",
    message: "Too many rows",
    guidance: "Ask for fewer.",
  });
  expect(failureOf(coded)).toEqual({
    message: "Too many rows",
    code: "ROWS_TOO_MANY",
    guidance: "Ask for fewer.",
  });
  // A quark's own copy of the kit marks its coded failures the same way.
  const fromAnotherCopy = Object.assign(new Error("Refused"), {
    code: "REFUSED",
    [Symbol.for("matter.coded-failure")]: "quark",
  });
  expect(failureOf(fromAnotherCopy)).toEqual({ message: "Refused", code: "REFUSED" });
  // A database's error is unexpected, whatever code it carries.
  const raw = Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
  expect(failureOf(raw)).toEqual({ message: "database is locked" });
  expect(isCodedFailure(failureError(failureOf(raw)))).toBe(false);
});

test("a failure from another process is raised again as Matter's, still coded, with its words and detail", () => {
  const raised = failureError({
    code: "QUARK_CHANGED",
    message: "Notes changed",
    guidance: "Look again.",
    agentGuidance: "Read it again first.",
    // A key the envelope owns stays out of the detail.
    detail: { quark: "notes", code: "OTHER", message: "not this" },
  });
  expect([isMatterFailure(raised), isCodedFailure(raised)]).toEqual([true, true]);
  expect(raised).toMatchObject({
    code: "QUARK_CHANGED",
    message: "Notes changed",
    guidance: "Look again.",
    agentGuidance: "Read it again first.",
    detail: { quark: "notes" },
  });
  expect(failureOf(raised)).toEqual({
    code: "QUARK_CHANGED",
    message: "Notes changed",
    guidance: "Look again.",
    agentGuidance: "Read it again first.",
    detail: { quark: "notes" },
  });
  // One without a code was never coded: a plain error, as it was thrown.
  expect(isCodedFailure(failureError({ message: "It broke" }))).toBe(false);
});

test("a refusal a tool raises again is Matter's, still coded, with its note and report as detail", () => {
  const raised = refusal({
    ok: false,
    code: "DECLINED",
    message: "You declined",
    guidance: "Ask again if you meant to.",
    userNote: "not now",
    report: "card closed",
  });
  expect([isMatterFailure(raised), isCodedFailure(raised)]).toEqual([true, true]);
  expect(failureOf(raised)).toEqual({
    code: "DECLINED",
    message: "You declined",
    guidance: "Ask again if you meant to.",
    detail: { userNote: "not now", report: "card closed" },
  });
});

class InputRefused extends matterFailure<InputRefused>()("INVALID_INPUT", {
  message: "That input doesn't fit.",
}) {}
class Full extends CodedError<Full>()("BOARD_FULL", { message: "The board is full." }) {}
class Elsewhere extends matterFailure<Elsewhere>()("NOT_IN_MATTER", {
  message: "This needs Matter.",
  guidance: "Open the quark in Matter for this.",
}) {}

const board = { manifest: { id: "board", title: "Board" } } as InstalledQuark;

test("a failure of Matter's out of a handler may have run; the quark's own and a refusal stay unmarked", () => {
  const out = (error: unknown) => ranInHandler(failureOf(error), Cause.fail(error));
  expect(out(new InputRefused()).detail).toMatchObject({ mayHaveRun: true });
  expect(out(new Full()).detail).toBeUndefined();
  expect(failureOf(new InputRefused()).detail).toBeUndefined();
});

test("a handler that met a provider between runs may have run: its failure never says not now", () => {
  const met = notRunningNow(board);
  const out = ranInHandler(failureOf(met), Cause.fail(met)).detail as Record<string, unknown>;
  expect(out.mayHaveRun).toBe(true);
  expect("notNow" in out).toBe(false);
});

test("a failed start's code stays data as its refusal crosses again: nothing wraps it, logs it or dies of it", async () => {
  const quark = {
    status: "failed",
    manifest: {
      id: "notes",
      title: "Notes",
      operations: [{ name: "matter_notes_list" }],
      permissions: [{ id: "send", title: "Send mail" }],
    },
  } as never;
  const refused = notRunning(
    quark,
    "12:00 it threw",
    {
      kind: "failed",
      cause: { code: "KEYRING_LOCKED", message: "The keyring is locked" },
    } as never,
    false,
  );
  const arrived = failureError(failureOf(refused));
  expect(arrived.cause).toBeUndefined();
  const logged: string[] = [];
  const sent = await Effect.runPromise(
    expectedFailure(Cause.fail(arrived), "shell.run").pipe(
      Effect.provide(
        Logger.layer([Logger.make(({ message }) => void logged.push(String(message)))]),
      ),
    ),
  );
  expect(sent).toEqual({
    code: "QUARK_NOT_RUNNING",
    message: "Notes isn't running: The keyring is locked",
    detail: { quark: "notes", status: "failed", log: "12:00 it threw", cause: "KEYRING_LOCKED" },
  });
  const again = failureError(sent as never);
  expect(again.cause).toBeUndefined();
  const scope = Effect.runSync(Scope.make());
  const { answer, call } = Effect.runSync(
    doorCalls<never>((why) => void logged.push(why)).pipe(Scope.provide(scope)),
  );
  answer("matter.person.save", () => Effect.fail(again as never));
  expect(await call("matter.person.save", {})).toEqual({
    matterFailure: true,
    code: "QUARK_NOT_RUNNING",
    message: "Notes isn't running: The keyring is locked",
  });
  await Effect.runPromise(Scope.close(scope, Exit.void));
  expect(logged).toEqual([]);
});

test("problemOf keeps code, message, and guidance for IPC, coded, and plain failures, and normalizes everything else", () => {
  expect(
    problemOf({
      [IPC_FAILURE]: true,
      code: "ON_THE_COMPUTER",
      message: "Only spark's own window can save a file there.",
      guidance: "Save it at spark.",
    }),
  ).toEqual({
    code: "ON_THE_COMPUTER",
    message: "Only spark's own window can save a file there.",
    guidance: "Save it at spark.",
  });
  expect(problemOf(new Elsewhere())).toMatchObject({
    code: "NOT_IN_MATTER",
    message: "This needs Matter.",
    guidance: "Open the quark in Matter for this.",
  });
  expect(
    problemOf({ code: "CHOOSER_UNAVAILABLE", message: "No chooser.", guidance: "Type it." }),
  ).toEqual({
    code: "CHOOSER_UNAVAILABLE",
    message: "No chooser.",
    guidance: "Type it.",
  });
  expect(problemOf({ message: "No chooser.", code: 7 })).toEqual({ message: "No chooser." });
  expect(problemOf(new Error("The chooser closed."))).toEqual({ message: "The chooser closed." });
  expect(problemOf("The folder is gone.")).toEqual({ message: "The folder is gone." });
  for (const given of [{ code: "X" }, {}, undefined, null, 42])
    expect(problemOf(given)).toEqual({ message: "That didn't work." });
});
