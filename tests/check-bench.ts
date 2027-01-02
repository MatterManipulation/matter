import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { onTestFinished } from "vitest";
import type { ConnectorTool } from "../src/contract/integrations.ts";
import { Schedules } from "../src/home/schedules.ts";
import { type AgentTool, AgentTools } from "../src/quark-host/agent-tools.ts";
import { type Caller, MATTER_AGENT, requestCallerFor } from "../src/quark-host/callers.ts";
import { HostPorts, OwnAgents, type PortFailure } from "../src/quark-host/ports.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { Scripts } from "../src/quark-host/scripts.ts";
import { scriptsLayer } from "../src/quark-host/scripts-layer.ts";
import type { AgentEngine } from "../src/sdk/agents.ts";
import type { JsonValue } from "../src/sdk/json.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { agentSchedules } from "../src/server/agent-schedules.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { Scheduler, SchedulerPorts } from "../src/server/scheduler.ts";
import { confirmationQueue } from "./confirmation-queue.ts";
import { type Answer, agentRequest, testTools } from "./endpoint-on.ts";
import { onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

export const LIST = "matter_code_list";
export const SEND = "matter_code_send";
export const SEARCH = "claude/Gmail/search_threads";
export const GMAIL: ConnectorTool = { connector: "Gmail", name: "search_threads" };
/** Mail that wasn't there last time. */
export const MAIL_SCRIPT = `
  const { threads } = await call("${SEARCH}", { query: "in:inbox" });
  const ids = threads.map(({ id }) => id);
  const fresh = ids.filter((id) => !(last ?? []).includes(id));
  return { remember: ids, ...(fresh.length ? { wake: "Mail: " + fresh.join(", ") } : {}) };`;
const MINUTES = 60_000;
export const TEXT = "Pull requests that need me";
/** News is what wasn't there last time. */
export const SCRIPT = `
  const { ids } = await call("${LIST}", {});
  const fresh = ids.filter((id) => !(last ?? []).includes(id));
  return { remember: ids, ...(fresh.length ? { wake: "New: " + fresh.join(", ") } : {}) };`;

/** A quark's tools as the test sets them: Code's list, which reads, and its send, which doesn't. */
export const codeTool = (name: string, effect: "read" | "write", inputSchema: JsonValue) =>
  ({
    quark: { manifest: { id: "code", title: "Code" } },
    operation: { name, effect, inputSchema, description: "Its words" },
  }) as unknown as AgentTool;

/** Matter's schedule tools over the real scheduler, the real script engine
 * and a quark of the test's, on a home and a clock of their own. */
export async function checkBench() {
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
            ? Effect.fail(now as PortFailure)
            : Effect.succeed({ engine: own, tools: now });
        },
        callConnector: (call) =>
          Effect.suspend(() => {
            called.push(call);
            if (call.engine !== engine) return Effect.fail(new Error("Moved") as PortFailure);
            const now = mail();
            return now instanceof Error ? Effect.fail(now as PortFailure) : Effect.succeed(now);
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
  const call = async (name: string, input: unknown, caller: Caller = MATTER_AGENT) =>
    json(
      await endpoint.call(name, input, {
        ...agentRequest(caller),
        // Who asks, as Matter's endpoint names the caller.
        asker: requestCallerFor(caller, () => Effect.die(new Error("No quark's agent asks"))),
      }),
    );
  /** Answers one card, giving what the agent that asked for it hears. */
  const decide = async (
    asked: Record<string, unknown>,
    card: { id: string },
    decision: "confirmed" | "cancelled" = "confirmed",
    caller: Caller = MATTER_AGENT,
  ) => {
    queue.resolve({ id: card.id, decision });
    const task = asked.task as string;
    await endpoint.tasks.ended(task);
    return json(endpoint.tasks.status(task, caller));
  };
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
    decide,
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
      return { card, answer: await decide(asked, card, decision) };
    },
    /** Moves on `minutes`, and lets what came due finish. */
    async pass(minutes: number) {
      await runtime.runPromise(TestClock.adjust(minutes * MINUTES));
      await runtime.runPromise(scheduler.idle);
    },
    /** Sets the computer's clock back. */
    setBack: (minutes: number) =>
      runtime.runPromise(
        Effect.flatMap(Clock.currentTimeMillis, (now) =>
          TestClock.setTime(now - minutes * MINUTES),
        ),
      ),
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
