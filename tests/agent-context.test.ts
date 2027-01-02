import { expect, test } from "vitest";
import { announcedOn } from "../src/agent/agent-context.ts";

test("an OpenCode conversation taken up again hears how the quarks' tools it remembers are called now; no other engine's does", () => {
  const [said, ...others] = (["opencode", "claude", "codex", "pi", "antigravity"] as const).map(
    announcedOn,
  );
  expect(new Set(others).size).toBe(1);
  expect(said?.replace(others[0] ?? "", "")).toBe(
    "\n\nThe quarks' tools are no longer among yours: what was `matter_<quark>_<operation>` is now `matter_quark_call` with that quark and operation.",
  );
});
