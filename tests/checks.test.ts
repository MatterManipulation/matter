import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { expect, onTestFinished, test } from "vitest";
import type { ConnectorTool } from "../src/contract/integrations.ts";
import { Schedules } from "../src/home/schedules.ts";
import { type AgentTool, AgentTools } from "../src/quark-host/agent-tools.ts";
import { MATTER_AGENT } from "../src/quark-host/callers.ts";
import { HostPorts, OwnAgents } from "../src/quark-host/ports.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { SCRIPT_LIMITS } from "../src/quark-host/script-sandbox.ts";
import { Scripts } from "../src/quark-host/scripts.ts";
import { scriptsLayer } from "../src/quark-host/scripts-layer.ts";
import type { AgentEngine } from "../src/sdk/agents.ts";
import type { JsonValue } from "../src/sdk/json.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { agentSchedules } from "../src/server/agent-schedules.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { Scheduler, SchedulerPorts } from "../src/server/scheduler.ts";
import { unmoved } from "../src/unmoved.ts";
import { confirmationQueue } from "./confirmation-queue.ts";
import { type Answer, agentRequest, testTools } from "./endpoint-on.ts";
import { onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const LIST = "matter_code_list";
const SEND = "matter_code_send";
const SEARCH = "claude/Gmail/search_threads";
const GMAIL: ConnectorTool = { connector: "Gmail", name: "search_threads" };
/** Mail that wasn't there last time. */
const MAIL_SCRIPT = `
  const { threads } = await call("${SEARCH}", { query: "in:inbox" });
  const ids = threads.map(({ id }) => id);
  const fresh = ids.filter((id) => !(last ?? []).includes(id));
  return { remember: ids, ...(fresh.length ? { wake: "Mail: " + fresh.join(", ") } : {}) };`;
const MINUTES = 60_000;
const TEXT = "Pull requests that need me";
/** News is what wasn't there last time. */
const SCRIPT = `
  const { ids } = await call("${LIST}", {});
  const fresh = ids.filter((id) => !(last ?? []).includes(id));
  return { remember: ids, ...(fresh.length ? { wake: "New: " + fresh.join(", ") } : {}) };`;

/** A quark's tools as the test sets them: Code's list, which reads, and its send, which doesn't. */
const codeTool = (name: string, effect: "read" | "write", inputSchema: JsonValue) =>
  ({
    quark: { manifest: { id: "code", title: "Code" } },
    operation: { name, effect, inputSchema, description: "Its words" },
  }) as unknown as AgentTool;

/** Matter's schedule tools over the real scheduler, the real script engine
 * and a quark of the test's, on a home and a clock of their own. */
async function checkBench() {
  const home = await tempFolder("checks");
  const tools = new Map([
    [LIST, codeTool(LIST, "read", { type: "object" })],
    [SEND, codeTool(SEND, "write", { type: "object" })],
  ]);
  /** What Code's list answers now, or how it fails. */
  let ids: () => string[] | Error = () => ["1"];
  let calls = 0;
  /** What the agent was told, as Matter's own words. */
  const told: { text: string; data?: string }[] = [];
  /** Whether what is told reaches the agent. */
  let reaches = true;
  /** Whether the quarks it reads are on. */
  let quarksOn = true;
  const state = { hostStatus: "ready", quarks: [{ manifest: { id: "code", title: "Code" } }] };
  const agentTools = Layer.succeed(AgentTools, {
    tool: (name: string) => Effect.sync(() => tools.get(name) as AgentTool),
    value: () =>
      Effect.suspend(() => {
        calls += 1;
        const now = ids();
        return now instanceof Error ? Effect.fail(now) : Effect.succeed({ ids: now });
      }),
  } as unknown as AgentTools["Service"]);
  /** The accounts' connectors, as their engines list and answer them. */
  const connectors = new Map<string, ConnectorTool[] | Error>([["claude", [GMAIL]]]);
  let mail: () => JsonValue | Error = () => ({ threads: [{ id: "a" }] });
  const called: unknown[] = [];
  /** The engine its agent runs on now. */
  let engine: AgentEngine = "claude";
  const own = Layer.effect(
    OwnAgents,
    Effect.map(OwnAgents, (none) =>
      OwnAgents.of({
        ...none,
        connectorTools: () => {
          if (engine !== "claude" && engine !== "codex") return Effect.succeed({ tools: [] });
          const own = engine;
          const now = connectors.get(engine) ?? [];
          return now instanceof Error
            ? unmoved(() => Promise.reject(now))
            : Effect.succeed({ engine: own, tools: now });
        },
        callConnector: (call) =>
          Effect.suspend(() => {
            called.push(call);
            if (call.engine !== engine) return unmoved(() => Promise.reject(new Error("Moved")));
            const now = mail();
            return now instanceof Error ? unmoved(() => Promise.reject(now)) : Effect.succeed(now);
          }),
      }),
    ),
  ).pipe(Layer.provide(HostPorts.layerNone));
  const queue = confirmationQueue();
  const runtime = ManagedRuntime.make(
    onHome(
      home,
      Layer.mergeAll(Scheduler.layer, scriptsLayer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Schedules.layer,
            agentTools,
            own,
            Layer.effect(
              QuarkStates,
              Effect.map(
                SubscriptionRef.make(state),
                (made) => ({ state: made }) as unknown as QuarkStates["Service"],
              ),
            ),
            Layer.succeed(SchedulerPorts, {
              zone: Effect.succeed("Europe/Brussels"),
              recordOf: () => Effect.succeed(undefined),
              readiness: () => Effect.succeed({ kind: "ready" as const }),
              prepare: () => Effect.void,
              submit: () => Effect.die(new Error("A check sends nothing as the person")),
              tell: (_conversation, { id: _id, ...report }) =>
                Effect.suspend(() => {
                  if (!reaches) return Effect.die(new Error("Not reached"));
                  told.push(report);
                  return Effect.void;
                }),
              quarksReady: () =>
                Effect.sync(() =>
                  quarksOn
                    ? { kind: "ready" as const }
                    : { kind: "skip" as const, reason: "Code is off." },
                ),
              nameOf: () => Effect.succeed(undefined),
              log: () => Effect.void,
            }),
            Layer.succeed(Confirmations, queue.service),
          ),
        ),
      ),
    ).pipe(Layer.provideMerge(TestClock.layer())),
  );
  onTestFinished(() => runtime.dispose());
  await runtime.runPromise(TestClock.setTime(Date.parse("2026-10-26T12:00:00Z")));
  const scheduler = await runtime.runPromise(Scheduler.use(Effect.succeed));
  await runtime.runPromise(Effect.flatMap(Scripts, scheduler.start));
  const answer: Answer<Parameters<typeof agentSchedules>[0]> = (request, signal, turns, asker) =>
    runtime.runPromise(
      agentSchedules(request, {
        ...(turns ? { turns } : {}),
        ...(asker ? { asker } : {}),
        clock: { format: "24h", locale: "en-GB" },
      }),
      { signal },
    );
  const endpoint = testTools(home, { state: state as never, main: { schedules: answer } });
  onTestFinished(() => endpoint.dispose());
  const json = (result: CallToolResult) =>
    JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;
  const call = async (name: string, input: unknown) =>
    json(await endpoint.call(name, input, agentRequest(MATTER_AGENT)));
  return {
    tools,
    told,
    calls: () => calls,
    answers: (next: () => string[] | Error) => {
      ids = next;
    },
    /** A script run once, as matter_script runs it. */
    script: (script: string) =>
      runtime.runPromise(Scripts.use((scripts) => scripts.run(script, null, MATTER_AGENT))),
    connectors,
    called,
    moveTo: (next: AgentEngine) => {
      engine = next;
    },
    mail: (next: () => JsonValue | Error) => {
      mail = next;
    },
    unreachable: () => {
      reaches = false;
    },
    call,
    cards: () => queue.snapshot(),
    /** Sets a check and answers its card, giving what its agent hears. */
    async set(input: object, decision: "confirmed" | "cancelled" = "confirmed") {
      const asked = await call(MATTER_TOOLS.scheduleSet, {
        text: TEXT,
        repeat: { kind: "minutes", every: 10 },
        script: SCRIPT,
        uses: [LIST],
        ...input,
      });
      const [card] = queue.snapshot();
      if (!card) return { answer: asked };
      queue.resolve({ id: card.id, decision });
      const task = asked.task as string;
      await endpoint.tasks.ended(task);
      return { card, answer: json(endpoint.tasks.status(task, MATTER_AGENT)) };
    },
    /** Moves on `minutes`, and lets what came due finish. */
    async pass(minutes: number) {
      await runtime.runPromise(TestClock.adjust(minutes * MINUTES));
      await runtime.runPromise(scheduler.idle);
    },
    turnQuarks: (on: boolean) => {
      quarksOn = on;
    },
    /** The person's switch in Settings, or, `mended`, the write that ends an
     * agent's own restart. */
    turn: (on: boolean, mended?: true) =>
      runtime.runPromise(
        Effect.flatMap(scheduler.views, ([view]) => {
          const draft = { text: TEXT, repeat: { kind: "minutes" as const, every: 10 } };
          return scheduler.update(
            view?.id ?? "",
            { ...draft, on },
            mended && { ...draft, on: !on, mended },
          );
        }),
      ),
    shown: () => runtime.runSync(scheduler.views),
    kept: () => runtime.runPromise(Schedules.use((schedules) => schedules.current)),
  };
}

test("a check wakes its agent only for what is new since it was set, and the person reads no script", async () => {
  const bench = await checkBench();
  const { card, answer } = await bench.set({});
  expect(card).toMatchObject({
    title: `Start “${TEXT}”?`,
    summary:
      "Checks Code every 10 minutes and tells you here when there's something new. It can't change anything.",
    confirmLabel: "Start",
  });
  expect(JSON.stringify(card)).not.toContain("call(");
  // What is there now is its agent's to tell, and wakes nobody later.
  expect(answer).toMatchObject({ name: TEXT, found: "New: 1", next: "2026-10-26T13:10+01:00" });

  await bench.pass(10);
  await bench.pass(10);
  expect(bench.told).toEqual([]);
  // A look that finds nothing still says when it looked, and what the next starts from.
  expect(await bench.call(MATTER_TOOLS.schedules, { id: answer.added })).toMatchObject({
    schedules: [{ checked: "2026-10-26T13:20+01:00", check: { last: ["1"] } }],
  });
  expect(bench.shown()[0]).toMatchObject({ on: true, last: { outcome: "checked" } });

  bench.answers(() => ["1", "2"]);
  await bench.pass(10);
  await bench.pass(10);
  expect(bench.told).toEqual([{ text: `“${TEXT}” found something new.`, data: "New: 2" }]);
  expect(JSON.stringify(bench.shown())).not.toContain("call(");
});

test("news that didn't reach its agent is news again", async () => {
  const bench = await checkBench();
  await bench.set({});
  bench.answers(() => ["1", "2"]);
  bench.unreachable();
  await bench.pass(10);
  expect((await bench.kept())[0]?.check?.last).toEqual(["1"]);
});

test("a check whose tool changed doesn't run: it stops, and its agent is told once and can set it again", async () => {
  const bench = await checkBench();
  const { answer } = await bench.set({});
  // Other words for the same tool stop nothing.
  const reworded = codeTool(LIST, "read", { type: "object", description: "Reworded" });
  bench.tools.set(LIST, {
    ...reworded,
    operation: { ...reworded.operation, description: "Reworded" },
  });
  await bench.pass(10);
  expect(bench.shown()[0]).toMatchObject({ on: true, last: { outcome: "checked" } });

  bench.tools.set(LIST, codeTool(LIST, "read", { type: "object", required: ["mine"] }));
  const before = bench.calls();
  await bench.pass(30);
  expect(bench.calls()).toBe(before);
  expect(bench.shown()[0]).toMatchObject({
    on: false,
    last: { outcome: "stopped", reason: "Stopped: Code changed." },
  });
  expect(bench.told).toHaveLength(1);
  expect(bench.told[0]?.text).toContain(`“${TEXT}” stopped: Code changed.`);
  const { schedules } = await bench.call(MATTER_TOOLS.schedules, { id: answer.added });
  expect(schedules).toMatchObject([
    {
      stopped: expect.stringContaining(LIST),
      check: { script: SCRIPT, uses: [{ name: LIST, takes: { type: "object" } }] },
    },
  ]);

  // Mended as it was approved, it restarts with no card.
  expect(bench.told[0]?.text).toContain("approval still covers it");
  const again = await bench.set({ id: answer.added });
  expect(again.card).toBeUndefined();
  expect(again.answer).toMatchObject({
    changed: answer.added,
    restarted: expect.stringContaining("runs again"),
  });
  // Why it stopped is over at once, not at its next run.
  expect(bench.shown()[0]).toMatchObject({ on: true });
  expect(bench.shown()[0]?.last).toBeUndefined();
  await bench.pass(10);
  expect(bench.shown()[0]).toMatchObject({ on: true, last: { outcome: "checked" } });
});

/** A check that looked once and was then stopped by a failure, now over. */
async function stoppedBench() {
  const bench = await checkBench();
  const { answer } = await bench.set({});
  const id = answer.added as string;
  await bench.pass(10);
  const fail = async () => {
    bench.answers(() => new Error("GitHub said 502"));
    await bench.pass(10);
    bench.answers(() => ["1"]);
    expect(bench.shown()[0]).toMatchObject({ on: false, last: { outcome: "stopped" } });
  };
  await fail();
  return { bench, id, fail };
}

test("a mended check that would do more than the person approved waits on their card", async () => {
  const { bench, id } = await stoppedBench();
  const NOTES = "matter_notes_list";
  const notes = codeTool(NOTES, "read", { type: "object" });
  bench.tools.set(NOTES, {
    ...notes,
    quark: { manifest: { id: "notes", title: "Notes" } },
  } as unknown as AgentTool);
  for (const more of [
    { text: "Something else" },
    { repeat: { kind: "minutes", every: 5 } },
    { uses: [LIST, NOTES] },
  ]) {
    const { card } = await bench.set({ id, ...more }, "cancelled");
    expect(card).toMatchObject({ confirmLabel: "Restart" });
    expect(bench.shown()[0]).toMatchObject({ on: false, text: TEXT });
  }
});

test("a repair under way doesn't undo what the person did meanwhile", async () => {
  const { bench } = await stoppedBench();
  // As the agent's fix was tried, they restarted it, then paused it.
  await bench.turn(true);
  await bench.turn(false);
  await expect(bench.turn(true, true)).rejects.toMatchObject({ code: "SCHEDULE_CHANGED" });
  expect(bench.shown()[0]).toMatchObject({ on: false });
});

test("a run skipped as its quark is off is no good look, and loses none", async () => {
  const { bench, id, fail } = await stoppedBench();
  const skip = async () => {
    bench.turnQuarks(false);
    await bench.pass(10);
    expect(bench.shown()[0]).toMatchObject({ last: { outcome: "skipped" } });
    bench.turnQuarks(true);
  };
  await bench.set({ id });
  await bench.pass(10);
  await skip();
  await fail();
  expect((await bench.set({ id })).card).toBeUndefined();
  await skip();
  await fail();
  expect((await bench.set({ id }, "cancelled")).card).toBeDefined();
});

test("Run now leaves a stopped check stopped, and says why again without telling its agent twice", async () => {
  const { bench, id } = await stoppedBench();
  const before = bench.calls();
  expect(await bench.call(MATTER_TOOLS.scheduleRun, { id })).toMatchObject({
    name: TEXT,
    stopped: expect.stringContaining("GitHub said 502"),
  });
  expect(bench.calls()).toBe(before);
  expect(bench.told).toHaveLength(1);
});

test("a check that stops again before one good look waits for the person, so it can't wake its agent over and over", async () => {
  const { bench, id, fail } = await stoppedBench();
  expect((await bench.set({ id })).card).toBeUndefined();
  await fail();
  expect(bench.told[1]?.text).toContain("The person is asked again");
  expect((await bench.set({ id })).card).toMatchObject({ confirmLabel: "Restart" });
  // Once it has looked well again, it is its agent's to mend again.
  await bench.pass(10);
  await fail();
  expect((await bench.set({ id })).card).toBeUndefined();
});

test("a check the person paused stays theirs to start, though Run now stopped it", async () => {
  const bench = await checkBench();
  const id = (await bench.set({})).answer.added as string;
  await bench.pass(10);
  await bench.turn(false);
  bench.answers(() => new Error("GitHub said 502"));
  // Its answer says why, so no message tells the agent again.
  expect(await bench.call(MATTER_TOOLS.scheduleRun, { id })).toMatchObject({
    stopped: expect.stringContaining("The person is asked again"),
  });
  expect(bench.told).toEqual([]);
  bench.answers(() => ["1"]);
  expect(bench.shown()[0]).toMatchObject({ on: false, last: { outcome: "stopped" } });
  expect((await bench.set({ id }, "cancelled")).card).toMatchObject({ confirmLabel: "Restart" });
});

test("switching a stopped check on tries it first: one still failing stays off, and news since is told", async () => {
  const { bench, id } = await stoppedBench();
  bench.answers(() => new Error("GitHub said 502"));
  expect(await bench.call(MATTER_TOOLS.scheduleSet, { id, on: true })).toMatchObject({
    ok: false,
    code: "SCRIPT_FAILED",
  });
  expect(bench.shown()[0]).toMatchObject({ on: false });
  bench.answers(() => ["1", "2"]);
  expect(await bench.call(MATTER_TOOLS.scheduleSet, { id, on: true })).toMatchObject({
    restarted: expect.stringContaining("runs again"),
    found: "New: 2",
  });
  expect(bench.shown()[0]).toMatchObject({ on: true });
});

test("a check that fails stops with its reason, and one that fails as it is set never reaches the person", async () => {
  const bench = await checkBench();
  await bench.set({});
  bench.answers(() => new Error("GitHub said 502"));
  await bench.pass(30);
  expect(bench.shown()[0]).toMatchObject({ on: false, last: { outcome: "stopped" } });
  expect(bench.shown()[0]?.last).toMatchObject({
    reason: "Stopped: It ran into a problem.",
    detail: expect.stringContaining("GitHub said 502"),
  });
  expect(bench.told).toHaveLength(1);

  // A script that swallows the failure would call it nothing new.
  const swallows = await bench.set({ script: `try { ${SCRIPT} } catch { return {} }` });
  expect(swallows.answer).toMatchObject({ code: "SCRIPT_FAILED" });
  const refused = await bench.set({});
  expect(refused.card).toBeUndefined();
  expect(refused.answer).toMatchObject({ ok: false, code: "SCRIPT_FAILED" });
});

test("a script that misreads what it remembered fails before the card, not on its first look", async () => {
  const bench = await checkBench();
  const script = `const seen = last ? JSON.parse(last) : []; return { remember: { seen } };`;
  const { card, answer } = await bench.set({ script });
  expect(card).toBeUndefined();
  expect(answer).toMatchObject({ code: "SCRIPT_FAILED" });
});

test("a check that remembers nothing on purpose starts from nothing", async () => {
  const { bench, id } = await stoppedBench();
  await bench.set({ id, script: `await call("${LIST}", {}); return { remember: null };` });
  expect((await bench.kept())[0]?.check?.last).toBeNull();
});

test("a check never becomes a one-off, nor a one-off a check", async () => {
  const bench = await checkBench();
  const id = (await bench.set({})).answer.added;
  const once = { kind: "once", at: "2026-10-27T09:00" };
  expect(await bench.call(MATTER_TOOLS.scheduleSet, { id, repeat: once })).toMatchObject({
    code: "SCHEDULE_CHECK_ONCE",
  });
  expect(bench.cards()).toEqual([]);
});

test("a check reads a connector through its engine, beside quarks, and wakes its agent only for news", async () => {
  const bench = await checkBench();
  const { card, answer } = await bench.set({ script: MAIL_SCRIPT, uses: [SEARCH] });
  expect(card).toMatchObject({
    summary:
      "Checks Gmail in Claude every 10 minutes and tells you here when there's something new. It can't change anything.",
  });
  expect(answer).toMatchObject({ found: "Mail: a" });
  expect(bench.shown()[0]?.check).toEqual({
    quarks: [],
    connectors: [{ engine: "claude", name: "Gmail" }],
  });
  await bench.pass(10);
  expect(bench.told).toEqual([]);
  bench.mail(() => ({ threads: [{ id: "b" }, { id: "a" }] }));
  await bench.pass(10);
  expect(bench.told).toEqual([{ text: `“${TEXT}” found something new.`, data: "Mail: b" }]);
  expect(bench.called.at(-1)).toEqual({
    agent: { kind: "matter" },
    engine: "claude",
    connector: "Gmail",
    tool: "search_threads",
    input: { query: "in:inbox" },
  });
  // Mended with a quark it never read, it asks again.
  bench.mail(() => new Error("Signed out"));
  await bench.pass(10);
  expect(bench.shown()[0]?.last).toMatchObject({
    reason: "Stopped: It ran into a problem.",
    detail: expect.stringContaining("Signed out"),
  });
  bench.mail(() => ({ threads: [] }));
  const more = await bench.set(
    { id: answer.added, script: MAIL_SCRIPT, uses: [SEARCH, LIST] },
    "cancelled",
  );
  expect(more.card).toMatchObject({
    summary: expect.stringContaining("Checks Code and Gmail in Claude"),
  });
  expect((await bench.set({ id: answer.added, script: MAIL_SCRIPT, uses: [SEARCH] })).card).toBe(
    undefined,
  );
});

test("a connector's tool that isn't listed as read-only is never called, and one that goes stops its check", async () => {
  const bench = await checkBench();
  const send = "claude/Gmail/send_message";
  expect(
    (await bench.set({ script: `await call("${send}", {})`, uses: [send] })).answer,
  ).toMatchObject({ code: "CONNECTOR_TOOL_UNKNOWN" });
  expect(bench.called).toEqual([]);
  await bench.set({ script: MAIL_SCRIPT, uses: [SEARCH] });
  bench.connectors.set("claude", []);
  await bench.pass(10);
  expect(bench.shown()[0]).toMatchObject({
    on: false,
    last: { reason: "Stopped: Gmail isn't connected in Claude, or can't do this." },
  });
});

test("an agent finds and reads its own engine's connectors alone, and one moved to another engine stops reading them", async () => {
  const bench = await checkBench();
  bench.connectors.set("codex", [GMAIL]);
  const find = (words: string) => bench.script(`return call("tools", { find: "${words}" })`);
  expect(await find("gmail search")).toEqual({ tools: [{ name: SEARCH }] });
  expect(await find("calendar")).toEqual({ tools: [] });
  await expect(
    bench.script(`return call("codex/Gmail/search_threads", { query: "x" })`),
  ).rejects.toMatchObject({ problem: expect.stringContaining("CONNECTOR_ELSEWHERE") });
  expect(bench.called).toEqual([]);

  await bench.set({ script: MAIL_SCRIPT, uses: [SEARCH] });
  const before = bench.called.length;
  bench.moveTo("codex");
  await bench.pass(10);
  expect(bench.called).toHaveLength(before);
  expect(bench.shown()[0]).toMatchObject({
    on: false,
    last: { reason: "Stopped: Only an agent on Claude can read Claude's connectors." },
  });
  bench.moveTo("opencode");
  expect(await find("gmail")).toMatchObject({ tools: [], missing: expect.any(String) });
});

test("a check whose agent moves to another engine as it runs stops at its next call of a connector", async () => {
  const bench = await checkBench();
  const script = `await call("${LIST}", {}); ${MAIL_SCRIPT}`;
  await bench.set({ script, uses: [LIST, SEARCH] });
  bench.mail(() => ({ threads: [{ id: "b" }] }));
  bench.answers(() => {
    bench.moveTo("codex");
    return ["1"];
  });
  await bench.pass(10);
  expect(bench.shown()[0]).toMatchObject({ on: false, last: { outcome: "stopped" } });
  expect(bench.told).toMatchObject([{ text: expect.stringContaining("stopped") }]);
});

test("a check reads through the tools it names alone, and only every few minutes when it is one", async () => {
  const bench = await checkBench();
  const refused = async (input: object) => (await bench.set(input)).answer;
  expect(await refused({ uses: [SEND] })).toMatchObject({ code: "SCRIPT_TOOL_WRITES" });
  expect(await refused({ script: `await call("${SEND}", {})` })).toMatchObject({
    code: "SCRIPT_FAILED",
  });
  // A whole instruction for a title goes back to its agent, not on the card.
  expect(await refused({ text: "Look at the pull requests ".repeat(3) })).toMatchObject({
    code: "INVALID_INPUT",
  });
  // What isn't an answer a check gives is a mistake, not nothing found.
  expect(await refused({ script: "return { wakes: 'x' }" })).toMatchObject({
    code: "SCRIPT_FAILED",
  });
  expect(
    await bench.call(MATTER_TOOLS.scheduleSet, {
      text: "Say hi",
      repeat: { kind: "minutes", every: 10 },
    }),
  ).toMatchObject({ ok: false, code: "SCHEDULE_TOO_OFTEN" });
  expect(await refused({ repeat: { kind: "once", at: "2026-10-27T09:00" } })).toMatchObject({
    code: "INVALID_INPUT",
  });
  expect(bench.cards()).toEqual([]);
  expect(bench.calls()).toBe(0);
});

test("a script reaches nothing of Matter's, and one that spins, hoards, hangs or floods is stopped", async () => {
  const bench = await checkBench();
  const said = async (script: string) =>
    String(((await bench.set({ script })).answer as { guidance?: string }).guidance);
  const names = ["process", "require", "fetch", "setTimeout", "WebAssembly"];
  const { answer } = await bench.set({
    script: `return { wake: [${names.map((name) => `typeof ${name}`).join()}].join() }`,
  });
  expect(answer.found).toBe(names.map(() => "undefined").join());
  expect(await said("return await import('node:fs')")).toContain("could not load");
  expect(await said("null.x")).toMatch(/script:1/);
  expect(await said("while (true) {}")).toContain(`${SCRIPT_LIMITS.cpuMs} ms`);
  expect(await said("const all = []; while (true) all.push('x'.repeat(1e6))")).toMatch(/memory/);
  expect(await said("await new Promise(() => {})")).toContain("only call() answers");
  expect(await said(`for (;;) await call("${LIST}", {}).catch(() => {})`)).toContain(
    `${SCRIPT_LIMITS.calls} calls`,
  );
});
