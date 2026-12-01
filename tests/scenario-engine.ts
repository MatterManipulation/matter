import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import type {
  ApprovalRequest,
  Catalogue,
  DriverSession,
  EngineEvent,
  Prompt,
  SessionStart,
  TurnEnd,
} from "../src/agent/drivers/engine.ts";
import { ModeRefused } from "../src/agent/drivers/engine.ts";
import type { AgentEngine } from "../src/sdk/agents.ts";
import type { FakeConnection } from "./fake-engine.ts";
import { fakeEngine } from "./fake-engine.ts";
import { textOf } from "./session-harness.ts";
import { approval, catalogue } from "./session-scenarios.ts";

type Option = { id: string; current: string; values: string[] };
interface ScenarioTurn {
  cancelled: Effect.Effect<never>;
  say(text: string, message?: string): Effect.Effect<void>;
  quota(quota: Extract<EngineEvent, { kind: "quota" }>["reading"]): Effect.Effect<void>;
  tool(tool: {
    toolCallId: string;
    title: string;
    status: "pending" | "completed";
  }): Effect.Effect<void>;
  ask(
    request?: Partial<ApprovalRequest>,
  ): ReturnType<import("../src/agent/drivers/engine.ts").DriverHost["approve"]>;
  propose(id: string, text: string, ready: boolean): Effect.Effect<void>;
}
export interface ScenarioScript {
  modes?: string[];
  options?: Option[];
  prompt?: (
    turn: ScenarioTurn,
  ) => Effect.Effect<"completed" | "cancelled" | TurnEnd | never, unknown>;
  setsOptionAfter?: Effect.Effect<void>;
}
/** Request-driven engine scripts shared by owner and subagent tests. The
 * contract fake owns connections, streams and release; these scripts only
 * supply the engine's replies and retain the requests for assertions. */
export const scenarioEngine = Effect.fn("ScenarioEngine.make")(function* (
  script: ScenarioScript = {},
  engine: AgentEngine = "claude",
) {
  const signals = yield* Queue.unbounded<void>();
  const notify = () => {
    Queue.offerUnsafe(signals, undefined);
  };
  const record = {
    starts: [] as SessionStart[],
    prompts: [] as string[],
    speakers: [] as string[],
    configured: [] as [string, string][],
    mode: "",
    ended: false,
    stoppedSubagents: [] as string[],
    steered: [] as string[],
  };
  const offered: Catalogue = {
    ...catalogue,
    modes: (script.modes ?? catalogue.modes.map((m) => m.id)).map((id) => ({ id, name: id })),
    options: script.options
      ? script.options.map((o) => ({
          ...o,
          name: o.id,
          values: o.values.map((value) => ({ value, name: value })),
        }))
      : catalogue.options,
  };
  let connection: FakeConnection | undefined;
  const fake = yield* fakeEngine({
    engine,
    catalogue: offered,
    session: (c) =>
      Effect.gen(function* () {
        connection = c;
        record.starts.push(c.start);
        record.mode = c.start.mode;
        record.ended = false;
        notify();
        yield* c.emit({ kind: "identity", signedIn: true, label: "Test account" });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            record.ended = true;
            notify();
          }),
        );
        const current = yield* Ref.make({ ...offered, mode: c.start.mode });
        const scope = yield* Effect.scope;
        return {
          catalogue: Ref.get(current),
          setMode: (mode) =>
            offered.modes.some((m) => m.id === mode)
              ? Ref.update(current, (v) => ({ ...v, mode })).pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      record.mode = mode;
                      notify();
                    }),
                  ),
                )
              : Effect.fail(new ModeRefused({ message: "This engine does not offer that mode" })),
          setOption: ({ id, value }) =>
            (script.setsOptionAfter ?? Effect.void).pipe(
              Effect.andThen(
                Ref.update(current, (v) => ({
                  ...v,
                  options: v.options.map((o) => (o.id === id ? { ...o, current: value } : o)),
                })),
              ),
              Effect.andThen(
                Effect.sync(() => {
                  record.configured.push([id, value]);
                  notify();
                }),
              ),
            ),
          stopSubagent: (call) =>
            Effect.sync(() => {
              record.stoppedSubagents.push(call);
              notify();
              return { told: false };
            }),
          steer: (p) =>
            Effect.sync(() => {
              record.steered.push(textOf(p));
              notify();
              return { kind: "joined" as const };
            }),
          prompt: (p: Prompt) =>
            Effect.gen(function* () {
              yield* c.emit({ kind: "turn-started", turn: p.turn });
              record.prompts.push(textOf(p));
              record.speakers.push(p.speaker);
              notify();
              const turn: ScenarioTurn = {
                cancelled: Effect.never,
                say: (delta, message = "reply") =>
                  c.emit({ kind: "text", turn: p.turn, message, delta }),
                quota: (quota) => c.emit({ kind: "quota", reading: quota }),
                tool: (t) =>
                  c.emit({
                    kind: "tool",
                    turn: p.turn,
                    call: t.toolCallId,
                    report: { title: t.title, status: t.status },
                  }),
                ask: (r) => c.host.approve({ ...approval(), ...r }),
                propose: (id, text) => c.emit({ kind: "proposal", turn: p.turn, id, text }),
              };
              yield* (
                script.prompt
                  ? script.prompt(turn)
                  : turn.say(`echo: ${textOf(p)}`).pipe(Effect.as("completed" as const))
              ).pipe(
                Effect.flatMap((end) =>
                  c.emit({
                    kind: "turn-ended",
                    turn: p.turn,
                    end: typeof end === "string" ? { outcome: end } : end,
                  }),
                ),
                Effect.orDie,
                Effect.forkIn(scope),
              );
            }),
        } satisfies Partial<DriverSession>;
      }),
  });
  const when = (matches: () => boolean): Effect.Effect<void> =>
    Effect.suspend(() =>
      matches() ? Effect.void : Queue.take(signals).pipe(Effect.andThen(when(matches))),
    );
  return {
    ...fake,
    record,
    when,
    emit: (event: EngineEvent) =>
      Effect.suspend(() =>
        connection ? connection.emit(event) : Effect.die("No open connection"),
      ),
  };
});
