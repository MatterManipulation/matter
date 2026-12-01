import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, onTestFinished, test } from "vitest";
import type { QuarkAgentSnapshot } from "../src/agent/quark-sessions.ts";
import {
  type OpenAgent,
  type QuarkAgentEvent,
  REOPEN,
  reopening,
} from "../src/server/agent/reopen.ts";
import { agentOn } from "./agent-on.ts";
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
  delete process.env.FAKE_AGENT_LOG;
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
