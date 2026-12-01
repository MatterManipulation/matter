import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { engineOptions } from "../src/agent/engine-options.ts";
import { ENGINES } from "../src/agent/engines.ts";
import type { AdvertisedOptions } from "../src/home/engine-options.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { wholeFiles } from "./home.ts";
import { sessionHarness } from "./session-harness.ts";
import { catalogue } from "./session-scenarios.ts";
import { tempFolder } from "./temp-folder.ts";

for (const engine of ["claude", "codex"] as const)
  it.effect(`${engine} sessions supply the catalogue on connect and option updates`, () =>
    Effect.gen(function* () {
      const observed = yield* Queue.unbounded<AdvertisedOptions>();
      const home = yield* Effect.promise(() => tempFolder("session-catalogue"));
      const service = yield* engineOptions(home, engine, "1", {
        installed: () => true,
        program: () => ({ by: "person", version: "1", path: "/usr/local/bin/agent" }),
        needsSignIn: () => false,
        signedOut: Effect.void,
        ready: Effect.succeed(true),
        prepare: () => Effect.void,
        probe: () => Effect.die("A session supplies these options"),
        changed: () => {},
        log: () => {},
      });
      yield* service.load();
      let current = { ...catalogue, mode: ENGINES[engine].modes.own };
      const h = yield* sessionHarness(
        { session: () => Effect.succeed({ catalogue: Effect.sync(() => current) }) },
        {
          deps: {
            engine,
            advertised: (value) =>
              service
                .observe(value)
                .pipe(Effect.andThen(Queue.offer(observed, value)), Effect.asVoid),
          },
        },
      );
      yield* h.session.open();
      const c = yield* h.opened;
      yield* Queue.take(observed);
      expect((yield* service.read("listing")).options[0]?.current).toBe("opus");
      current = {
        ...current,
        options: [
          {
            id: "model",
            name: "Model",
            current: "sonnet",
            values: [{ value: "sonnet", name: "Sonnet" }],
          },
        ],
      };
      yield* c.emit({ kind: "catalogue" });
      yield* Queue.take(observed);
      expect((yield* service.read("listing")).options[0]?.current).toBe("sonnet");
      expect(yield* Queue.size(c.prompts)).toBe(0);
    }).pipe(Effect.provide(wholeFiles)),
  );
it.effect(
  "a catalogue write failure stays visible without refusing an accepted session choice",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("catalogue-write-failure"));
      const service = yield* engineOptions(home, "claude", "1", {
        installed: () => true,
        program: () => ({ by: "person", version: "1", path: "/usr/local/bin/agent" }),
        needsSignIn: () => false,
        signedOut: Effect.void,
        ready: Effect.succeed(true),
        prepare: () => Effect.void,
        probe: () => Effect.die("A session supplies these options"),
        changed: () => {},
        log: () => {},
      });
      yield* service.load();
      const h = yield* sessionHarness(
        {},
        { deps: { advertised: (value) => service.observe(value) } },
      );
      yield* h.session.open();
      const path = join(home, "agent", "claude", "options.json");
      yield* Effect.promise(() => rm(path));
      yield* Effect.promise(() => mkdir(path));
      yield* h.session.setOption("model", "sonnet");
      expect((yield* h.session.view).connection.state).toBe("ready");
      expect((yield* h.session.view).options.find((o) => o.id === "model")?.current).toBe("sonnet");
      expect(h.saved().choices.model).toBe("sonnet");
      expect(service.view).toMatchObject({
        state: "failed",
        problem: { code: "ENGINE_OPTIONS_FAILED" },
      });
      expect(yield* service.read("listing").pipe(Effect.result)).toMatchObject({
        _tag: "Failure",
        failure: { code: "ENGINE_OPTIONS_FAILED" },
      });
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a session its engine hasn't started offers that engine's catalogue, starts nothing for it, and a pick there is what its first turn runs on",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {},
        { deps: { catalogue: () => Effect.succeed({ options: catalogue.options }) } },
      );
      const resting = yield* h.whenView((view) => view.options.length > 0);
      expect(resting.options.map((option) => option.id)).toEqual(["model"]);
      expect(resting.connection.state).toBe("stopped");
      yield* h.session.setOption("model", "sonnet");
      expect(h.saved().choices).toEqual({ model: "sonnet" });
      yield* h.session.send({ text: "go" });
      yield* h.opened;
      const ready = yield* h.whenView(
        (view) =>
          view.connection.state === "ready" &&
          view.options.find((option) => option.id === "model")?.current === "sonnet",
      );
      expect(ready.options.find((option) => option.id === "model")?.choice).toBeUndefined();
    }),
);

it.effect("a catalogue that can't be read says why while the session rests", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness(
      {},
      {
        deps: {
          catalogue: () =>
            Effect.fail(
              matterFailureOf({
                code: "ENGINE_OPTIONS_FAILED",
                message: "Claude's choices couldn't be read.",
              }),
            ),
        },
      },
    );
    const resting = yield* h.whenView((view) => view.optionsProblem !== undefined);
    expect(resting.optionsProblem?.message).toBe("Claude's choices couldn't be read.");
    expect(resting.options).toEqual([]);
  }),
);

it.effect(
  "before its first turn, a choice nobody picked shows the engine's own, not the last session's",
  () =>
    Effect.gen(function* () {
      const lastRan = {
        id: "model",
        name: "Model",
        current: "opus",
        values: [
          { value: "default", name: "Default" },
          { value: "opus", name: "Opus" },
        ],
      };
      const h = yield* sessionHarness(
        {},
        { deps: { catalogue: () => Effect.succeed({ options: [lastRan] }) } },
      );
      const resting = yield* h.whenView((view) => view.options.length > 0);
      expect(resting.options[0]?.current).toBe("default");
    }),
);
