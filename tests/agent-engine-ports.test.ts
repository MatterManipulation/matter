// A server an engine runs is Matter's own port for the life the agent process
// says it has: held in main as it starts listening, let go as the process ends.
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { agentOn } from "./agent-on.ts";
import { tempFolder } from "./temp-folder.ts";

afterEach(() => {
  for (const name of ["FAKE_AGENT_LOG", "FAKE_AGENT_DIES", "FAKE_AGENT_LISTENS"])
    delete process.env[name];
});

test("an engine's server port is held while the agent process says it listens, and let go as it ends", async () => {
  const home = await tempFolder("agent-engine-ports");
  process.env.FAKE_AGENT_LOG = join(home, "sent.jsonl");
  process.env.FAKE_AGENT_LISTENS = "41234";
  // It ends, as a crash would, on Matter's first message to its conversation.
  process.env.FAKE_AGENT_DIES = "1";
  const held = new Set<number>();
  const agent = await agentOn({ home, held });
  try {
    await agent.request({ type: "open" });
    await expect.poll(() => [...held], { timeout: 10_000 }).toEqual([41234]);
    const ended = new Promise((resolve) =>
      agent.subscribe((event) => event.type === "ended" && resolve(event)),
    );
    void agent.tell({ id: "matter:t-1", text: "Matter: task t-1 finished." });
    await ended;
    expect([...held]).toEqual([]);
  } finally {
    await agent.close();
  }
});
