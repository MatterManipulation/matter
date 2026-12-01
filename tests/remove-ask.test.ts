import { expect, test } from "vitest";
import { removeAsk } from "../src/contract/computers.ts";

test("Remove promises no stop: where that computer answers they are asked to stop first, elsewhere they may keep working", () => {
  const base = "Mac's windows close. Adding Mac again needs approval on Mac.";
  expect(removeAsk("Mac", "link").line).toBe(base);
  expect(removeAsk("Mac", "link", 2, "answers").line).toBe(
    `${base} 2 subagents this computer started work there, and are asked to stop first.`,
  );
  // Asked, not promised: Mac can go away between the question and the yes.
  expect(removeAsk("Mac", "link", 1, "answers").line).toBe(
    `${base} 1 subagent this computer started works there, and is asked to stop first.`,
  );
  expect(removeAsk("Mac", "link", 1, "away").line).toBe(
    `${base} 1 subagent this computer started works there; Mac isn't connected, so it may keep working there.`,
  );
  expect(removeAsk("Mac", "link", 3).line).toBe(
    `${base} 3 subagents this computer started work there: they stop first if Mac answers, else they may keep working there.`,
  );
});
