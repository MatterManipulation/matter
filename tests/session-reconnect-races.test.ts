import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { fakeEngine } from "./fake-engine.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

const withReplacement = <A, E>(
  use: (setup: {
    h: Effect.Success<ReturnType<typeof sessionHarness>>;
    old: import("./fake-engine.ts").FakeConnection;
    ending: Deferred.Deferred<void>;
    ended: Deferred.Deferred<void>;
  }) => Effect.Effect<A, E, import("effect/Scope").Scope>,
) =>
  Effect.gen(function* () {
    const ending = yield* Deferred.make<void>();
    const ended = yield* Deferred.make<void>();
    const fake = yield* fakeEngine({
      catalogue: {
        mode: "bypassPermissions",
        modes: [{ id: "bypassPermissions", name: "Full access" }],
        options: [],
        commands: [],
        images: false,
      },
    });
    let first = true;
    const harness = yield* sessionHarness(
      {},
      {
        deps: {
          driver: {
            ...fake.driver,
            open: (start, host) =>
              Effect.gen(function* () {
                if (first) {
                  first = false;
                  yield* Effect.addFinalizer(() =>
                    Deferred.succeed(ending, undefined).pipe(Effect.andThen(Deferred.await(ended))),
                  );
                }
                return yield* fake.driver.open(start, host);
              }),
          },
        },
      },
    );
    const h = { ...harness, engine: fake, opened: Queue.take(fake.opened) };
    yield* h.session.open();
    const old = yield* h.opened;
    return yield* use({ h, old, ending, ended }).pipe(
      Effect.ensuring(Deferred.succeed(ended, undefined)),
    );
  });

it.effect(
  "Reconnect pressed again while the engine winds down leaves the engine that replaced it ready",
  () =>
    withReplacement(({ h, ending, ended }) =>
      Effect.gen(function* () {
        const winding = yield* Effect.forkScoped(h.session.reconnect());
        yield* Deferred.await(ending);
        yield* h.session.reconnect();
        expect((yield* h.session.view).connection).toEqual({ state: "ready" });
        const next = yield* h.opened;
        yield* Deferred.succeed(ended, undefined);
        yield* Fiber.join(winding);
        expect((yield* h.session.view).connection).toEqual({ state: "ready" });
        expect(yield* Queue.size(h.engine.opened)).toBe(0);
        yield* h.session.send({ text: "hello" });
        expect(textOf(yield* Queue.take(next.prompts))).toBe("hello");
      }),
    ),
);

it.effect(
  "a tool the engine that replaced it runs outside any turn outlives the old engine winding down",
  () =>
    withReplacement(({ h, old, ending, ended }) =>
      Effect.gen(function* () {
        yield* old.emit({
          kind: "tool",
          turn: null,
          call: "old",
          report: { title: "Old watch", status: "in_progress" },
        });
        yield* h.whenEntry((entry) => entry.kind === "tool" && entry.title === "Old watch");
        const winding = yield* Effect.forkScoped(h.session.reconnect());
        yield* Deferred.await(ending);
        yield* h.session.reconnect();
        const next = yield* h.opened;
        yield* next.emit({
          kind: "tool",
          turn: null,
          call: "new",
          report: { title: "New watch", status: "in_progress" },
        });
        yield* h.whenEntry((entry) => entry.kind === "tool" && entry.title === "New watch");
        yield* Deferred.succeed(ended, undefined);
        yield* Fiber.join(winding);
        expect((yield* h.session.view).connection).toEqual({ state: "ready" });
        yield* h.whenEntry(
          (entry) =>
            entry.kind === "tool" && entry.title === "Old watch" && entry.status === "cancelled",
        );
        expect(h.of("tool").map((entry) => [entry.title, entry.status])).toEqual([
          ["Old watch", "cancelled"],
          ["New watch", "in_progress"],
        ]);
      }),
    ),
);

it.effect(
  "the old engine's tool outside any turn ends with it while the one that replaced it runs a turn",
  () =>
    withReplacement(({ h, old, ending, ended }) =>
      Effect.gen(function* () {
        yield* old.emit({
          kind: "tool",
          turn: null,
          call: "old",
          report: { title: "Old watch", status: "in_progress" },
        });
        yield* h.whenEntry((entry) => entry.kind === "tool");
        const winding = yield* Effect.forkScoped(h.session.reconnect());
        yield* Deferred.await(ending);
        yield* h.session.reconnect();
        const next = yield* h.opened;
        yield* h.session.send({ text: "build it" });
        const prompt = yield* Queue.take(next.prompts);
        yield* next.emit({
          kind: "tool",
          turn: prompt.turn,
          call: "build",
          report: { title: "Build", status: "in_progress" },
        });
        yield* h.whenEntry((entry) => entry.kind === "tool" && entry.title === "Build");
        yield* Deferred.succeed(ended, undefined);
        yield* Fiber.join(winding);
        expect((yield* h.session.view).connection).toEqual({ state: "ready" });
        expect((yield* h.session.view).running).toBe(true);
        yield* h.whenEntry(
          (entry) =>
            entry.kind === "tool" && entry.title === "Old watch" && entry.status === "cancelled",
        );
        expect(h.of("tool").map((entry) => [entry.title, entry.status])).toEqual([
          ["Old watch", "cancelled"],
          ["Build", "in_progress"],
        ]);
        expect(h.of("turn")).toEqual([]);
        yield* h.finish(next, prompt.turn);
      }),
    ),
);

it.effect(
  "a connect that starts while Reconnect waits for the old engine keeps its state and its turn",
  () =>
    withReplacement(({ h, ending, ended }) =>
      Effect.gen(function* () {
        const winding = yield* Effect.forkScoped(h.session.reconnect());
        yield* Deferred.await(ending);
        yield* h.session.fromMatter({
          kind: "matter",
          id: "matter:t-1",
          text: "Task t-1 finished.",
        });
        const next = yield* h.opened;
        const prompt = yield* Queue.take(next.prompts);
        expect(textOf(prompt)).toBe("Task t-1 finished.");
        yield* Deferred.succeed(ended, undefined);
        yield* Fiber.join(winding);
        expect((yield* h.session.view).connection).toEqual({ state: "ready" });
        expect((yield* h.session.view).running).toBe(true);
        expect(h.of("turn")).toEqual([]);
        yield* h.finish(next, prompt.turn);
        expect(h.of("matter")).toMatchObject([{ delivery: { state: "accepted" } }]);
      }),
    ),
);
