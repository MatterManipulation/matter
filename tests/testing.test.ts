// @matter/testing's own promises, beyond what the host's tests prove with it:
// how a test stands in for the person, reads an agent's raw result, and keeps
// the quark off the person's files.

import { watch } from "node:fs";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import { defineService, publicInterface } from "@matter/sdk";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { ReadFailed } from "../src/sdk/build/effects.ts";
import { GenerateLimited } from "../src/sdk/failures.ts";
import { servedBy } from "../src/testing/hosted-calls.ts";
import { sourceKey } from "../src/testing/hosted-home.ts";
import { runQuark } from "../src/testing/index.ts";
import { Probe } from "./fixtures/testing-probe/src/service.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";

const folder = "tests/fixtures/testing-probe";

/** The quark's own log once it holds `words`: read again at each change of
 * its folder, so the test waits for the write itself. */
const untilWritten = (log: string, words: string) =>
  Effect.callback<string>((resume) => {
    const check = () =>
      void readFile(log, "utf8").then(
        (text) => text.includes(words) && resume(Effect.succeed(text)),
        () => {},
      );
    const watcher = watch(dirname(log), check);
    check();
    return Effect.sync(() => watcher.close());
  });

it.live("a defect in work the quark detached, whose end nobody reads, is in its own log", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    const log = join(dirname(dirname(quark.dataDir)), "logs", "testing-probe.quark.log");
    yield* quark.call(Probe.breakAway);
    const text = yield* untilWritten(log, "The detached work broke.");
    expect(text.match(/A fiber of the quark's died/g)).toHaveLength(1);
  }),
);

it.live("calls that end unexpectedly at once each carry their own cause from the quark's log", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    const causes = Array.from({ length: 12 }, (_, at) => `unique-cause-${at}`);
    const windows = yield* Effect.forEach(
      causes,
      (cause) => Effect.flip(quark.call(Probe.brokenWith, { cause })),
      { concurrency: "unbounded" },
    );
    for (const [at, failure] of windows.entries()) expect(failure.message).toContain(causes[at]);
    const agents = yield* Effect.forEach(
      causes.slice(0, 4),
      (cause) => Effect.exit(quark.agent.call(Probe.brokenWith, { cause })),
      { concurrency: "unbounded" },
    );
    for (const [at, exit] of agents.entries())
      expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain(causes[at]);
  }),
);

it.live("binary fixtures keep their bytes across a restart", () =>
  Effect.gen(function* () {
    const bytes = new Uint8Array([0, 255, 128, 13, 10]);
    const quark = yield* runQuark({ folder, data: { "image.bin": bytes } });
    const read = Effect.promise(() => readFile(join(quark.dataDir, "image.bin")));
    expect(new Uint8Array(yield* read)).toEqual(bytes);
    yield* quark.restart;
    expect(new Uint8Array(yield* read)).toEqual(bytes);
  }),
);

it.live("a test answers each card as the person, and reads what was asked and what they said", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      folder,
      permissions: { ask: true },
      answer: ({ title }) => (title === "Go on?" ? "confirmed" : "cancelled"),
    });
    expect(yield* quark.call(Probe.ask, { title: "Go on?" })).toBe("done");
    expect((yield* Effect.flip(quark.agent.call(Probe.ask, { title: "Stop?" })))._tag).toBe(
      "DECLINED",
    );
    expect(quark.asked).toEqual([
      { input: { title: "Go on?", confirmLabel: "Go", rows: [] }, answer: "confirmed" },
      { input: { title: "Stop?", confirmLabel: "Go", rows: [] }, answer: "cancelled" },
    ]);
    // Turned off, the action asks nobody.
    yield* quark.permit("ask", false);
    yield* Effect.flip(quark.call(Probe.ask, { title: "Again?" }));
    expect(quark.asked).toHaveLength(2);
  }),
);

it.live(
  "the quark under test keeps what a tool would write in the person's home in the test's folder",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({ folder });
      for (const name of [
        "HISTFILE",
        "AWS_CONFIG_FILE",
        "GIT_CONFIG_GLOBAL",
        "GIT_CONFIG_SYSTEM",
      ]) {
        const path = yield* quark.call(Probe.variable, { name });
        // The data folder and the person's stand-in share the test's root.
        expect(path?.startsWith(dirname(dirname(dirname(quark.dataDir))))).toBe(true);
      }
    }),
);

it.live("hosted generation takes its answer from the script and keeps coded failures", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      folder,
      generate: ({ purpose, prompt }) => Effect.succeed(`${purpose}: ${prompt}`),
    });
    expect(yield* quark.call(Probe.title)).toBe("Title: Name this note");
    const limited = yield* runQuark({
      folder,
      generate: () => Effect.fail(new GenerateLimited({ resetsAt: 42 })),
    });
    expect(yield* Effect.flip(limited.call(Probe.title))).toMatchObject({
      code: "GENERATE_LIMITED",
      resetsAt: 42,
    });
  }),
);

it.live("what a build keeps in a quark's scratch folder is none of its source", () =>
  Effect.gen(function* () {
    const copy = join(yield* Effect.promise(() => tempFolder("scratch-quark")), "greeter");
    yield* Effect.promise(() =>
      cp(resolve("tests/fixtures/greeter"), copy, { recursive: true, filter: sourceOnly }),
    );
    const before = yield* sourceKey(copy);
    // As another test process's build of the same folder leaves it mid-way.
    const scratch = join(copy, ".matter-build");
    yield* Effect.promise(() => mkdir(scratch, { recursive: true }));
    yield* Effect.promise(() => writeFile(join(scratch, "greeter-declarations-1.mjs"), ""));
    expect(yield* sourceKey(copy)).toBe(before);
    yield* Effect.promise(() => writeFile(join(copy, "src", "added.ts"), ""));
    expect(yield* sourceKey(copy)).not.toBe(before);
  }),
);

it("a failed read says its cause's words, also from the plain copy a test runner makes of it", () => {
  const copy: unknown = Object.assign(Object.create(null), { message: "no such file" });
  expect(new ReadFailed({ cause: copy }).message).toBe("no such file");
  expect(new ReadFailed({ cause: new Error("no such file") }).message).toBe("no such file");
});

const members = { v1: { read: { output: Schema.Int } } };
const CounterA = publicInterface({ provider: "provider-a", name: "counter" }, members);
const CounterB = publicInterface({ provider: "provider-b", name: "counter" }, members);
const Own = defineService("own", { read: { output: Schema.Int } });
const Tools = defineService("tools", { read: { output: Schema.Int } });

const hosted = (id: string, ...routes: string[]) => ({
  manifest: { id, services: Object.fromEntries(routes.map((route) => [route, {}])) },
});
const tally = hosted("tally", "tally.own");
const providerA = hosted("provider-a", "provider-a.counter@1", "provider-a.tools");
const providerB = hosted("provider-b", "provider-b.counter@1");
const served = (
  ref: { service: string; provider?: string },
  installed = [tally, providerA, providerB],
) => servedBy(tally as never, installed as never, ref);

it("a contract version's ref reaches its own provider, whichever quark was installed first", () => {
  expect(served(CounterA.v1.read)).toEqual({ quark: "provider-a", route: "provider-a.counter@1" });
  expect(served(CounterB.v1.read)).toEqual({ quark: "provider-b", route: "provider-b.counter@1" });
  expect(served(CounterB.v1.read, [tally, providerB, providerA]).quark).toBe("provider-b");
  expect(() => served(CounterB.v1.read, [tally, providerA])).toThrow(
    /provider-b isn't in this test/,
  );
});

it("a quark's own service's ref is the quark's under test, or the one beside it that serves it", () => {
  expect(served(Own.read)).toEqual({ quark: "tally", route: "tally.own" });
  expect(served(Tools.read)).toEqual({ quark: "provider-a", route: "provider-a.tools" });
  const also = hosted("provider-c", "provider-c.tools");
  expect(() => served(Tools.read, [tally, providerA, also])).toThrow(/provider-a and provider-c/);
});
