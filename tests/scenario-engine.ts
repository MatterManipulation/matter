import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type {
  Catalogue,
  DriverSession,
  Prompt,
  SessionStart,
  TurnEnd,
} from "../src/agent/drivers/engine.ts";
import type { AgentEngine } from "../src/sdk/agents.ts";
import { fakeEngine } from "./fake-engine.ts";
import { textOf } from "./session-harness.ts";
import { catalogue } from "./session-scenarios.ts";

type Option = { id: string; current: string; values: string[] };
interface ScenarioTurn {
  say(text: string, message?: string): Effect.Effect<void>;
}
export interface ScenarioScript {
  modes?: string[];
  options?: Option[];
  prompt?: (
    turn: ScenarioTurn,
  ) => Effect.Effect<"completed" | "cancelled" | TurnEnd | never, unknown>;
}
/** An engine whose replies a test scripts, on the contract fake, which owns
 * connections, streams and release; its starts and prompts are kept for
 * assertions. */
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
  const fake = yield* fakeEngine({
    engine,
    catalogue: offered,
    session: (c) =>
      Effect.gen(function* () {
        record.starts.push(c.start);
        notify();
        yield* c.emit({ kind: "identity", signedIn: true, label: "Test account" });
        const scope = yield* Effect.scope;
        return {
          prompt: (p: Prompt) =>
            Effect.gen(function* () {
              yield* c.emit({ kind: "turn-started", turn: p.turn });
              record.prompts.push(textOf(p));
              notify();
              const turn: ScenarioTurn = {
                say: (delta, message = "reply") =>
                  c.emit({ kind: "text", turn: p.turn, message, delta }),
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
  };
});
