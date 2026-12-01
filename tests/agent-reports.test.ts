import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { agentLogFile } from "../src/quark-host/quark-log.ts";
import type { Problem } from "../src/sdk/errors.ts";
import { agentOn, type TestAgent } from "./agent-on.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const name of [
    "FAKE_AGENT_LOG",
    "FAKE_AGENT_DIES",
    "FAKE_AGENT_WRITES",
    "FAKE_AGENT_FAILS",
    "FAKE_AGENT_THROWS",
  ])
    delete process.env[name];
});

test("a report of Matter's reaches its agent even when the agent process ends before writing it", async () => {
  const home = await tempFolder("agent-reports");
  const log = join(home, "sent.jsonl");
  process.env.FAKE_AGENT_LOG = log;
  const agent = await agentOn({ home });
  cleanups.push(() => agent.close());
  const ended: (Problem | undefined)[] = [];
  agent.subscribe((event) => {
    if (event.type === "ended") ended.push(event.problem);
  });
  const reports = async () =>
    (await readFile(log, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { type: string; id?: string })
      .filter((message) => message.type === "matter")
      .map((message) => message.id);

  // The first agent process ends before writing it.
  process.env.FAKE_AGENT_DIES = "1";
  await agent.tell({ id: "matter:t-1", text: "Matter: task t-1 finished." });
  await expect.poll(() => ended.length, { timeout: 15_000 }).toBe(1);

  // The next one gets it again, writes it, and the one after doesn't get it.
  delete process.env.FAKE_AGENT_DIES;
  process.env.FAKE_AGENT_WRITES = "1";
  await agent.request({ type: "open" });
  await expect.poll(reports, { timeout: 15_000 }).toEqual(["matter:t-1", "matter:t-1"]);
  await agent.restart();
  await agent.request({ type: "open" });
  await expect
    .poll(async () => (await readFile(log, "utf8")).split("\n").filter(Boolean).length, {
      timeout: 15_000,
    })
    .toBeGreaterThanOrEqual(5);
  expect(await reports()).toEqual(["matter:t-1", "matter:t-1"]);
});

test("choosing an engine answers where the pick went without replaying kept reports", async () => {
  const home = await tempFolder("agent-chosen");
  const log = join(home, "sent.jsonl");
  process.env.FAKE_AGENT_LOG = log;
  const agent = await agentOn({ home });
  cleanups.push(() => agent.close());
  const sent = async () =>
    (await readFile(log, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { type: string; id?: string })
      // A choice is asked under an ID of its own, which the test doesn't know.
      .map((message) =>
        message.id && message.type !== "choose" ? `${message.type} ${message.id}` : message.type,
      );
  await agent.tell({ id: "matter:t-1", text: "Matter: task t-1 finished." });
  // Answered as the agent answers: where the pick went.
  expect(await agent.request({ type: "choose", engine: "codex" })).toEqual({
    ok: true,
    picked: "applied",
  });
  await expect.poll(sent, { timeout: 15_000 }).toContain("choose");
  const messages = await sent();
  expect(messages.slice(messages.indexOf("choose"))).toEqual(["choose"]);
});

test("live tasks-working conversations reach the agent process and replay across a restart", async () => {
  const home = await tempFolder("agent-tasks-working");
  const log = join(home, "sent.jsonl");
  process.env.FAKE_AGENT_LOG = log;
  const agent = await agentOn({ home });
  cleanups.push(() => agent.close());
  const readWorking = async () =>
    (await readFile(log, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { type: string; conversations?: unknown[] })
      .filter((message) => message.type === "tasks-working")
      .map((message) => message.conversations);

  const conv = { kind: "quark" as const, installation: "inst-a", key: "t1", record: "rec-1" };
  await agent.request({ type: "open" });
  await agent.run(agent.service.tasksWorking([conv]));
  await expect.poll(readWorking, { timeout: 15_000 }).toEqual([[conv]]);

  // Restarting the agent process replays the still-running tasks to the next process.
  await agent.restart();
  await agent.request({ type: "open" });
  await expect.poll(readWorking, { timeout: 15_000 }).toEqual([[conv], [conv]]);

  // Clearing removes them so a later restart replays nothing.
  await agent.run(agent.service.tasksWorking([]));
  await expect.poll(readWorking, { timeout: 15_000 }).toEqual([[conv], [conv], []]);
  await agent.restart();
  await agent.request({ type: "open" });
  await expect
    .poll(
      async () =>
        (await readFile(log, "utf8"))
          .split("\n")
          .filter(Boolean)
          .filter((line) => (JSON.parse(line) as { type: string }).type === "open").length,
      { timeout: 15_000 },
    )
    .toBe(3);
  expect(await readWorking()).toEqual([[conv], [conv], []]);
});

/** The person's message in Matter's agent's conversation, as its window sends it. */
const send = (agent: TestAgent, text: string) =>
  agent.toConversation(
    { kind: "matter" },
    { kind: "window", request: { op: "send", id: `m-${text}`, text } },
  );

test("a message is taken once the agent process says it is kept; one it ends before that isn't", async () => {
  const home = await tempFolder("agent-sends");
  process.env.FAKE_AGENT_LOG = join(home, "sent.jsonl");
  const agent = await agentOn({ home });
  cleanups.push(() => agent.close());
  await expect(send(agent, "hello")).resolves.toBeUndefined();
  // The next agent process ends before it says.
  process.env.FAKE_AGENT_DIES = "1";
  await agent.restart();
  await expect(send(agent, "and this")).rejects.toMatchObject({ code: "AGENT_ENDED" });
});

test("an agent that couldn't start says why in the person's words, and the window hears that, not how it ended", async () => {
  const home = await tempFolder("agent-fails");
  process.env.FAKE_AGENT_LOG = join(home, "sent.jsonl");
  const why = "Matter's agent settings can't be read. Fix or remove them.";
  process.env.FAKE_AGENT_FAILS = why;
  const agent = await agentOn({ home });
  cleanups.push(() => agent.close());
  const ended: (Problem | undefined)[] = [];
  agent.subscribe((event) => {
    if (event.type === "ended") ended.push(event.problem);
  });
  await agent.request({ type: "open" });
  await expect
    .poll(() => ended, { timeout: 15_000 })
    .toEqual([{ code: "AGENT_SETTINGS_UNREADABLE", message: why }]);
});

test("an agent process that fails with nothing to catch it leaves why in the agent's log, and the window hears it stopped", async () => {
  for (const reporting of ["reported", "unreported"]) {
    const home = await tempFolder("agent-throws");
    process.env.FAKE_AGENT_LOG = join(home, "sent.jsonl");
    process.env.FAKE_AGENT_THROWS = reporting;
    const agent = await agentOn({ home });
    cleanups.push(() => agent.close());
    const ended: (Problem | undefined)[] = [];
    agent.subscribe((event) => {
      if (event.type === "ended") ended.push(event.problem);
    });
    await expect(send(agent, "hello")).rejects.toMatchObject({ code: "AGENT_ENDED" });
    await expect.poll(() => ended.length, { timeout: 15_000 }).toBe(1);
    const log = () => readFile(agentLogFile(home), "utf8").catch(() => "");
    // Its log keeps what failed and where, whether or not the process could say so.
    await expect
      .poll(log, { timeout: 15_000 })
      .toContain("The conversation's record broke: entries is undefined");
    expect(await log()).toMatch(/fake-agent\.mjs:\d+/);
    // The window hears only that it stopped: what it threw is the log's.
    expect(ended).toEqual([undefined]);
  }
});
