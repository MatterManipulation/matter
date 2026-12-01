import { expect, it } from "@effect/vitest";
import { defineService } from "@matter/sdk";
import { Agents, defineQuark, implement, Quark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { runQuark, startQuark } from "../src/testing/index.ts";
import { Probe } from "./fixtures/runner-probe/src/service.ts";

const Direct = defineService("direct", { fork: { output: Schema.String } });
const definition = defineQuark({
  services: [Direct],
  start: Effect.gen(function* () {
    const quark = yield* Quark;
    const agent = yield* Agents.open({ key: "scribe", name: "Scribe", folder: quark.dataDir });
    return [
      implement(Direct, {
        fork: () =>
          agent.fork({ key: "branch", turn: "ended" }).pipe(
            Effect.map((fork) => fork.key),
            Effect.scoped,
          ),
      }),
    ];
  }),
});

it.effect("startQuark records a fork's origin and refuses a taken key", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(definition);
    expect(yield* quark.call(Direct.fork)).toBe("branch");
    expect(quark.agents.opened).toMatchObject([
      { key: "scribe", name: "Scribe" },
      { key: "branch", name: "Scribe", origin: { from: "scribe", turn: "ended" } },
    ]);
    expect(yield* quark.call(Direct.fork).pipe(Effect.result)).toMatchObject({
      _tag: "Failure",
      failure: { code: "AGENT_EXISTS" },
    });
  }),
);

it.effect("runQuark records the scripted fork and its origin", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: "tests/fixtures/runner-probe" });
    expect(yield* quark.call(Probe.forkAgent)).toBe("branch");
    expect(quark.agents.opened).toMatchObject([
      { key: "scribe" },
      { key: "branch", origin: { from: "scribe", turn: "ended" } },
    ]);
  }),
);
