import { execFileSync, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { startTime } from "../src/home/processes.ts";
import { groupLeader, groupOf } from "../src/process-group.ts";
import { agentOn } from "./agent-on.ts";
import { pidOf } from "./pids.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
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
/** Well inside the two seconds a process still running gets once asked to end. */
const PROMPTLY_MS = 1_000;

async function newAgent(home: string) {
  process.env.FAKE_AGENT_LOG = join(home, "sent.jsonl");
  const agent = await agentOn({ home });
  cleanups.push(() => agent.close());
  return agent;
}

/** An agent whose process says it runs a worker that ignores SIGTERM, as an
 * engine's can, and never ends it; the worker ends when its input does. */
async function agentWithWorker(name: string) {
  const home = await tempFolder(name);
  const worker = spawn(
    process.execPath,
    [
      "-e",
      'process.on("SIGTERM", () => {}); process.stdin.on("end", () => process.exit()).resume(); process.stdout.write("ready")',
    ],
    { ...groupLeader, stdio: ["pipe", "pipe", "ignore"] },
  );
  const group = groupOf(worker);
  cleanups.push(() => group.kill());
  await new Promise((ready) => worker.stdout.once("data", ready));
  const pid = pidOf(worker);
  process.env.FAKE_AGENT_OWNS = JSON.stringify({ pid, started: await startTime(pid) });
  const agent = await newAgent(home);
  await agent.request({ type: "open" });
  const recorded = async () =>
    (JSON.parse(await readFile(join(home, "processes.json"), "utf8")) as { pid: number }[]).map(
      (record) => record.pid,
    );
  await expect.poll(recorded, { timeout: 10_000 }).toContain(pid);
  return { agent, worker };
}

// Windows ends a recorded process outright; it has no SIGTERM to ignore.
test.skipIf(process.platform === "win32")(
  "quitting the agent returns once what it ran has ended",
  async () => {
    const { agent, worker } = await agentWithWorker("agent-quit");
    await agent.close();
    expect(ended(pidOf(worker))).toBe(true);
  },
);

test.skipIf(process.platform === "win32")(
  "quitting after the agent process crashed returns once what it ran has ended",
  async () => {
    process.env.FAKE_AGENT_DIES = "1";
    const { agent, worker } = await agentWithWorker("agent-crash-quit");
    const crashed = new Promise((resolve) =>
      agent.subscribe((event) => event.type === "ended" && resolve(event)),
    );
    void agent.tell({ id: "matter:t-1", text: "Matter: task t-1 finished." });
    await crashed;
    await agent.close();
    expect(ended(pidOf(worker))).toBe(true);
  },
);

test.skipIf(process.platform === "win32")(
  "the agent process after a crash starts once what the last one ran has ended",
  async () => {
    process.env.FAKE_AGENT_DIES = "1";
    const { agent, worker } = await agentWithWorker("agent-crash-next");
    const crashed = new Promise((resolve) =>
      agent.subscribe((event) => event.type === "ended" && resolve(event)),
    );
    void agent.tell({ id: "matter:t-1", text: "Matter: task t-1 finished." });
    await crashed;
    // The next one lives, and runs nothing of its own.
    delete process.env.FAKE_AGENT_DIES;
    delete process.env.FAKE_AGENT_OWNS;
    // The worker ignores being asked to end, so it runs for its whole grace.
    await agent.request({ type: "open" });
    expect(ended(pidOf(worker))).toBe(true);
  },
);

test("quitting an agent that left nothing running returns at once", async () => {
  const agent = await newAgent(await tempFolder("agent-quit-clean"));
  await agent.request({ type: "open" });
  const asked = Date.now();
  await agent.close();
  expect(Date.now() - asked).toBeLessThan(PROMPTLY_MS);
});

test.skipIf(process.platform === "win32")(
  "quitting an agent whose worker has already ended returns at once",
  async () => {
    const { agent, worker } = await agentWithWorker("agent-quit-ended");
    const exited = new Promise((resolve) => worker.once("exit", resolve));
    worker.stdin.end();
    await exited;
    const asked = Date.now();
    await agent.close();
    expect(Date.now() - asked).toBeLessThan(PROMPTLY_MS);
  },
);
