import { join } from "node:path";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { startTime } from "../src/home/processes.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { agentOn, crash, ownedWorker, sentTo } from "./agent-on.ts";
import { tempFolder } from "./temp-folder.ts";

// The system never confirms that what the agent process ran has exited. No
// signal is sent here: each test ends its own worker itself.
vi.mock("../src/agent/process-tree.ts", async (original) => ({
  ...(await original<typeof import("../src/agent/process-tree.ts")>()),
  endRecorded: async () => {
    throw matterFailureOf({
      code: "PROCESS_STOP_FAILED",
      message: "Couldn't verify engine process 7 exited.",
    });
  },
}));

afterEach(() => {
  for (const name of ["FAKE_AGENT_LOG", "FAKE_AGENT_DIES", "FAKE_AGENT_OWNS", "FAKE_AGENT_OWNER"])
    delete process.env[name];
});

const HELD = { code: "PROCESS_STOP_FAILED", guidance: "Restart Matter." };

/** Matter's agent on the fake agent process, which runs a worker of this
 * test's for inst-a's agent, recorded by the time this answers. */
async function agentRunningWorker(name: string) {
  const home = await tempFolder(name);
  const { pid, records, recorded, opened } = await ownedWorker(home);
  process.env.FAKE_AGENT_OWNER = JSON.stringify({ installation: "inst-a", key: "builder" });
  // It ends, as a crash would, on Matter's first message to its conversation.
  process.env.FAKE_AGENT_DIES = "1";
  const log = join(home, "sent.jsonl");
  process.env.FAKE_AGENT_LOG = log;
  const agent = await agentOn({ home });
  onTestFinished(() => agent.close());
  await opened(agent);
  const crashes = async () => {
    await crash(agent);
    delete process.env.FAKE_AGENT_DIES;
  };
  const starts = async () => (await sentTo(log)).filter(({ type }) => type === "start").length;
  return { agent, pid, records, recorded, crashes, starts };
}

test("an agent process whose programs can't be verified gone is not replaced, their records stay, and their quark's stop fails", async () => {
  const { agent, pid, records, recorded, crashes, starts } = await agentRunningWorker("agent-held");
  await crashes();
  expect(await agent.request({ type: "open" })).toMatchObject({ ok: false, problem: HELD });
  // The next Matter ends what this one couldn't verify, if it is still that
  // process: its record is kept.
  expect(await recorded()).toEqual([pid]);
  expect(await records()).toEqual([{ pid, started: await startTime(pid), ends: "group" }]);
  expect(await starts()).toBe(1);
  // The quark whose agent ran it hasn't verifiably stopped; another has.
  await expect(agent.closeQuarkAgents("inst-a")).rejects.toMatchObject(HELD);
  await expect(agent.closeQuarkAgents("inst-b")).resolves.toBeUndefined();
});

test("a quark's stop that couldn't verify its agent's programs gone holds the next agent process too", async () => {
  const { agent, pid, recorded, crashes, starts } = await agentRunningWorker("agent-held-stop");
  // One of the quark's agents is in a turn.
  const owner = {
    installation: "inst-a",
    key: "builder",
    quark: { id: "projects", title: "Projects" },
  };
  await agent.quarkAgent(owner, {
    op: "get",
    descriptor: { name: "Builder", engine: "claude", folder: "/work" },
    token: "token-a",
  });
  await agent.quarkAgent(owner, {
    op: "send",
    message: { id: "m-1", text: "Go", from: { kind: "quark" } },
  });
  await expect.poll(() => agent.quarkAgentsWorking()).toHaveLength(1);
  await expect(agent.closeQuarkAgents("inst-a")).rejects.toMatchObject(HELD);
  // Its agents closed all the same: none reads as working.
  expect(agent.quarkAgentsWorking()).toEqual([]);
  expect(await recorded()).toContain(pid);
  await crashes();
  expect(await agent.request({ type: "open" })).toMatchObject({ ok: false, problem: HELD });
  expect(await starts()).toBe(1);
});
