import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import { expect, test, vi } from "vitest";
import { logUnanswered, replyOf } from "../src/agent/agent-replies.ts";
import { log } from "../src/agent/agent-wire.ts";
import { AgentGone } from "../src/agent/conversation-failures.ts";
import { EngineRefused } from "../src/agent/drivers/engine.ts";
import { isAnswered, isCancellable, requestId } from "../src/agent/protocol.ts";
import { OptionsNeedSetup } from "../src/agent/service-failures.ts";
import { GenerateLimited } from "../src/sdk/failures.ts";

test("the process replies with typed engine and conversation failures, preserving their guidance", () => {
  const error = new EngineRefused({
    message: "Not accepted",
    guidance: "Choose again",
    detail: { report: "Native detail" },
  });
  expect(replyOf(Exit.fail(error))).toEqual({
    ok: false,
    problem: {
      code: "ENGINE_REFUSED",
      message: "Not accepted",
      guidance: "Choose again",
      report: "Native detail",
      detail: { report: "Native detail" },
    },
  });
  expect(replyOf(Exit.fail(new AgentGone({})))).toMatchObject({
    ok: false,
    problem: { code: "AGENT_GONE" },
  });
  expect(replyOf(Exit.succeed({ selected: "claude" }))).toEqual({
    ok: true,
    value: { selected: "claude" },
  });
  expect(replyOf(Exit.void)).toEqual({ ok: true });
});

test("a defect mixed with a typed refusal remains an unexpected failure at the process edge", () => {
  const error = new EngineRefused({ message: "Not accepted" });
  const exit = Exit.failCause(Cause.combine(Cause.fail(error), Cause.die(new Error("A bug"))));
  const reply = replyOf(exit);
  expect(reply.ok).toBe(false);
  if (!reply.ok) expect(reply.problem.code).toBeUndefined();
  const died = replyOf(Exit.die(error));
  expect(died.ok).toBe(false);
  if (!died.ok) expect(died.problem.code).toBeUndefined();
});

test("a quick answer keeps its structured reset at the process edge", () => {
  expect(replyOf(Exit.fail(new GenerateLimited({ resetsAt: 42 })))).toMatchObject({
    ok: false,
    problem: { code: "GENERATE_LIMITED", detail: { resetsAt: 42 } },
  });
});

test("repeated setup requests log a coded refusal; only a defect logs as unexpected", () => {
  const lines: string[] = [];
  const writing = vi.spyOn(log, "write").mockImplementation((text, detail) => {
    lines.push(`${text}: ${detail ?? ""}`);
  });
  try {
    const failure = new OptionsNeedSetup({
      words: "Pi isn't signed in.",
      needs: "signIn",
      cause: undefined,
    });
    logUnanswered(Exit.fail(failure));
    logUnanswered(Exit.fail(failure));
    expect(lines).toHaveLength(2);
    expect(lines.every((line) => line.startsWith("ENGINE_OPTIONS_NEED_SETUP:"))).toBe(true);
    expect(lines.join("\n")).not.toContain("Unexpected failure");
    logUnanswered(Exit.failCause(Cause.combine(Cause.fail(failure), Cause.die("A bug"))));
    expect(lines.at(-1)).toContain("Unexpected failure");
  } finally {
    writing.mockRestore();
  }
});

test("a discovery check is answered under its request ID, including a setup refusal", () => {
  const request = { type: "discover-options", engine: "pi" } as const;
  expect(isAnswered(request)).toBe(true);
  expect(requestId({ ...request, id: "check-pi" })).toBe("check-pi");
  expect(
    replyOf(
      Exit.fail(new OptionsNeedSetup({ words: "Sign in", needs: "signIn", cause: undefined })),
    ),
  ).toMatchObject({
    ok: false,
    problem: { code: "ENGINE_OPTIONS_NEED_SETUP" },
  });
  expect(requestId({ type: "cancel", id: "generation" })).toBeUndefined();
});

test("a quick answer and a subagent wait are cancelled with their request; work a conversation was given isn't", () => {
  const to = { kind: "matter" } as const;
  const subagent = (tool: "wait" | "send") =>
    isCancellable({
      type: "conversation",
      id: "c1",
      to,
      item: { kind: "subagent", call: { tool, input: {} } },
    });
  expect(subagent("wait")).toBe(true);
  expect(subagent("send")).toBe(false);
  expect(isCancellable({ type: "conversation", id: "c1", to, item: { kind: "turn-now" } })).toBe(
    false,
  );
  expect(
    isCancellable({
      type: "generate",
      id: "g1",
      installation: "i",
      title: "Code",
      request: {} as never,
    }),
  ).toBe(true);
});
