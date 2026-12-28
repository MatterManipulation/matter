import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, onTestFinished, test } from "vitest";
import type { QuarkAgentSnapshot } from "../src/agent/conversation-news.ts";
import type { Problem } from "../src/sdk/errors.ts";
import {
  type OpenAgent,
  type QuarkAgentEvent,
  REOPEN,
  reopening,
} from "../src/server/agent/reopen.ts";
import { agentOn, type TestAgent } from "./agent-on.ts";
import { tempFolder } from "./temp-folder.ts";

const owner = {
  installation: "inst-a",
  key: "builder",
  quark: { id: "projects", title: "Projects" },
};
const open: OpenAgent = {
  owner,
  request: {
    op: "get",
    descriptor: { name: "Builder", engine: "claude", folder: "/work" },
    token: "t",
  },
};

it.effect(
  "after an agent process ends, its quark agents are opened again at 1 s, 2 s and 4 s of the clock, with jitter, then each stays failed and no fourth try comes",
  () =>
    Effect.gen(function* () {
      const deaths = yield* Queue.unbounded<void>();
      const tries: number[] = [];
      const told: QuarkAgentEvent[] = [];
      const port = {
        open: Effect.succeed(new Map([["inst-a/builder", open]])),
        reopenOne: () =>
          Effect.map(Clock.currentTimeMillis, (now) => {
            tries.push(now);
            return { seq: 0, entries: [] } as unknown as QuarkAgentSnapshot;
          }),
        reopened: () => Effect.void,
        tell: (event: QuarkAgentEvent) => Effect.sync(() => void told.push(event)),
      };
      // The first end: the fiber starts, as the service starts it.
      yield* Effect.forkScoped(
        reopening(port, deaths, (step) => step).pipe(Random.withSeed("agent-reopen")),
      );
      let diedAt = 0;
      for (const [index, base] of [1_000, 2_000, 4_000].entries()) {
        while (tries.length === index) yield* TestClock.adjust(50);
        const waited = (tries[index] ?? 0) - diedAt;
        expect(waited).toBeGreaterThanOrEqual(base);
        expect(waited).toBeLessThanOrEqual(base * 1.5 + 50);
        // The next agent process ends at once, within a quiet minute.
        diedAt = yield* Clock.currentTimeMillis;
        yield* Queue.offer(deaths, undefined);
        yield* TestClock.adjust(1);
      }
      expect(told.filter((event) => event.type === "reopened")).toHaveLength(3);
      expect(told.at(-1)).toMatchObject({
        type: "reopen-failed",
        owner: { installation: "inst-a", key: "builder" },
        problem: { code: "AGENT_REOPEN_FAILED" },
      });
      yield* TestClock.adjust(REOPEN.stableMs * 2);
      expect(tries).toHaveLength(3);
    }),
);

it.effect("an end a quiet minute after the last reopen counts from the first try again", () =>
  Effect.gen(function* () {
    const deaths = yield* Queue.unbounded<void>();
    const tries: number[] = [];
    const port = {
      open: Effect.succeed(new Map([["inst-a/builder", open]])),
      reopenOne: () =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          tries.push(now);
          return {} as QuarkAgentSnapshot;
        }),
      reopened: () => Effect.void,
      tell: () => Effect.void,
    };
    const fiber = yield* Effect.forkScoped(
      reopening(port, deaths, (step) => step).pipe(Random.withSeed("quiet")),
    );
    while (tries.length === 0) yield* TestClock.adjust(50);
    // Quiet for a minute: the fiber has done its work and ended.
    yield* TestClock.adjust(REOPEN.stableMs + 1);
    expect(fiber.pollUnsafe()).toBeDefined();
  }),
);

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const name of [
    "FAKE_AGENT_LOG",
    "FAKE_AGENT_DIES",
    "FAKE_AGENT_LISTENS",
    "FAKE_AGENT_WRITES",
    "FAKE_AGENT_FAILS",
  ])
    delete process.env[name];
});

test("two requests at once start one agent process", async () => {
  const home = await tempFolder("agent-one-start");
  const log = join(home, "sent.jsonl");
  process.env.FAKE_AGENT_LOG = log;
  const agent = await agentOn({ home });
  cleanups.push(() => agent.close());
  await Promise.all([agent.request({ type: "open" }), agent.request({ type: "open" })]);
  const starts = async () =>
    (await readFile(log, "utf8"))
      .split("\n")
      .filter(Boolean)
      .filter((line) => (JSON.parse(line) as { type: string }).type === "start").length;
  await expect.poll(starts).toBe(1);
  // Both reached it: the window's two opens, each sent once.
  const opens = async () =>
    (await readFile(log, "utf8"))
      .split("\n")
      .filter(Boolean)
      .filter((line) => (JSON.parse(line) as { type: string }).type === "open").length;
  await expect.poll(opens).toBe(2);
});

test("the agent process dying fails what waits for it AGENT_ENDED, keeps what it last printed in the log, and leaves the ledger empty", async () => {
  const home = await tempFolder("agent-death");
  process.env.FAKE_AGENT_LOG = join(home, "sent.jsonl");
  // It throws with nothing to catch it on the person's message: Node prints why and it ends.
  process.env.FAKE_AGENT_THROWS = "1";
  onTestFinished(() => {
    delete process.env.FAKE_AGENT_THROWS;
  });
  const agent = await agentOn({ home });
  cleanups.push(() => agent.close());
  await agent.request({ type: "open" });
  const ledger = async () => JSON.parse(await readFile(join(home, "processes.json"), "utf8"));
  expect(await ledger()).toHaveLength(1);
  const ended = new Promise((told) =>
    agent.subscribe((event) => event.type === "ended" && told(event)),
  );
  await expect(
    agent.toConversation(
      { kind: "matter" },
      { kind: "window", request: { op: "send", id: "m-1", text: "hello" } },
    ),
  ).rejects.toMatchObject({ code: "AGENT_ENDED" });
  await ended;
  expect(await ledger()).toEqual([]);
  const logged = await readFile(join(home, "logs", "_agent.log"), "utf8");
  expect(logged).toContain("The agent process ended: it stopped (1)");
  expect(logged).toContain("The conversation's record broke");
});

test("an engine's server port is held while the agent process says it listens, and let go as it ends", async () => {
  const home = await tempFolder("agent-engine-ports");
  process.env.FAKE_AGENT_LOG = join(home, "sent.jsonl");
  process.env.FAKE_AGENT_LISTENS = "41234";
  // It ends, as a crash would, on Matter's first message to its conversation.
  process.env.FAKE_AGENT_DIES = "1";
  const held = new Set<number>();
  const agent = await agentOn({ home, held });
  cleanups.push(() => agent.close());
  await agent.request({ type: "open" });
  await expect.poll(() => [...held], { timeout: 10_000 }).toEqual([41234]);
  const ended = new Promise((resolve) =>
    agent.subscribe((event) => event.type === "ended" && resolve(event)),
  );
  void agent.tell({ id: "matter:t-1", text: "Matter: task t-1 finished." });
  await ended;
  expect([...held]).toEqual([]);
});

test("a quark's close doesn't wait for its agent's subagent wait, which its agents' close answers", async () => {
  const home = await tempFolder("agent-quark-wait");
  const log = join(home, "sent.jsonl");
  process.env.FAKE_AGENT_LOG = log;
  const agent = await agentOn({ home });
  cleanups.push(() => agent.close());
  const to = {
    kind: "quark",
    installation: "inst-a",
    key: "builder",
    record: "r".repeat(32),
  } as const;
  // The fake agent process never answers it: a wait that lasts.
  void agent
    .toConversation(to, { kind: "subagent", call: { tool: "wait", input: {} } })
    .catch(() => {});
  await expect
    .poll(async () => (await readFile(log, "utf8").catch(() => "")).includes('"tool":"wait"'))
    .toBe(true);
  await expect(agent.closeQuarkAgents("inst-a")).resolves.toBeUndefined();
});

test("a subagent wait whose request dropped is cancelled in the agent process, by its own ID", async () => {
  const home = await tempFolder("agent-wait-dropped");
  const log = join(home, "sent.jsonl");
  process.env.FAKE_AGENT_LOG = log;
  const agent = await agentOn({ home });
  cleanups.push(() => agent.close());
  const sent = async () =>
    (await readFile(log, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { type: string; id?: string; item?: unknown });
  const waiting = async () => (await sent()).find((each) => each.type === "conversation");
  const dropped = new AbortController();
  void agent
    .run(
      agent.service.toConversation(
        { kind: "matter" },
        { kind: "subagent", call: { tool: "wait", input: {} } },
      ),
      dropped.signal,
    )
    .catch(() => {});
  await expect.poll(waiting).toBeDefined();
  dropped.abort();
  await expect
    .poll(async () => (await sent()).filter((each) => each.type === "cancel"))
    .toEqual([{ type: "cancel", id: (await waiting())?.id }]);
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
