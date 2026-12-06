import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import { expect, test } from "vitest";
import { replyOf } from "../src/agent/agent-replies.ts";
import { AgentGone } from "../src/agent/conversation-failures.ts";
import { EngineRefused } from "../src/agent/drivers/engine.ts";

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
