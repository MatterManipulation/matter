import { expect, test } from "vitest";
import { isCodedFailure, isMatterFailure, matterFailureOf } from "../src/sdk/coded-error.ts";
import { failureError, failureOf, refusal } from "../src/sdk/errors.ts";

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
