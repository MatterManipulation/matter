import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, expect, onTestFinished, test } from "vitest";
import { agentOn, crash, ownedWorker } from "./agent-on.ts";
import { tempFolder } from "./temp-folder.ts";

afterEach(() => {
  for (const name of ["FAKE_AGENT_LOG", "FAKE_AGENT_DIES", "FAKE_AGENT_OWNS"])
    delete process.env[name];
});
/** Whether a process has ended: gone, or ended and not yet reaped by this test. */
const ended = (pid: number) => {
  try {
    const state = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
    return state.trim().startsWith("Z");
  } catch {
    // ps finds no such process.
    return true;
  }
};

async function agentWithWorker(name: string) {
  const home = await tempFolder(name);
  const { pid, opened } = await ownedWorker(home);
  process.env.FAKE_AGENT_LOG = join(home, "sent.jsonl");
  const agent = await agentOn({ home });
  onTestFinished(() => agent.close());
  await opened(agent);
  return { agent, pid };
}

// Windows ends a recorded process outright; it has no SIGTERM to ignore.
test.skipIf(process.platform === "win32")(
  "quitting the agent returns once what it ran has ended",
  async () => {
    const { agent, pid } = await agentWithWorker("agent-quit");
    await agent.close();
    expect(ended(pid)).toBe(true);
  },
);

test.skipIf(process.platform === "win32")(
  "the agent process after a crash starts once what the last one ran has ended",
  async () => {
    process.env.FAKE_AGENT_DIES = "1";
    const { agent, pid } = await agentWithWorker("agent-crash-next");
    await crash(agent);
    // The next one lives, and runs nothing of its own.
    delete process.env.FAKE_AGENT_DIES;
    delete process.env.FAKE_AGENT_OWNS;
    // The worker ignores being asked to end, so it runs for its whole grace.
    await agent.request({ type: "open" });
    expect(ended(pid)).toBe(true);
  },
);
