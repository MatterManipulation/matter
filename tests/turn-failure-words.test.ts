import { expect, test } from "vitest";
import { failedTurn } from "../src/agent/drivers/codex-items.ts";
import { toolsRefused, turnFailure } from "../src/agent/engine-failures.ts";

test("a Codex failure whose code Matter doesn't name says Codex's own words", () => {
  const end = failedTurn({
    message: "The model gpt-6.1-sol is not available on your plan right now.",
    codexErrorInfo: "other",
  } as never);
  expect(end.outcome === "failed" && turnFailure("codex", end)).toBe(
    "Codex couldn't finish this turn: The model gpt-6.1-sol is not available on your plan right now.",
  );
  // One that names a cause Matter knows says it in Matter's words.
  const limited = failedTurn({ message: "Limit.", codexErrorInfo: "usageLimitExceeded" } as never);
  expect(limited.outcome === "failed" && turnFailure("codex", limited)).toBe(
    "Codex's usage limit is reached",
  );
});

test("a model OpenAI doesn't offer a ChatGPT account says so in plain words, and its answer goes to the report", () => {
  // As Codex passes OpenAI's answer on: whole, with no code of its own for it.
  const answer = `{"detail":"The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account."}`;
  const end = failedTurn({ message: answer, codexErrorInfo: "other" } as never);
  expect(end.outcome === "failed" && turnFailure("codex", end)).toBe(
    "This model isn't offered for your account. Choose another model",
  );
  expect(end).toMatchObject({ report: `${answer}\n"other"` });
  expect(end).not.toHaveProperty("said");
});

test("tools an engine refused whole say whose tool did it and what the person can do", () => {
  const refused = (tool?: { name: string; ours: boolean }) =>
    turnFailure("antigravity", { cause: "toolsRefused", ...(tool ? { tool } : {}) });
  expect(refused({ name: "board_move", ours: true })).toBe(
    "Antigravity refused its tools because the tool board_move has a pattern in its input that Antigravity can't read. Turn off the quark that tool belongs to in Settings → Quarks, or choose another agent.",
  );
  // One of Matter's own: nothing for the person to turn off.
  expect(refused({ name: "matter_marketplaces", ours: true })).toBe(
    "Antigravity refused its tools because the tool matter_marketplaces has a pattern in its input that Antigravity can't read. Choose another agent for this conversation.",
  );
  // Another MCP server's, which Antigravity loads from its own settings.
  expect(refused({ name: "mcp_github_search", ours: false })).toContain(
    "Remove that MCP server from Antigravity's own settings, or choose another agent.",
  );
  expect(refused()).toContain("because one of them has a pattern");
  expect(toolsRefused("antigravity", { name: "board_move", ours: true })).toMatchObject({
    code: "ENGINE_TOOLS_REFUSED",
    tool: "board_move",
  });
});
