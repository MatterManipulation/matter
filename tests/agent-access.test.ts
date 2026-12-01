import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { agentOn } from "./agent-on.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  delete process.env.FAKE_AGENT_LOG;
});

test("an agent Matter can't see asks before each change, and so does its own before it has a session or a choice", async () => {
  const home = await tempFolder("agent-access");
  process.env.FAKE_AGENT_LOG = join(home, "sent.jsonl");
  const agent = await agentOn({ home });
  cleanups.push(() => agent.close());
  expect(agent.accessOf("matter")).toBe("asks");
  expect(agent.accessOf({ installation: "i".repeat(32), key: "k" })).toBe("asks");
});
