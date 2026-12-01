import { expect, test } from "vitest";
import { type SessionView, sessionShown } from "../src/agent/view.ts";

const live: SessionView = {
  engine: "codex",
  auth: { state: "signedIn", label: "ChatGPT" },
  connection: { state: "ready" },
  options: [],
  running: false,
  queued: [],
  approvals: [],
  questions: [],
  commands: [],
};

test("an engine just chosen shows connecting at once, while the switch closes the one before", () => {
  expect(sessionShown(live, "claude")).toMatchObject({
    engine: "claude",
    connection: { state: "connecting" },
  });
  expect(sessionShown(null, "claude")).toMatchObject({ connection: { state: "connecting" } });
  // Once the switch is in place, or with none under way, the conversation shows as it is.
  expect(sessionShown(live, "codex")).toBe(live);
  expect(sessionShown(live, undefined)).toBe(live);
});
