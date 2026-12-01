import { expect, test } from "vitest";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { failureAccount, problemLine, problemOf } from "../src/sdk/errors.ts";
import { codedResult } from "../src/sdk/mcp-results.ts";

const resultOf = (error: unknown) => JSON.parse(codedResult(error)?.content[0]?.text ?? "");

test("an agent reads its own next step as its guidance, and the person's where it has none", () => {
  const both = matterFailureOf({
    code: "GIT_UNAVAILABLE",
    message: "Git is not installed",
    guidance: "Ask Matter to set it up",
    agentGuidance: "Install Git with xcode-select --install, then try again.",
  });
  expect(resultOf(both)).toMatchObject({
    ok: false,
    code: "GIT_UNAVAILABLE",
    guidance: both.agentGuidance,
  });
  const theirs = matterFailureOf({
    code: "GIT_NETWORK",
    message: "The host can't be reached",
    guidance: "Check your connection, then try again.",
  });
  expect(resultOf(theirs).guidance).toBe(theirs.guidance);
});

test("a failure's account for the log and agents holds its code, the agent's step and what the tools said", () => {
  const error = matterFailureOf({
    code: "GIT_UNAVAILABLE",
    message: "Git is not installed",
    guidance: "Ask Matter to set it up",
    agentGuidance: "No git on the PATH Matter runs with.",
    detail: { report: "spawn git ENOENT" },
  });
  const account = failureAccount(error).split("\n");
  expect(account).toEqual([
    "GIT_UNAVAILABLE: Git is not installed",
    "No git on the PATH Matter runs with.",
    "spawn git ENOENT",
  ]);
  // Without an agent's step, the person's; anything thrown, its message.
  expect(failureAccount(matterFailureOf({ code: "X", message: "x", guidance: "Try again." }))).toBe(
    "X: x\nTry again.",
  );
  expect(failureAccount(new Error("boom"))).toBe("boom");
});

test("a problem keeps the agent's next step apart from the person's", () => {
  const error = matterFailureOf({
    code: "QUARK_BUILD_FAILED",
    message: "The quark doesn't build",
    agentGuidance: "Fix what the report says",
    detail: { report: "src/index.ts(1,1): error TS1005" },
  });
  expect(problemOf(error)).toEqual({
    code: "QUARK_BUILD_FAILED",
    message: "The quark doesn't build",
    agentGuidance: "Fix what the report says",
    report: "src/index.ts(1,1): error TS1005",
  });
});

test("a problem's message and guidance read as two sentences, with one full stop between them", () => {
  expect(
    problemLine({
      message: "Matter's site couldn't send its quarks",
      guidance: "Try again later.",
    }),
  ).toBe("Matter's site couldn't send its quarks. Try again later.");
  expect(problemLine({ message: "It stopped.", guidance: "Start it again." })).toBe(
    "It stopped. Start it again.",
  );
  expect(problemLine({ message: "Matter's site can't be reached" })).toBe(
    "Matter's site can't be reached",
  );
});
