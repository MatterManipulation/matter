import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import {
  EngineLauncher,
  EngineSignedOut,
  EngineStartFailed,
  EngineUntilUsed,
  type Use,
  usedFor,
} from "../src/agent/drivers/engine.ts";
import { piDriver } from "../src/agent/drivers/pi.ts";
import { makeEngine } from "../src/agent/engine.ts";
import { engineOptions, FirstUseFailed, heldFirst } from "../src/agent/engine-options.ts";
import { probeOptions } from "../src/agent/options-probe.ts";
import { loadSession } from "../src/home/agent-sessions.ts";
import { type AdvertisedOptions, loadEngineOptions } from "../src/home/engine-options.ts";
import { fakeEngine } from "./fake-engine.ts";
import { call, helperHarness } from "./helper-harness.ts";
import { wholeFiles } from "./home.ts";
import { catalogue } from "./session-scenarios.ts";
import { tempFolder } from "./temp-folder.ts";

const offered: AdvertisedOptions = {
  options: [
    {
      id: "model",
      name: "Model",
      current: "opus",
      values: [
        { value: "opus", name: "Opus", description: "Thorough" },
        { value: "sonnet", name: "Sonnet", description: "Quick" },
      ],
    },
  ],
  mode: {
    current: "default",
    values: [
      { value: "default", name: "Ask first" },
      { value: "plan", name: "Plan" },
    ],
  },
};

const make = Effect.fn("test.catalogue")(function* (
  probe:
    | Effect.Effect<AdvertisedOptions, unknown>
    | (() => Effect.Effect<AdvertisedOptions, unknown>),
  version = "1",
  home?: string,
  /** Whether what the engine needs before its first use is here. */
  here: () => boolean = () => true,
  /** Readies it for a use. */
  prepare: (use: Use) => Effect.Effect<void, FirstUseFailed> = () => Effect.void,
) {
  const folder = home ?? (yield* Effect.promise(() => tempFolder("engine-options")));
  const logs: string[] = [];
  const deps = {
    installed: () => true,
    program: () => ({ by: "person" as const, path: "/usr/local/bin/agent", version }),
    needsSignIn: () => false,
    signedOut: Effect.void,
    ready: Effect.sync(here),
    prepare,
    probe: typeof probe === "function" ? probe : () => probe,
    changed: () => {},
    log: (text: string) => logs.push(text),
    random: () => 0,
  };
  return { owner: yield* engineOptions(folder, "claude", version, deps), home: folder, deps, logs };
});
const start = { folder: "/tmp", mode: "default" };
/** The person's use of the engine, as their send is. */
const USE = usedFor("send");

it.effect("a helper can start with a model added after its catalogue was saved", () =>
  Effect.gen(function* () {
    const fresh = {
      ...offered,
      options: [
        {
          id: "model",
          name: "Model",
          current: "qwen",
          values: [{ value: "qwen", name: "Qwen local" }],
        },
      ],
    };
    const { owner } = yield* make(Effect.succeed(fresh));
    yield* owner.observe(offered);
    const h = yield* helperHarness({ held: offered.options, catalogue: owner });
    const started = yield* call(h, "new-model", {
      engine: "pi",
      description: "Local notes",
      prompt: "Write notes",
      choices: { model: "qwen" },
    });
    expect(started.failed, started.text).toBe(false);
    expect(h.made.get(started.id)?.start.choices).toEqual({ model: "qwen" });
    const absent = yield* call(h, "absent-model", {
      engine: "pi",
      description: "Absent notes",
      prompt: "Write notes",
      choices: { model: "absent" },
    });
    expect(absent.failed, absent.text).toBe(true);
    expect(absent.text).toContain("Pi has no model absent");
    expect(h.made.size).toBe(1);
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a missing model refreshes the saved catalogue once, including providers signed out meanwhile",
  () =>
    Effect.gen(function* () {
      let probes = 0;
      const fresh = {
        ...offered,
        options: [
          {
            id: "model",
            name: "Model",
            current: "qwen",
            values: [{ value: "qwen", name: "Qwen local" }],
          },
        ],
      };
      const { owner, home } = yield* make(
        Effect.sync(() => {
          probes++;
          return fresh;
        }),
      );
      yield* owner.observe(offered);
      expect((yield* owner.read(USE, "opus"))?.options).toEqual(offered.options);
      expect(probes).toBe(0);
      expect((yield* owner.read(USE, "qwen"))?.options).toEqual(fresh.options);
      expect(probes).toBe(1);
      expect((yield* loadEngineOptions(home, "claude"))?.advertised?.options).toEqual(
        fresh.options,
      );
      expect((yield* owner.read(USE, "absent"))?.options).toEqual(fresh.options);
      expect(probes).toBe(2);
      expect((yield* owner.refresh()).options).toEqual(fresh.options);
      expect(probes).toBe(3);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "catalogue discovery keeps the driver's defaults, apart from current choices, through storage",
  () =>
    Effect.gen(function* () {
      const options = [
        {
          id: "model",
          name: "Model",
          current: "sonnet",
          default: "opus",
          values: [
            { value: "opus", name: "Opus" },
            { value: "sonnet", name: "Sonnet" },
          ],
        },
        {
          id: "effort",
          name: "Effort",
          current: "low",
          default: "high",
          values: [
            { value: "low", name: "Low" },
            { value: "high", name: "High" },
          ],
        },
        {
          id: "fast",
          name: "Fast",
          current: "on",
          values: [
            { value: "on", name: "On" },
            { value: "off", name: "Off" },
          ],
        },
      ];
      const { driver } = yield* fakeEngine({ catalogue: { ...catalogue, options } });
      const { owner, home } = yield* make(probeOptions(driver, start));
      expect((yield* owner.read(USE)).options).toEqual(options);
      expect((yield* loadEngineOptions(home, "claude"))?.advertised?.options).toEqual(options);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "concurrent reads discover once, close the adapter and keep options across restarts",
  () =>
    Effect.gen(function* () {
      const { driver: engine } = yield* fakeEngine({ catalogue });
      let discoveries = 0;
      let released = false;
      const discovery = Effect.scoped(
        Effect.acquireRelease(
          Effect.sync(() => {
            discoveries += 1;
          }),
          () =>
            Effect.sync(() => {
              released = true;
            }),
        ).pipe(Effect.andThen(probeOptions(engine, start))),
      );
      const gate = yield* Deferred.make<void>();
      const { owner, home, deps } = yield* make(
        Deferred.await(gate).pipe(Effect.andThen(discovery)),
      );
      const one = yield* owner.read(USE).pipe(Effect.forkScoped);
      const two = yield* owner.read(USE).pipe(Effect.forkScoped);
      yield* Deferred.succeed(gate, undefined);
      const first = yield* Fiber.join(one);
      expect(yield* Fiber.join(two)).toEqual(first);
      expect(first.options[0]).toMatchObject({ id: "model", current: "opus" });
      expect(first.mode?.current).toBe(start.mode);
      expect(discoveries).toBe(1);
      expect(released).toBe(true);
      const restarted = yield* engineOptions(home, "claude", "1", deps);
      yield* restarted.load();
      expect(yield* restarted.read(USE)).toEqual(first);
      expect(discoveries).toBe(1);
    }).pipe(Effect.provide(wholeFiles)),
);
it.effect("an absent engine refuses and installation invalidates a same-version catalogue", () =>
  Effect.gen(function* () {
    const { driver: engine } = yield* fakeEngine({
      catalogue: {
        ...catalogue,
        options: [
          {
            id: "model",
            name: "Model",
            current: "sonnet",
            values: [{ value: "sonnet", name: "Sonnet" }],
          },
        ],
      },
    });
    const { home, deps } = yield* make(probeOptions(engine, start));
    let installed = false;
    const owner = yield* engineOptions(home, "claude", "1", {
      ...deps,
      program: () => ({ by: "person" as const, path: "/usr/local/bin/agent", version: "1" }),
      installed: () => installed,
    });
    expect(yield* Effect.flip(owner.read(USE))).toMatchObject({
      code: "ENGINE_OPTIONS_NEED_SETUP",
    });

    yield* owner.observe(offered);
    installed = true;
    yield* owner.installed();
    expect((yield* owner.read(USE)).options[0]?.current).toBe("sonnet");
  }).pipe(Effect.provide(wholeFiles)),
);
it.effect("a changed version discards the old advertised values", () =>
  Effect.gen(function* () {
    const { owner, home, deps } = yield* make(Effect.succeed({ options: [] }));
    yield* owner.observe(offered);
    const upgraded = yield* engineOptions(home, "claude", "2", deps);
    yield* upgraded.load();
    expect(yield* upgraded.read(USE)).toEqual({ options: [] });
  }).pipe(Effect.provide(wholeFiles)),
);
it.effect("failed discovery stays visible and retries only after the backoff", () =>
  Effect.gen(function* () {
    let attempts = 0;

    const { driver: ready } = yield* fakeEngine({ catalogue });
    const { owner, logs } = yield* make(
      Effect.suspend(() =>
        attempts++ === 0
          ? Effect.fail(new EngineStartFailed({ message: "It couldn't start" }))
          : probeOptions(ready, start),
      ),
    );
    expect(yield* Effect.flip(owner.read(USE))).toMatchObject({
      code: "ENGINE_OPTIONS_FAILED",
      agentGuidance: expect.any(String),
    });
    expect(owner.view).toMatchObject({
      state: "failed",
      problem: { code: "ENGINE_OPTIONS_FAILED" },
    });
    expect(logs.join("\n")).toContain("It couldn't start");
    yield* Effect.flip(owner.read(USE));
    expect(attempts).toBe(1);
    yield* TestClock.adjust(5000);
    expect((yield* owner.read(USE)).options.length).toBeGreaterThan(0);
    expect(owner.view).toBeUndefined();
  }).pipe(Effect.provide(wholeFiles)),
);
for (const engine of ["pi", "codex"] as const)
  it.effect(
    `${engine}: a signed-out probe asks for sign-in until identity changes, without backoff`,
    () =>
      Effect.gen(function* () {
        const home = yield* Effect.promise(() => tempFolder("signed-out-options"));
        let signedIn = false;
        let probes = 0;
        const service = yield* makeEngine({
          shown: { by: "person", version: "1", path: "/usr/local/bin/agent" },
          get: {
            by: "installer",
            command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
          },
          engine,
          install: () => Effect.succeed("1"),
          identity: Effect.sync(() => ({ signedIn })),
          reconnect: Effect.void,
          changed: () => {},
          log: () => {},
        });
        yield* service.installEngine();
        const owner = yield* engineOptions(home, engine, "1", {
          program: () => ({ by: "person" as const, path: "/usr/local/bin/agent", version: "1" }),
          installed: () => service.installed,
          needsSignIn: () => service.view.identity?.signedIn === false,
          signedOut: service.identified({ signedIn: false }),
          ready: Effect.succeed(true),
          prepare: () => Effect.void,
          probe: () =>
            Effect.suspend(() => {
              probes += 1;
              return signedIn
                ? Effect.succeed(offered)
                : Effect.fail(new EngineSignedOut({ message: "No provider" }));
            }),
          changed: () => {},
          log: () => {},
        });
        const failure = yield* Effect.flip(owner.installed());
        expect(service.view.identity).toEqual({ signedIn: false });
        expect(failure).toMatchObject({
          code: "ENGINE_OPTIONS_NEED_SETUP",
          guidance: expect.stringContaining("Sign in"),
        });
        expect(failure).not.toHaveProperty("retryAt");
        expect(owner.view).toBeUndefined();
        // A second press and time passing cannot fix a missing sign-in.
        expect(yield* Effect.flip(owner.read(USE))).toMatchObject({ code: failure.code });
        yield* TestClock.adjust(300_000);
        yield* Effect.flip(owner.read(USE));
        expect(probes).toBe(1);
        signedIn = true;
        yield* service.identify;
        expect(yield* owner.read(USE)).toEqual(offered);
        expect(probes).toBe(2);
      }).pipe(Effect.provide(wholeFiles)),
  );

it.effect("a real session supersedes the probe and keeps its own catalogue", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const { owner, home, deps } = yield* make(
      Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
    );
    const reading = yield* owner.read(USE).pipe(Effect.forkScoped);
    yield* Deferred.await(started);
    yield* owner.observe(offered);
    expect(yield* Fiber.join(reading)).toEqual(offered);
    const restarted = yield* engineOptions(home, "claude", "1", deps);
    yield* restarted.load();
    expect(yield* restarted.read(USE)).toEqual(offered);
  }).pipe(Effect.provide(wholeFiles)),
);
it.effect("closing discovery ends an adapter still starting its session", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    let ended = false;
    const { owner } = yield* make(
      Effect.scoped(
        Effect.acquireRelease(Deferred.succeed(started, undefined), () =>
          Effect.sync(() => {
            ended = true;
          }),
        ).pipe(Effect.andThen(Effect.never)),
      ),
    );
    const reading = yield* owner.read(USE).pipe(Effect.flip, Effect.forkScoped);
    yield* Deferred.await(started);
    yield* owner.close();
    expect(yield* Fiber.join(reading)).toMatchObject({ code: "AGENTS_UNAVAILABLE" });
    expect(ended).toBe(true);
  }).pipe(Effect.provide(wholeFiles)),
);
it.effect("an invalid saved catalogue is treated as absent and rewritten on the next read", () =>
  Effect.gen(function* () {
    const { owner, home, deps } = yield* make(Effect.succeed(offered));
    yield* owner.observe(offered);
    const path = join(home, "agent", "claude", "options.json");
    const invalid = '{"version":"1","advertised":{"options":[],"extra":true}}';
    yield* Effect.promise(() => writeFile(path, invalid));
    const next = yield* engineOptions(home, "claude", "1", deps);
    yield* next.load();
    expect(next.held).toBeUndefined();
    expect(yield* next.read(USE)).toEqual(offered);
    expect(yield* loadEngineOptions(home, "claude")).toEqual({ version: "1", advertised: offered });
  }).pipe(Effect.provide(wholeFiles)),
);
it.effect("a catalogue that cannot be saved refuses instead of serving old values", () =>
  Effect.gen(function* () {
    const { owner, home } = yield* make(Effect.succeed(offered));
    yield* owner.observe(offered);
    const path = join(home, "agent", "claude", "options.json");
    yield* Effect.promise(async () => {
      await rm(path);
      await mkdir(path);
    });
    yield* owner.observe({ options: [] });
    expect(yield* Effect.flip(owner.read(USE))).toMatchObject({ code: "ENGINE_OPTIONS_FAILED" });
    expect(owner.view).toMatchObject({ state: "failed" });
  }).pipe(Effect.provide(wholeFiles)),
);
it.effect("a replacement probe waits for the previous adapter to end", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const ending = yield* Deferred.make<void>();
    const released = yield* Deferred.make<void>();
    let attempts = 0;
    const { driver: next } = yield* fakeEngine({ catalogue });
    const { owner } = yield* make(
      Effect.suspend(() => {
        if (attempts++ > 0)
          return Deferred.await(released).pipe(Effect.andThen(probeOptions(next, start)));
        return Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.ensuring(
            Deferred.await(ending).pipe(Effect.andThen(Deferred.succeed(released, undefined))),
          ),
        );
      }),
    );
    const first = yield* owner.read(USE).pipe(Effect.forkScoped);
    yield* Deferred.await(started);
    const updated = yield* owner.installed().pipe(Effect.forkScoped);
    yield* Deferred.succeed(ending, undefined);
    yield* Fiber.join(updated);
    yield* Fiber.join(first);
    expect((yield* owner.read(USE)).options[0]?.current).toBe("opus");
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect("a discovery defect reaches readers without becoming a cached failure", () =>
  Effect.gen(function* () {
    const { owner } = yield* make(Effect.die(new Error("Unexpected discovery bug")));
    const exit = yield* Effect.exit(owner.read(USE));
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) expect(Cause.hasDies(exit.cause)).toBe(true);
    expect(owner.view).toMatchObject({ state: "failed" });
    if (owner.view?.state === "failed") expect(owner.view.problem.code).toBeUndefined();
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect("a catalogue or session carrying the removed cost field is refused as unreadable", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("engine-options-cost"));
    const values = [{ value: "provider/model-a", name: "Model A", cost: 6 }];
    const advertised = {
      options: [{ id: "model", name: "Model", current: values[0]?.value, values }],
    };
    yield* Effect.promise(() => mkdir(join(home, "agent", "pi"), { recursive: true }));
    yield* Effect.promise(() =>
      writeFile(
        join(home, "agent", "pi", "options.json"),
        JSON.stringify({ version: "1.5.0", advertised }),
      ),
    );
    expect(yield* Effect.flip(loadEngineOptions(home, "pi"))).toMatchObject({
      code: "HOME_FILE_UNREADABLE",
    });
    const session = join(home, "agent", "session.pi.json");
    yield* Effect.promise(() =>
      writeFile(session, JSON.stringify({ origin: { kind: "fresh" }, choices: {}, advertised })),
    );
    expect(yield* Effect.flip(loadSession(session))).toMatchObject({
      code: "HOME_FILE_UNREADABLE",
    });
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "an unreadable options.json cache is treated as absent by catalogue.load() and overwritten on the next probe",
  () =>
    Effect.gen(function* () {
      for (const bad of [
        JSON.stringify({
          version: "1.5.0",
          advertised: {
            options: [
              {
                id: "model",
                name: "Model",
                current: "provider/model-a",
                values: [{ value: "provider/model-a", name: "Model A", cost: 6 }],
              },
            ],
          },
        }),
        "{ broken json",
      ]) {
        const home = yield* Effect.promise(() => tempFolder("engine-options-bad-cache"));
        yield* Effect.promise(() => mkdir(join(home, "agent", "pi"), { recursive: true }));
        yield* Effect.promise(() => writeFile(join(home, "agent", "pi", "options.json"), bad));
        const logged: string[] = [];
        const catalogue = yield* engineOptions(home, "pi", "1.5.0", {
          program: () => ({ by: "person" as const, path: "/usr/local/bin/pi", version: "1.5.0" }),
          installed: () => true,
          needsSignIn: () => false,
          signedOut: Effect.void,
          ready: Effect.succeed(true),
          prepare: () => Effect.void,
          probe: () => Effect.succeed(offered),
          changed: () => {},
          log: (text) => logged.push(text),
        });
        yield* catalogue.load();
        expect(catalogue.held).toBeUndefined();
        expect(logged.length).toBeGreaterThan(0);
        expect(yield* catalogue.read("listing")).toEqual(offered);
        expect(yield* loadEngineOptions(home, "pi")).toEqual({
          version: "1.5.0",
          advertised: offered,
        });
      }
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a held catalogue answers before the sign-in check ends, a sign-in that turns out gone corrects the next read, and with none held the check comes first",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("engine-options"));
      let signedOut = false;
      const catalogue = yield* engineOptions(home, "claude", "1", {
        program: () => ({ by: "person" as const, path: "/usr/local/bin/agent", version: "1" }),
        installed: () => true,
        needsSignIn: () => signedOut,
        signedOut: Effect.void,
        ready: Effect.succeed(true),
        prepare: () => Effect.void,
        probe: () => Effect.succeed(offered),
        changed: () => {},
        log: () => {},
      });
      // The check starts the engine and says who is signed in: here it waits.
      const checked = yield* Deferred.make<void>();
      const checks: Fiber.Fiber<void>[] = [];
      const scope = yield* Effect.scope;
      const behindWith = (check: Effect.Effect<void>) =>
        Effect.map(Effect.forkIn(check, scope), (fiber) => void checks.push(fiber));
      // Nothing held yet: the read waits for the check.
      const first = yield* heldFirst(
        catalogue,
        {
          installed: true,
          identify: Deferred.await(checked),
          behind: Effect.die("Nothing is held yet"),
        },
        USE,
      ).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      expect(first.pollUnsafe()).toBeUndefined();
      yield* Deferred.succeed(checked, undefined);
      expect((yield* Fiber.join(first)).options[0]?.id).toBe("model");
      // Held now: answered while the check behind it still runs.
      const again = yield* Deferred.make<void>();
      const held = yield* heldFirst(
        catalogue,
        {
          installed: true,
          identify: Effect.die("A held answer doesn't wait for the check"),
          behind: behindWith(
            Deferred.await(again).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  signedOut = true;
                }),
              ),
            ),
          ),
        },
        USE,
      );
      expect(held.options[0]?.id).toBe("model");
      expect(checks).toHaveLength(1);
      // The check finds nobody signed in: the next read says so.
      yield* Deferred.succeed(again, undefined);
      yield* Fiber.join(checks[0] as Fiber.Fiber<void>);
      const refused = yield* Effect.flip(catalogue.read(USE));
      expect(refused).toMatchObject({ _tag: "ENGINE_OPTIONS_NEED_SETUP", needs: "signIn" });
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "an older Pi whose choices fail names the version and asks for an update, never a timed retry",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("older-pi-options"));
      const owner = yield* engineOptions(home, "pi", "0.65.0", {
        installed: () => true,
        program: () => ({
          by: "person",
          version: "0.65.0",
          path: "~/bin/pi",
          older: {
            line: "Pi 0.65.0 is older than this Matter was tried with (1.5.0)",
            update: false,
          },
        }),
        needsSignIn: () => false,
        signedOut: Effect.void,
        ready: Effect.succeed(true),
        prepare: () => Effect.void,
        probe: () => Effect.fail(new EngineStartFailed({ message: "Pi didn't start" })),
        changed: () => {},
        log: () => {},
        random: () => 0,
      });
      const failure = yield* Effect.flip(owner.read(USE));
      expect(failure.message).toContain("Pi 0.65.0 is older");
      expect(failure.message.startsWith("Update it the way you installed it.")).toBe(true);
      expect(failure.guidance).toBeUndefined();
      expect(owner.view).toMatchObject({
        state: "failed",
        problem: { message: failure.message },
      });
    }).pipe(Effect.provide(wholeFiles)),
);

/** What the engine needs first, as a test drives it: here once readied,
 * each readying heard with its use; `fails` its failure while set. */
function readying(options: { here?: boolean } = {}) {
  const state = {
    here: options.here ?? false,
    readied: [] as Use[],
    fails: undefined as FirstUseFailed | undefined,
    gate: undefined as Deferred.Deferred<void> | undefined,
  };
  return {
    state,
    here: () => state.here,
    prepare: (use: Use) =>
      Effect.gen(function* () {
        state.readied.push(use);
        if (state.gate) yield* Deferred.await(state.gate);
        if (state.fails) return yield* Effect.fail(state.fails);
        state.here = true;
      }),
  };
}

it.effect(
  "while what the engine needs first isn't here, a listing answers at once, reading and keeping nothing; the person's use readies it, then reads",
  () =>
    Effect.gen(function* () {
      let probes = 0;
      const first = readying();
      const { owner } = yield* make(
        () =>
          Effect.sync(() => {
            probes += 1;
            return offered;
          }),
        "1",
        undefined,
        first.here,
        first.prepare,
      );
      for (const _ of [1, 2, 3])
        expect(yield* Effect.flip(owner.read("listing"))).toMatchObject({
          code: "ENGINE_OPTIONS_UNTIL_USED",
          message: "Claude's choices appear once a conversation on it starts.",
        });
      expect(yield* Effect.flip(owner.refresh())).toMatchObject({
        code: "ENGINE_OPTIONS_UNTIL_USED",
      });
      expect([probes, first.state.readied]).toEqual([0, []]);
      expect(owner.view).toBeUndefined();
      expect(owner.held).toBeUndefined();
      expect((yield* owner.read(USE)).options).toEqual(offered.options);
      expect([probes, first.state.readied]).toEqual([1, [USE]]);
      // Listed after, as Settings is once it has been used.
      expect((yield* owner.read("listing")).options).toEqual(offered.options);
      expect([probes, first.state.readied]).toEqual([1, [USE]]);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a catalogue held for the program's version is no sign the SDK is here: a choice of it readies first, once, and a listing readies nothing",
  () =>
    Effect.gen(function* () {
      // Read before, with its SDK; then an update pinned a newer one, not here yet.
      const { home } = yield* make(Effect.succeed(offered));
      const { owner } = yield* make(Effect.succeed(offered), "1", home);
      yield* owner.read("listing");
      const first = readying();
      const { owner: after } = yield* make(
        Effect.die("The held catalogue answers"),
        "1",
        home,
        first.here,
        first.prepare,
      );
      yield* after.load();
      expect(after.held?.options).toEqual(offered.options);
      expect((yield* after.read("listing")).options).toEqual(offered.options);
      expect(first.state.readied).toEqual([]);
      const chosen = usedFor("choose");
      expect((yield* after.read(chosen)).options).toEqual(offered.options);
      expect(first.state.readied).toEqual([chosen]);
      // Readied, the next use asks nothing more.
      yield* after.read(usedFor("send"));
      expect(first.state.readied).toEqual([chosen]);
      yield* owner.close();
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a use's readying that fails is answered, in its own words, to that read alone, held catalogue or not, and kept nowhere: a listing still says the choices come with use, and the next use tries again",
  () =>
    Effect.gen(function* () {
      const first = readying();
      first.state.fails = new FirstUseFailed({
        cause: new EngineStartFailed({
          message: "Claude's download from registry.npmjs.org stopped before it was whole",
          guidance: "Check your connection, then try again.",
        }),
      });
      const { owner } = yield* make(
        Effect.succeed(offered),
        "1",
        undefined,
        first.here,
        first.prepare,
      );
      yield* owner.observe(offered);
      const words = {
        code: "ENGINE_OPTIONS_NOT_READIED",
        message: "Claude's download from registry.npmjs.org stopped before it was whole.",
        guidance: "Check your connection, then try again.",
      };
      expect(yield* Effect.flip(owner.read(USE))).toMatchObject(words);
      expect(yield* Effect.flip(owner.read(usedFor("choose")))).toMatchObject(words);
      // The catalogue holds nothing of it: its view says none, and what it held stands.
      expect(owner.view).toBeUndefined();
      expect((yield* owner.read("listing")).options).toEqual(offered.options);
      // No wait before the next: the person's Try again readies again.
      first.state.fails = undefined;
      expect((yield* owner.read(usedFor("try-again"))).options).toEqual(offered.options);
      expect(first.state.readied).toHaveLength(3);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect("nobody signed in, a use's readying is the engine's sign-in, not a failure kept", () =>
  Effect.gen(function* () {
    let signedOut = 0;
    const folder = yield* Effect.promise(() => tempFolder("engine-options"));
    const owner = yield* engineOptions(folder, "claude", "1", {
      installed: () => true,
      program: () => ({ by: "person" as const, path: "/usr/local/bin/agent", version: "1" }),
      needsSignIn: () => false,
      signedOut: Effect.sync(() => {
        signedOut += 1;
      }),
      ready: Effect.succeed(false),
      prepare: () =>
        Effect.fail(new FirstUseFailed({ cause: new EngineSignedOut({ message: "Signed out" }) })),
      probe: () => Effect.die("Nothing is read before someone signs in"),
      changed: () => {},
      log: () => {},
      random: () => 0,
    });
    expect(yield* Effect.flip(owner.read(USE))).toMatchObject({
      code: "ENGINE_OPTIONS_NEED_SETUP",
      needs: "signIn",
    });
    expect(signedOut).toBe(1);
    expect(owner.view).toBeUndefined();
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a listing that joins a use's read under way takes its answer, and starts no read of its own",
  () =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>();
      let probes = 0;
      const { owner } = yield* make(() =>
        Effect.gen(function* () {
          probes += 1;
          yield* Deferred.await(release);
          return offered;
        }),
      );
      const use = yield* owner.read(USE).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      const listing = yield* owner.read("listing").pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Deferred.succeed(release, undefined);
      expect((yield* Fiber.join(listing)).options).toEqual(offered.options);
      expect((yield* Fiber.join(use)).options).toEqual(offered.options);
      expect(probes).toBe(1);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a listing whose engine turns out to need its first use after all answers so, and keeps nothing",
  () =>
    Effect.gen(function* () {
      let probes = 0;
      const { owner } = yield* make(() =>
        Effect.suspend(() => {
          probes += 1;
          return Effect.fail(new EngineUntilUsed({ message: "Not until used" }));
        }),
      );
      expect(yield* Effect.flip(owner.read("listing"))).toMatchObject({
        code: "ENGINE_OPTIONS_UNTIL_USED",
      });
      expect(owner.view).toBeUndefined();
      yield* Effect.flip(owner.read("listing"));
      expect(probes).toBe(2);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect("a session on the engine gives its choices to listings, with nothing here to read", () =>
  Effect.gen(function* () {
    const { owner } = yield* make(Effect.die("A session gives these"), "1", undefined, () => false);
    yield* Effect.flip(owner.read("listing"));
    yield* owner.observe(offered);
    expect((yield* owner.read("listing")).options).toEqual(offered.options);
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a Pi too old for Matter's flags surfaces the driver's ENGINE_TOO_OLD message on screen without retrying",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("too-old-pi-options"));
      let probes = 0;
      const launcher = EngineLauncher.of({
        launch: () => Effect.die("old Pi must not launch"),
      });
      const driver = yield* piDriver({
        binary: "/pi",
        version: "0.65.0",
        env: {},
        sessions: "/sessions",
      }).pipe(Effect.provideService(EngineLauncher, launcher));
      const owner = yield* engineOptions(home, "pi", "0.65.0", {
        installed: () => true,
        program: () => ({
          by: "person",
          version: "0.65.0",
          path: "~/bin/pi",
          older: {
            line: "Pi 0.65.0 is older than this Matter was tried with (1.5.0)",
            update: false,
          },
        }),
        needsSignIn: () => false,
        signedOut: Effect.void,
        ready: Effect.succeed(true),
        prepare: () => Effect.void,
        probe: () =>
          Effect.suspend(() => {
            probes += 1;
            return probeOptions(driver, { folder: home, mode: "read-only" });
          }),
        changed: () => {},
        log: () => {},
      });
      const first = yield* Effect.flip(owner.read("listing"));
      expect(first).toMatchObject({
        code: "ENGINE_TOO_OLD",
        message: "Pi 0.65.0 is older than 1.1.0, the oldest Matter runs",
        guidance: "Update it the way you installed it.",
      });
      expect(owner.view).toEqual({
        state: "failed",
        problem: {
          code: "ENGINE_TOO_OLD",
          message: first.message,
          guidance: "Update it the way you installed it.",
          report: expect.any(String),
        },
      });
      // Stays failed without launching again even long after ordinary backoff.
      yield* TestClock.adjust("1 hour");
      expect(yield* Effect.flip(owner.read("listing"))).toBe(first);
      expect(probes).toBe(1);
    }).pipe(Effect.provide(wholeFiles)),
);
