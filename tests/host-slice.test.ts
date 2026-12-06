import { existsSync, watch } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type { InstalledQuark } from "../src/home/registry.ts";
import { quarkDataDir } from "../src/quark-host/data-folder.ts";
import { QUARK_CALLS_IN_FLIGHT } from "../src/quark-host/process-protocol.ts";
import { windowPort } from "../src/renderer/window-port.ts";
import { QUARK_LIMITS } from "../src/sdk/limits.ts";
import type { LiveFrame, LiveUpdate } from "../src/sdk/live-frame.ts";
import { portBinding } from "../src/sdk/window/atoms.ts";
import { hostedHome } from "../src/testing/hosted-home.ts";
import { runQuark } from "../src/testing/index.ts";
import { bridgeForHost } from "./bridge-fixture.ts";
import { Greeter } from "./fixtures/greeter/src/service.ts";
import { Probe } from "./fixtures/host-probe/src/service.ts";
import { type QuarkHost, testHost } from "./host-fixture.ts";
import { callNow } from "./page-call.ts";

const folder = "tests/fixtures/host-probe";

it.live("a handler that ignores its cancellation keeps its place until it ends", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    const calls = yield* Effect.forEach(Array.from({ length: QUARK_CALLS_IN_FLIGHT }), () =>
      Effect.forkScoped(quark.call(Probe.stubborn)),
    );
    yield* quark.until(Probe.state, (state) => state.entered === QUARK_CALLS_IN_FLIGHT);
    // Its callers stop waiting; the handlers run on.
    yield* Fiber.interruptAll(calls);
    const refused = yield* Effect.flip(quark.call(Probe.stubborn));
    expect(refused._tag).toBe("QUARK_BUSY");
    yield* Effect.promise(() => writeFile(join(quark.dataDir, "open"), ""));
    yield* quark.until(Probe.state, (state) => state.left === QUARK_CALLS_IN_FLIGHT);
    yield* quark.call(Probe.stubborn);
    expect((yield* quark.read(Probe.state)).left).toBe(QUARK_CALLS_IN_FLIGHT + 1);
  }),
);

/** A home of the test's own with the quark in `source` built (once in this
 * file) and installed, as `runQuark` makes one. */
const installed = (source: string) =>
  hostedHome({ folder: source }).pipe(
    Effect.map(({ home, installed: quarks }) => ({ home, quarks })),
  );

/** A host that runs `quarks`, stopped as the test's scope ends. */
const hostOf = (quarks: InstalledQuark[], home: string) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const host = testHost(quarks, home);
      await host.start();
      return host;
    }),
    (host) => Effect.promise(() => host.dispose()),
  );

it.live("a call's change reaches the window before the call's answer does", () =>
  Effect.gen(function* () {
    const { home, quarks } = yield* installed("tests/fixtures/greeter");
    const host = yield* hostOf(quarks, home);
    const frames: LiveFrame[] = [];
    host.subscribeServices((update) => {
      if ("frame" in update) frames.push(update.frame);
    });
    expect(host.watch("greeter", "greeter.greeter", "state", "greeting").ok).toBe(true);
    const answered = yield* Effect.promise(() =>
      callNow(host, "greeter", {
        service: "greeter.greeter",
        member: "greet",
        input: { name: "Ada" },
      }).then((answer) => ({ answer, seen: frames.length })),
    );
    expect(answered).toEqual({ answer: "Hello, Ada!", seen: 2 });
  }),
);

it.live(
  "an agent reads the value then attachments in order; direct calls read only the value",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({ folder: "tests/fixtures/greeter" });
      const result = yield* quark.agent.mcp("matter_greeter_screenshot");
      expect(result.content).toEqual([
        { type: "text", text: "value" },
        { type: "text", text: "caption" },
        { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
      ]);
      expect(yield* quark.agent.call(Greeter.screenshot)).toBe("value");
      expect(yield* quark.call(Greeter.screenshot)).toBe("value");
    }),
);

it.live("a quark cannot attach a gluon kind it does not offer, whoever calls", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: "tests/fixtures/greeter" });
    expect((yield* Effect.flip(quark.agent.call(Greeter.unknownGluon)))._tag).toBe("INVALID_INPUT");
    // A window's call drops the parts, and meets the same limits.
    expect((yield* Effect.flip(quark.call(Greeter.unknownGluon)))._tag).toBe("INVALID_INPUT");
  }),
);

it.live("a host stopped while a quark starts ends its process and keeps no record of it", () =>
  Effect.gen(function* () {
    const { home, quarks } = yield* installed(folder);
    const dataDir = quarkDataDir(home, "host-probe");
    yield* Effect.promise(async () => {
      await mkdir(dataDir, { recursive: true });
      await writeFile(join(dataDir, "hold-start"), "");
    });
    const host = testHost(quarks, home);
    const started = host.start();
    yield* fileIn(dataDir, "starting");
    const records = () =>
      Effect.promise(
        async () =>
          JSON.parse(await readFile(join(home, "processes.json"), "utf8")) as { pid: number }[],
      );
    const [record] = yield* records();
    yield* Effect.promise(() => host.dispose());
    yield* Effect.promise(() => started);
    expect(record && alive(record.pid)).toBe(false);
    expect(yield* records()).toEqual([]);
  }),
);

/** Until `file` is in `folder`, as a watch hears it. */
const fileIn = (folder: string, file: string) =>
  Effect.callback<void>((resume) => {
    const watcher = watch(folder, () => {
      if (existsSync(join(folder, file))) resume(Effect.void);
    });
    if (existsSync(join(folder, file))) resume(Effect.void);
    return Effect.sync(() => watcher.close());
  });

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it.live("a quark's backend runs on its host's one copy of Effect", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    expect(yield* quark.call(Probe.oneEffect)).toBe(true);
  }),
);

it.live("a member whose JSON form isn't its type means the same to a window and to runQuark", () =>
  Effect.gen(function* () {
    const day = new Date(2 * 86_400_000);
    const tested = yield* runQuark({ folder });
    expect(yield* tested.call(Probe.later, { days: 2 })).toEqual(day);
    // The window's binding, over Matter's port to a running host.
    const { home, quarks } = yield* installed(folder);
    const host = yield* hostOf(quarks, home);
    const run = host.state.quarks.find((quark) => quark.manifest.id === "host-probe")?.run;
    if (typeof run !== "number") throw new Error("host-probe has no run");
    const port = windowPort(bridgeForHost(host), "host-probe", run, () => {});
    yield* Effect.addFinalizer(() => Effect.sync(() => port.dispose()));
    expect(yield* portBinding(port).call(Probe.later, { days: 2 })).toEqual(day);
  }),
);

it.live(
  "one field of a 10,000-item list crosses as one small frame, from the quark to main and on to the window",
  () =>
    Effect.gen(function* () {
      const { home, quarks } = yield* installed(folder);
      const host = yield* hostOf(quarks, home);
      const updates: LiveUpdate[] = [];
      host.subscribeServices((update) => updates.push(update));
      const call = (member: string, input: Record<string, number>) =>
        Effect.promise(() =>
          callNow(host, "host-probe", { service: "host-probe.probe", member, input }),
        );
      yield* call("fill", { n: 10_000 });
      // A name as long as a window's own, a UUID.
      const watch = "3f0e7c52-8a41-4d6b-9c1e-5b2a7d904f13";
      const opened = host.watch("host-probe", "host-probe.probe", "list", watch);
      if (!opened.ok) return yield* Effect.die(new Error(opened.error.message));
      yield* call("bump", { index: 5_000 });
      const update = updates.findLast((each) => each.watch === watch);
      if (!update || !("frame" in update)) return yield* Effect.die(new Error("No frame"));
      expect(update.frame.seq).toBe(1);
      // As the quark's process writes it on its channel, and as main sends it
      // to the window (the bytes an IPC message of each carries as JSON).
      const fromQuark = JSON.stringify([
        "e",
        { type: "frame", watch: `window-${watch}`, frame: update.frame },
      ]);
      const toWindow = JSON.stringify(update);
      expect(fromQuark.length).toBeLessThanOrEqual(160);
      expect(toWindow.length).toBeLessThanOrEqual(160);
    }),
);

it.live(
  "a state's subscription main ends lets go of its name in the quark: watched again under it, it opens anew",
  () =>
    Effect.gen(function* () {
      const { home, quarks } = yield* installed(folder);
      const host = yield* hostOf(quarks, home);
      const updates: LiveUpdate[] = [];
      host.subscribeServices((update) => updates.push(update));
      const call = (member: string, input: Record<string, number>) =>
        Effect.promise(() =>
          callNow(host, "host-probe", { service: "host-probe.probe", member, input }),
        );
      yield* call("fill", { n: 3 });
      for (const round of [1, 2, 3]) {
        expect(host.watch("host-probe", "host-probe.probe", "list", "again").ok).toBe(true);
        yield* call("bump", { index: 0 });
        host.unwatch("host-probe", "again");
        // Its snapshot and its one change, each round, and nothing lost.
        expect([round, updates.filter((update) => "lost" in update)]).toEqual([round, []]);
        expect(updates.filter((update) => "frame" in update)).toHaveLength(round * 2);
      }
    }),
);

it.live(
  "two connections may use one name for a subscription: one's end ends its own, and the other's frames keep coming",
  () =>
    Effect.gen(function* () {
      const { home, quarks } = yield* installed(folder);
      const host = yield* hostOf(quarks, home);
      const windowFrames: string[] = [];
      host.subscribeServices((update) => {
        if ("frame" in update) windowFrames.push(update.watch);
      });
      const other = host.connect();
      const otherFrames = () =>
        other.heard.filter(
          ([path, update]) =>
            path === "matter.subscribeServices" && "frame" in (update as LiveUpdate),
        );
      const call = (member: string, input: Record<string, number>) =>
        Effect.promise(() =>
          callNow(host, "host-probe", { service: "host-probe.probe", member, input }),
        );
      yield* call("fill", { n: 3 });
      expect(host.watch("host-probe", "host-probe.probe", "list", "list").ok).toBe(true);
      expect(other.watch("host-probe", "host-probe.probe", "list", "list").ok).toBe(true);
      yield* call("bump", { index: 0 });
      expect(windowFrames).toHaveLength(2);
      expect(otherFrames()).toHaveLength(2);
      yield* Effect.promise(() => other.end());
      yield* call("bump", { index: 1 });
      // The window's goes on; the one that ended heard nothing more.
      expect(windowFrames).toHaveLength(3);
      expect(otherFrames()).toHaveLength(2);
    }),
);

it.live(
  "a window's name for a subscription is refused while it is open, and a state the quark lacks is lost under the name it was asked by",
  () =>
    Effect.gen(function* () {
      const { home, quarks } = yield* installed(folder);
      const host = yield* hostOf(quarks, home);
      const lost = yield* Deferred.make<LiveUpdate>();
      const frames: string[] = [];
      host.subscribeServices((update) => {
        if ("frame" in update) frames.push(update.watch);
        else Deferred.doneUnsafe(lost, Effect.succeed(update));
      });
      const watch = (member: string, name: string) =>
        host.watch("host-probe", "host-probe.probe", member, name);
      expect(watch("list", "one")).toEqual({ ok: true });
      expect(watch("list", "one")).toMatchObject({
        ok: false,
        error: { code: "WATCH_NAME_TAKEN" },
      });
      expect(watch("nothing", "two")).toEqual({ ok: true });
      expect(yield* Deferred.await(lost)).toMatchObject({
        watch: "two",
        lost: { code: "UNKNOWN_STATE" },
      });
      // The refusal ended nothing: the first goes on under its name.
      yield* Effect.promise(() =>
        callNow(host, "host-probe", {
          service: "host-probe.probe",
          member: "fill",
          input: { n: 1 },
        }),
      );
      expect(frames).toEqual(["one", "one"]);
    }),
);

it.live(
  "a call or a watch made for a run its quark has left is refused, and one for the run it is in goes through",
  () =>
    Effect.gen(function* () {
      const { home, quarks } = yield* installed(folder);
      const host = yield* hostOf(quarks, home);
      const run = host.state.quarks.find((quark) => quark.manifest.id === "host-probe")?.run;
      if (typeof run !== "number") return yield* Effect.die(new Error("It never started"));
      const fill = (bound: number) =>
        Effect.tryPromise({
          try: () =>
            host.callForRun(
              "host-probe",
              { service: "host-probe.probe", member: "fill", input: { n: 1 } },
              new AbortController().signal,
              bound,
            ),
          catch: (error) => error as { code?: string },
        });
      // A window bound to the run before, whose call crossed as the quark started again.
      expect((yield* Effect.flip(fill(run - 1))).code).toBe("QUARK_NOT_RUNNING");
      expect(
        host.watchForRun("host-probe", "host-probe.probe", "list", "stale", run - 1),
      ).toMatchObject({
        ok: false,
        error: { code: "QUARK_NOT_RUNNING" },
      });
      yield* fill(run);
      expect(host.watchForRun("host-probe", "host-probe.probe", "list", "live", run)).toEqual({
        ok: true,
      });
    }),
);

it.live(
  "an answer that breaks its own declaration is the quark's bug, to an agent as to a window",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({ folder });
      const failed = yield* Effect.flip(quark.call(Probe.positive));
      expect(failed._tag).toBe("UNEXPECTED");
    }),
);

/** The host-probe's run now, for a window's port. */
const runOf = (host: QuarkHost) =>
  Effect.gen(function* () {
    const run = host.state.quarks.find((quark) => quark.manifest.id === "host-probe")?.run;
    return typeof run !== "number" ? yield* Effect.die(new Error("It never started")) : run;
  });

/** What a probe's member, with `input` for a state with an input, reads
 * on `port` once `holds` is true of it, or why it was lost. */
const heard = (
  port: ReturnType<typeof windowPort>,
  member: string,
  holds: (value: never) => boolean,
  input?: unknown,
) =>
  Effect.gen(function* () {
    const found = yield* Deferred.make<unknown, { code?: string }>();
    const stop = port.live(
      "probe",
      member,
      {
        value: (value) => {
          if (holds(value as never)) Deferred.doneUnsafe(found, Effect.succeed(value));
        },
        lost: (failure) => Deferred.doneUnsafe(found, Effect.fail(failure)),
      },
      input,
    );
    return yield* Deferred.await(found).pipe(Effect.ensuring(Effect.sync(stop)));
  });
const opened = (port: ReturnType<typeof windowPort>, ids: string[]) =>
  heard(port, "opened", (value: { ids: string[] }) => value.ids.join() === ids.join());
const reading = { value: () => {}, lost: () => {} };

it.live(
  "main checks a state with an input's input as a call's, never calls it, and a run has 64 open at most",
  () =>
    Effect.gen(function* () {
      const { home, quarks } = yield* installed(folder);
      const host = yield* hostOf(quarks, home);
      const watch = (name: string, input: unknown, member = "watched") =>
        host.watch("host-probe", "host-probe.probe", member, name, input);
      expect(watch("number", { id: 3 })).toMatchObject({
        ok: false,
        error: { code: "INVALID_INPUT" },
      });
      expect(watch("given", { id: "a" }, "list")).toMatchObject({
        ok: false,
        error: { code: "INVALID_INPUT" },
      });
      // It is no call: no window, agent or quark calls it.
      const run = yield* runOf(host);
      const called = yield* Effect.flip(
        Effect.tryPromise({
          try: () =>
            host.callForRun(
              "host-probe",
              { service: "host-probe.probe", member: "watched", input: { id: "a" } },
              new AbortController().signal,
              run,
            ),
          catch: (error) => error as { code?: string },
        }),
      );
      expect(called.code).toBe("UNKNOWN_METHOD");
      // What reaches a watch first: its first frame, or why it was lost.
      const first = (name: string) =>
        Effect.callback<string>((resume) => {
          const stop = host.subscribeServices((update) => {
            if (update.watch !== name) return;
            stop();
            resume(Effect.succeed("lost" in update ? (update.lost.code ?? "lost") : "frame"));
          });
          return Effect.sync(stop);
        });
      for (let at = 0; at < QUARK_LIMITS.follows; at++) {
        const heard = yield* Effect.forkScoped(first(`open-${at}`));
        expect(watch(`open-${at}`, { id: `${at}` })).toEqual({ ok: true });
        expect(yield* Fiber.join(heard)).toBe("frame");
      }
      // The run's process owns 64: one more is lost, saying why.
      const refused = yield* Effect.forkScoped(first("one-more"));
      watch("one-more", { id: "more" });
      expect(yield* Fiber.join(refused)).toBe("FOLLOW_LIMIT");
      // Once the first has let go of what it acquired, there is room.
      const port = windowPort(bridgeForHost(host), "host-probe", yield* runOf(host), () => {});
      yield* Effect.addFinalizer(() => Effect.sync(() => port.dispose()));
      const holding = (count: number) =>
        heard(port, "opened", (value: { ids: string[] }) => value.ids.length === count);
      yield* holding(QUARK_LIMITS.follows);
      host.unwatch("host-probe", "open-0");
      yield* holding(QUARK_LIMITS.follows - 1);
      const room = yield* Effect.forkScoped(first("again"));
      watch("again", { id: "more" });
      expect(yield* Fiber.join(room)).toBe("frame");
      // A follow whose work failed ended by itself: the same name, watched
      // again, after the window let go of it, follows anew and hears why.
      host.unwatch("host-probe", "again");
      yield* holding(QUARK_LIMITS.follows - 1);
      const lostOf = (name: string) =>
        Effect.callback<string>((resume) => {
          const stop = host.subscribeServices((update) => {
            if (update.watch !== name || !("lost" in update)) return;
            stop();
            resume(Effect.succeed(update.lost.code ?? "lost"));
          });
          return Effect.sync(stop);
        });
      for (const round of [1, 2]) {
        const lost = yield* Effect.forkScoped(lostOf("broken"));
        watch("broken", { id: "broken" });
        expect([round, yield* Fiber.join(lost)]).toEqual([round, "PROBE_BROKEN"]);
        host.unwatch("host-probe", "broken");
      }
    }),
);

it.live(
  "a window's port follows a state with an input while it is read, per input, never offers Reload for its failure, and the window going away ends it",
  () =>
    Effect.gen(function* () {
      const { home, quarks } = yield* installed(folder);
      const host = yield* hostOf(quarks, home);
      const run = yield* runOf(host);
      const reloads: string[] = [];
      const port = windowPort(bridgeForHost(host), "host-probe", run, (why) => reloads.push(why));
      yield* Effect.addFinalizer(() => Effect.sync(() => port.dispose()));
      // Two readers of one input share one handler, which ends with the last.
      const first = port.live("probe", "watched", reading, { id: "a" });
      const second = port.live("probe", "watched", reading, { id: "a" });
      yield* opened(port, ["a"]);
      first();
      second();
      yield* opened(port, []);
      const broken = yield* Effect.flip(heard(port, "watched", () => false, { id: "broken" }));
      expect(broken.code).toBe("PROBE_BROKEN");
      expect(reloads).toEqual([]);
      // Matter's page goes: what its windows read ends with it.
      port.live("probe", "watched", reading, { id: "b" });
      yield* opened(port, ["b"]);
      yield* Effect.promise(() => host.disconnect());
      const after = windowPort(bridgeForHost(host), "host-probe", run, () => {});
      yield* Effect.addFinalizer(() => Effect.sync(() => after.dispose()));
      yield* opened(after, []);
    }),
  // Spawning and stopping a real quark process on a 4-vCPU Windows runner can exceed 15 s.
  { timeout: process.platform === "win32" ? 45_000 : 15_000 },
);

it.live(
  "a reader that leaves a state with an input and comes back in one turn ends it at main and asks anew: a fresh handler, never two alive, nothing lost",
  () =>
    Effect.gen(function* () {
      const { home, quarks } = yield* installed(folder);
      const host = yield* hostOf(quarks, home);
      const port = windowPort(bridgeForHost(host), "host-probe", yield* runOf(host), () => {});
      yield* Effect.addFinalizer(() => Effect.sync(() => port.dispose()));
      type Tally = { opens: number; closes: number; alive: number; peak: number };
      const tallied = (holds: (tally: Tally) => boolean) =>
        heard(port, "tally", (value: Tally) => holds(value));
      // Watch, unwatch and watch again reach main in one synchronous turn:
      // the port's bridge hands each to the host as it is sent.
      port.live("probe", "watched", reading, { id: "again" })();
      const second = port.live("probe", "watched", reading, { id: "again" });
      yield* heard(port, "watched", (value: { generation: number }) => value.generation === 2, {
        id: "again",
      });
      yield* tallied((tally) => tally.opens === 2 && tally.closes === 1 && tally.peak === 1);
      second();
      yield* tallied((tally) => tally.closes === 2 && tally.alive === 0 && tally.peak === 1);
    }),
);
