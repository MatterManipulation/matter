import { readdir, stat } from "node:fs/promises";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import {
  EngineRefused,
  EngineSignedOut,
  EngineUnreadable,
  type Use,
  usedFor,
} from "../src/agent/drivers/engine.ts";
import { makeQuickAnswers } from "../src/agent/quick-answers.ts";
import { makeWorld, type Native, nativesOf } from "../src/quark-host/quark-natives.ts";
import { Generate } from "../src/sdk/backend/services.ts";
import { GenerateLimited, GenerateUnavailable } from "../src/sdk/failures.ts";
import type { Preferences } from "../src/sdk/preferences-schema.ts";
import { fakeEngine } from "./fake-engine.ts";

const request = { prompt: "A title", schema: { type: "string" }, purpose: "Title" };
const setup = Effect.fn(function* (prefs: Preferences = {}) {
  const entered = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  const calls: string[] = [];
  const logs: string[] = [];
  const engine = yield* fakeEngine({
    generate: ({ model }) =>
      Effect.sync(() => calls.push(model ?? "(default)")).pipe(
        Effect.as({ kind: "json" as const, value: "Title" }),
      ),
  });
  const run = makeQuickAnswers({
    preferences: Effect.succeed(prefs),
    defaultEngine: Effect.succeed("claude"),
    driver: () => Effect.succeed(engine.driver),
    log: (text) => logs.push(text),
  });
  return { run, engine, entered, release, calls, logs };
});

it.effect("the default Claude alias answers and purpose appears only in the log", () =>
  Effect.gen(function* () {
    const { run, calls, logs } = yield* setup();
    expect(yield* run("installation", "Code", request)).toBe("Title");
    expect(calls).toEqual(["haiku"]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("Code asked for a quick answer (Title): Claude · haiku, answered");
  }),
);

it.effect(
  "one active answer and three waiting refuse a fifth; another installation still answers",
  () =>
    Effect.gen(function* () {
      const { engine, entered, release, logs } = yield* setup();
      const blocked = {
        ...engine.driver,
        generate: () =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as({ kind: "json" as const, value: "done" }),
          ),
      };
      const run = makeQuickAnswers({
        preferences: Effect.succeed({}),
        defaultEngine: Effect.succeed("claude"),
        driver: (_engine, installation) =>
          Effect.succeed(installation === "q" ? blocked : engine.driver),
        log: (text) => logs.push(text),
      });
      const first = yield* run("q", "Q", request).pipe(Effect.forkScoped);
      yield* Deferred.await(entered);
      const waiting = yield* Effect.forEach([1, 2, 3], () =>
        run("q", "Q", request).pipe(Effect.forkScoped({ startImmediately: true })),
      );
      expect((yield* Effect.flip(run("q", "Q", request))).code).toBe("GENERATE_BUSY");
      expect(yield* run("other", "Other", request)).toBe("Title");
      yield* Deferred.succeed(release, undefined);
      expect(yield* Fiber.join(first)).toBe("done");
      yield* Effect.forEach(waiting, Fiber.join);
      expect(yield* run("q", "Q", request)).toBe("done");
    }),
);

it.effect("a slow answer ends at 90 seconds and releases its lane", () =>
  Effect.gen(function* () {
    const { engine, entered } = yield* setup();
    const run = makeQuickAnswers({
      preferences: Effect.succeed({}),
      defaultEngine: Effect.succeed("claude"),
      driver: () =>
        Effect.succeed({
          ...engine.driver,
          generate: () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
        }),
      log: () => {},
    });
    const fiber = yield* Effect.flip(run("q", "Q", request)).pipe(Effect.forkScoped);
    yield* Deferred.await(entered);
    yield* TestClock.adjust("90 seconds");
    expect((yield* Fiber.join(fiber)).code).toBe("GENERATE_TIMED_OUT");
  }),
);

it.effect(
  "an answer that couldn't be read leaves in the log what its cause is, never its words",
  () =>
    Effect.gen(function* () {
      const { engine } = yield* setup();
      const reports: (string | undefined)[] = [];
      const run = makeQuickAnswers({
        preferences: Effect.succeed({}),
        defaultEngine: Effect.succeed("claude"),
        driver: () =>
          Effect.succeed({
            ...engine.driver,
            generate: () =>
              Effect.fail(
                new EngineUnreadable({
                  message: "bad",
                  cause: new RangeError("stream closed early"),
                }),
              ),
          }),
        log: (_text, report) => reports.push(report),
      });
      expect((yield* Effect.flip(run("q", "Q", request))).code).toBe("GENERATE_UNREADABLE");
      expect(reports).toEqual(["ENGINE_UNREADABLE: bad\nBecause: RangeError"]);
    }),
);

it.effect("only unavailable or limited answers use the explicit fallback", () =>
  Effect.gen(function* () {
    const { engine } = yield* setup();
    for (const outcome of ["limit", "unavailable", "unreadable", "success"] as const) {
      const calls: string[] = [];
      const primary = {
        ...engine.driver,
        generate: () =>
          outcome === "unavailable"
            ? Effect.fail(new EngineSignedOut({ message: "Sign in" }))
            : outcome === "unreadable"
              ? Effect.fail(new EngineUnreadable({ message: "bad" }))
              : Effect.succeed(
                  outcome === "limit"
                    ? { kind: "limit" as const, resetsAt: 123 }
                    : { kind: "json" as const, value: "first" },
                ),
      };
      const run = makeQuickAnswers({
        preferences: Effect.succeed({
          quickAnswers: {
            engine: "codex",
            model: "chosen",
            fallback: { engine: "claude", model: "fallback" },
          },
        }),
        defaultEngine: Effect.succeed("claude"),
        driver: (id) => {
          calls.push(id);
          return Effect.succeed(id === "codex" ? primary : engine.driver);
        },
        log: () => {},
      });
      const result = yield* Effect.result(run("q", "Q", request));
      expect(calls).toEqual(
        outcome === "unavailable" || outcome === "limit" ? ["codex", "claude"] : ["codex"],
      );
      if (outcome === "unreadable")
        expect(result).toMatchObject({ _tag: "Failure", failure: { code: "GENERATE_UNREADABLE" } });
    }
  }),
);

it.effect(
  "no agent answering gives the person one of two reasons to act on, and Matter's log why",
  () =>
    Effect.gen(function* () {
      const { engine } = yield* setup();
      const scenarios = {
        "no agent chosen": { reason: "signed-out", why: "no agent is chosen yet" },
        "signed out": { reason: "signed-out", why: "Codex is signed out" },
        "the engine says it is signed out": { reason: "signed-out", why: "Codex is signed out" },
        "preferences unreadable": { reason: "failed", why: "Matter's preferences can't be read" },
        "engine choice unreadable": {
          reason: "failed",
          why: "the agent chosen in Matter can't be read",
        },
        "the engine can't start": { reason: "failed", why: "Codex couldn't start" },
        "the engine refuses": { reason: "failed", why: "Codex couldn't answer: ENGINE_REFUSED" },
      } as const;
      for (const [scenario, expected] of Object.entries(scenarios)) {
        const logs: { text: string; report?: string }[] = [];
        const run = makeQuickAnswers({
          preferences:
            scenario === "preferences unreadable"
              ? Effect.fail(new Error("preferences.json: Unexpected token"))
              : Effect.succeed({}),
          defaultEngine:
            scenario === "engine choice unreadable"
              ? Effect.fail(new Error("engine.json: Unexpected token"))
              : Effect.succeed(scenario === "no agent chosen" ? undefined : "codex"),
          driver: () =>
            scenario === "the engine can't start"
              ? Effect.fail(new Error("No such binary"))
              : Effect.succeed({
                  ...engine.driver,
                  ...(scenario === "signed out"
                    ? { identity: Effect.succeed({ signedIn: false }) }
                    : {}),
                  ...(scenario === "the engine says it is signed out"
                    ? { generate: () => Effect.fail(new EngineSignedOut({ message: "Sign in" })) }
                    : {}),
                  ...(scenario === "the engine refuses"
                    ? { generate: () => Effect.fail(new EngineRefused({ message: "No" })) }
                    : {}),
                }),
          log: (text, report) => logs.push({ text, ...(report ? { report } : {}) }),
        });
        const error = yield* Effect.flip(run("q", "Q", request));
        expect([scenario, error.code, "reason" in error && error.reason]).toEqual([
          scenario,
          "GENERATE_UNAVAILABLE",
          expected.reason,
        ]);
        expect(logs).toHaveLength(1);
        expect(logs[0]?.text).toContain(`GENERATE_UNAVAILABLE (${expected.why})`);
      }
    }),
);

it.effect("a fallback's answer keeps why the first agent couldn't in Matter's log", () =>
  Effect.gen(function* () {
    const { engine, logs } = yield* setup();
    const run = makeQuickAnswers({
      preferences: Effect.succeed({
        quickAnswers: {
          engine: "codex",
          model: "chosen",
          fallback: { engine: "claude", model: "fallback" },
        },
      }),
      defaultEngine: Effect.succeed("claude"),
      driver: (id) =>
        Effect.succeed(
          id === "codex"
            ? { ...engine.driver, identity: Effect.succeed({ signedIn: false }) }
            : engine.driver,
        ),
      log: (text) => logs.push(text),
    });
    expect(yield* run("q", "Q", request)).toBe("Title");
    expect(logs).toEqual([
      expect.stringContaining("Claude · fallback, answered (Codex is signed out)"),
    ]);
  }),
);

it.effect(
  "Automatic on an engine with no small-model alias runs the person's own default model, whatever else its catalogue lists",
  () =>
    Effect.gen(function* () {
      for (const id of ["codex", "opencode", "pi"] as const) {
        const models: (string | undefined)[] = [];
        const engine = yield* fakeEngine({
          generate: ({ model }) =>
            Effect.sync(() => models.push(model)).pipe(
              Effect.as({ kind: "json" as const, value: "Title" }),
            ),
        });
        const run = makeQuickAnswers({
          preferences: Effect.succeed({}),
          defaultEngine: Effect.succeed(id),
          driver: () =>
            Effect.succeed({
              ...engine.driver,
              // Every provider the engine knows is in its catalogue: none is read.
              catalogue: () => Effect.fail(new EngineUnreadable({ message: "Not asked" })),
            }),
          log: () => {},
        });
        expect(yield* run("q", "Q", request)).toEqual("Title");
        expect([id, models]).toEqual([id, [undefined]]);
      }
    }),
);

it.effect("the quark decodes JSON with its own schema and refuses an unreadable answer", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld({ grants: {}, seen: true, connections: {} });
    for (const value of [{ title: "Good" }, { title: 7 }, { title: "Extra", extra: true }]) {
      const native = { Generate: () => Effect.succeed({ value }) } as unknown as Native;
      const answer = Generate.run({
        prompt: "title",
        purpose: "Title",
        output: Schema.Struct({ title: Schema.String }),
      }).pipe(Effect.provide(nativesOf(native, world)));
      if (value.title === "Good") expect(yield* answer).toEqual({ title: "Good" });
      else expect((yield* Effect.flip(answer)).code).toBe("GENERATE_UNREADABLE");
    }
  }),
);

it.effect("a usage limit retains its reset without an implicit fallback", () =>
  Effect.gen(function* () {
    const { engine } = yield* setup();
    const run = makeQuickAnswers({
      preferences: Effect.succeed({ quickAnswers: { engine: "claude", model: "haiku" } }),
      defaultEngine: Effect.succeed("claude"),
      driver: () =>
        Effect.succeed({
          ...engine.driver,
          generate: () => Effect.succeed({ kind: "limit" as const, resetsAt: 42 }),
        }),
      log: () => {},
    });
    expect(yield* Effect.flip(run("q", "Q", request))).toMatchObject({
      code: "GENERATE_LIMITED",
      resetsAt: 42,
    });
  }),
);

it.effect("text answers are JSON, and prose is unreadable", () =>
  Effect.gen(function* () {
    const { engine } = yield* setup();
    for (const text of ['{"title":"Good"}', "A good title"]) {
      const run = makeQuickAnswers({
        preferences: Effect.succeed({}),
        defaultEngine: Effect.succeed("claude"),
        driver: () =>
          Effect.succeed({
            ...engine.driver,
            generate: () => Effect.succeed({ kind: "text" as const, text }),
          }),
        log: () => {},
      });
      if (text.startsWith("{")) expect(yield* run("q", "Q", request)).toEqual({ title: "Good" });
      else expect((yield* Effect.flip(run("q", "Q", request))).code).toBe("GENERATE_UNREADABLE");
    }
  }),
);

it.effect("interruption removes the empty working folder and frees the installation", () =>
  Effect.gen(function* () {
    const { engine } = yield* setup();
    const entered = yield* Deferred.make<string>();
    const run = makeQuickAnswers({
      preferences: Effect.succeed({}),
      defaultEngine: Effect.succeed("claude"),
      driver: () =>
        Effect.succeed({
          ...engine.driver,
          generate: ({ folder }) =>
            Deferred.succeed(entered, folder).pipe(Effect.andThen(Effect.never)),
        }),
      log: () => {},
    });
    const fiber = yield* run("q", "Q", request).pipe(Effect.forkScoped);
    const folder = yield* Deferred.await(entered);
    expect(yield* Effect.promise(() => readdir(folder))).toEqual([]);
    yield* Fiber.interrupt(fiber);
    expect(
      yield* Effect.promise(() =>
        stat(folder).then(
          () => "exists",
          (error: NodeJS.ErrnoException) => error.code,
        ),
      ),
    ).toBe("ENOENT");
  }),
);

it.effect(
  "a quick answer is a use of its engine: what it downloads first runs with the 90 seconds stopped, and they count again after",
  () =>
    Effect.gen(function* () {
      const downloaded = yield* Deferred.make<void>();
      const readying = yield* Deferred.make<unknown>();
      const engine = yield* fakeEngine({ generate: () => Effect.never });
      const run = makeQuickAnswers({
        preferences: Effect.succeed({}),
        defaultEngine: Effect.succeed("claude"),
        driver: () =>
          Effect.succeed({
            ...engine.driver,
            firstUse: {
              ready: Effect.succeed(false),
              prepare: (use: Use) =>
                Deferred.succeed(readying, use).pipe(
                  Effect.andThen(Deferred.await(downloaded)),
                  Effect.as(true),
                ),
            },
          }),
        log: () => {},
      });
      const fiber = yield* Effect.flip(run("q", "Q", request)).pipe(Effect.forkScoped);
      expect(yield* Deferred.await(readying)).toEqual(usedFor("quick-answer"));
      // A long download: the answer's clock doesn't run.
      yield* TestClock.adjust("5 minutes");
      expect(fiber.pollUnsafe()).toBeUndefined();
      yield* Deferred.succeed(downloaded, undefined);
      yield* TestClock.adjust("89 seconds");
      expect(fiber.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 second");
      expect((yield* Fiber.join(fiber)).code).toBe("GENERATE_TIMED_OUT");
    }),
);

it.effect("the deadline includes starting a cold engine", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const run = makeQuickAnswers({
      preferences: Effect.succeed({}),
      defaultEngine: Effect.succeed("claude"),
      driver: () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
      log: () => {},
    });
    const fiber = yield* Effect.flip(run("q", "Q", request)).pipe(Effect.forkScoped);
    yield* Deferred.await(entered);
    yield* TestClock.adjust("90 seconds");
    expect((yield* Fiber.join(fiber)).code).toBe("GENERATE_TIMED_OUT");
  }),
);

it.effect(
  "Generate.run maps declared failures to their classes, undeclared codes to unavailable, and uncoded failures to defects",
  () =>
    Effect.gen(function* () {
      const world = yield* makeWorld({ grants: {}, seen: false, connections: {} });
      const refused = (failure: Record<string, unknown>) =>
        Generate.run({ prompt: "Name it", output: Schema.String, purpose: "Title" }).pipe(
          Effect.provide(
            nativesOf({ Generate: () => Effect.fail(failure) } as unknown as Native, world),
          ),
          Effect.exit,
        );
      const limited = yield* Effect.flip(
        yield* refused({
          code: "GENERATE_LIMITED",
          message: "The quick answer reached the account's usage limit.",
          detail: { resetsAt: 42 },
        }),
      );
      expect(limited).toBeInstanceOf(GenerateLimited);
      expect(limited).toMatchObject({ resetsAt: 42 });

      const unknown = yield* Effect.flip(
        yield* refused({ code: "AGENT_NOT_RUNNING", message: "Matter's agent isn't running" }),
      );
      expect(unknown).toBeInstanceOf(GenerateUnavailable);
      expect(unknown).toMatchObject({ reason: "failed" });

      expect(Exit.hasDies(yield* refused({ message: "entries is undefined" }))).toBe(true);
    }),
);

it.effect(
  "a Generate.run request past its bounds is refused before it is sent: prompt and purpose by code points, schema by UTF-8 bytes",
  () =>
    Effect.gen(function* () {
      const sent: unknown[] = [];
      const native = {
        Generate: (request: unknown) =>
          Effect.sync(() => {
            sent.push(request);
            return { value: "Title" };
          }),
      } as unknown as Native;
      const world = yield* makeWorld({ grants: {}, seen: false, connections: {} });
      const run = (request: Parameters<typeof Generate.run>[0]) =>
        Generate.run(request).pipe(Effect.provide(nativesOf(native, world)));
      const fits = { prompt: "😀".repeat(32_000), output: Schema.String, purpose: "é".repeat(200) };
      expect(yield* run(fits)).toBe("Title");
      expect(sent).toHaveLength(1);
      for (const large of [
        { ...fits, prompt: "a".repeat(32_001) },
        { ...fits, purpose: "a".repeat(201) },
        { ...fits, output: Schema.String.annotate({ description: "😀".repeat(4096) }) },
      ])
        expect((yield* Effect.flip(run(large))).code).toBe("GENERATE_TOO_LARGE");
      expect(sent).toHaveLength(1);
    }),
);
