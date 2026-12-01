import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Home } from "../src/home/home.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import type { StopFailed } from "../src/owned-process.ts";
import { AgentTools } from "../src/quark-host/agent-tools.ts";
import { Bindings } from "../src/quark-host/bindings.ts";
import { CallAgents } from "../src/quark-host/call-agents.ts";
import { Gluons } from "../src/quark-host/gluon-hub.ts";
import { identityKey, identityOf } from "../src/quark-host/identity.ts";
import {
  CleanupUnverified,
  type Ended,
  type QuarkProcess,
  type Ready,
} from "../src/quark-host/process-handle.ts";
import { QuarkHost, QuarkLaunch } from "../src/quark-host/quark-host.ts";
import { QuarkLogs } from "../src/quark-host/quark-log.ts";
import { type QuarkPhase, QuarkSlots } from "../src/quark-host/quark-slot.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { Router } from "../src/quark-host/router.ts";
import { SetupNeeds } from "../src/quark-host/setup-needs.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { hearingOf, portsOf } from "./host-ports.ts";
import { tempFolder } from "./temp-folder.ts";

const quark: InstalledQuark = {
  manifest: {
    id: "fixture",
    title: "Fixture",
    version: "1",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: "Fixture",
    operations: [],
    backend: { entry: "backend.mjs" },
  },
  enabled: true,
  directory: "/fixture",
  revision: "one",
  installation: "fixture",
  source: { kind: "folder", path: "/fixture" },
};

/** What the fake process was told, by kind. */
type Told = Record<string, unknown[]>;

/** A quark's process as the host holds one, run by the test: it starts as
 * `ready` says, stops unless `stopError` is set, and dies when told to. */
function fakeProcess(of: InstalledQuark, ready: () => Effect.Effect<void, Error>) {
  const ended = Deferred.makeUnsafe<Ended>();
  const closed = Deferred.makeUnsafe<void, CleanupUnverified>();
  const stopAsked = Deferred.makeUnsafe<void>();
  const told: Told = {};
  const tell = (kind: string) => (value: unknown) => {
    told[kind] = [...(told[kind] ?? []), value];
  };
  const fake = {
    stopError: undefined as StopFailed | undefined,
    /** Its stop, which a test may hold. */
    stopping: undefined as Effect.Effect<string | undefined, StopFailed> | undefined,
    /** What it answers when asked to describe a call, which a test may hold. */
    describing: undefined as Effect.Effect<unknown, Error> | undefined,
    told,
    /** It ends on its own: gone, its run closed. */
    die(reason: string) {
      Deferred.doneUnsafe(ended, Effect.succeed({ kind: "died", reason }));
      Deferred.doneUnsafe(closed, Effect.void);
    },
    process: undefined as unknown as Ready,
  };
  const plainStop: Effect.Effect<string | undefined, StopFailed> = Effect.suspend(() => {
    Deferred.doneUnsafe(stopAsked, Effect.void);
    if (fake.stopError) {
      Deferred.doneUnsafe(
        closed,
        Effect.fail(new CleanupUnverified({ step: "agents", cause: fake.stopError })),
      );
      return Effect.fail(fake.stopError);
    }
    Deferred.doneUnsafe(ended, Effect.succeed({ kind: "stopped", reason: "Stopped" }));
    Deferred.doneUnsafe(closed, Effect.void);
    return Effect.succeed(undefined);
  });
  const process: Ready = {
    quark: of,
    identity: identityOf(of),
    pid: 1,
    ended,
    closed,
    stopAsked,
    exitVerified: Effect.flatMap(Deferred.poll(closed), (done) =>
      done._tag === "Some"
        ? Effect.match(done.value, { onFailure: () => false, onSuccess: () => true })
        : Effect.succeed(false),
    ),
    ready: () => Effect.as(ready(), process),
    stop: () => Effect.suspend(() => fake.stopping ?? plainStop),
    kill: () => Effect.asVoid(Effect.suspend(() => fake.stopping ?? plainStop)),
    tell: {
      providers: tell("providers"),
      permissions: tell("permissions"),
      seen: tell("seen"),
      agentsNews: tell("agentsNews"),
      callAgentChanged: tell("callAgentChanged"),
      webEvent: tell("webEvent"),
      secretSet: tell("secretSet"),
    },
    callWithin: () => undefined,
    invoke: () => Effect.die(new Error("The fake takes no calls")),
    describe: () => Effect.suspend(() => fake.describing ?? Effect.succeed(undefined)),
    watch: () => Effect.die(new Error("The fake takes no watches")),
  };
  fake.process = process;
  return fake;
}
type Fake = ReturnType<typeof fakeProcess>;

/** The host over fake processes: each start spawns one, its activation as
 * `ready` says; the phases it moves through, in order (`transitions`). */
const hostOf = (
  options: { ready?: (fake: Fake) => Effect.Effect<void, Error>; quarks?: InstalledQuark[] } = {},
) =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("quark-slot"));
    const spawned: Fake[] = [];
    /** How many of its processes were alive as each started. */
    const aliveAtSpawn: number[] = [];
    const transitions: string[] = [];
    /** Hears each phase as the host's log says it. */
    const onTransition: { hear?: (kind: string) => void } = {};
    const logs = QuarkLogs.of({
      knownFile: (id) => id,
      matterTail: Effect.succeed([]),
      agent: () => Effect.void,
      known: (_id, line) =>
        Effect.sync(() => {
          const kind = line.startsWith("starting")
            ? "starting"
            : line === "stopped"
              ? "off"
              : line.startsWith("failed")
                ? "failed"
                : line;
          transitions.push(kind);
          onTransition.hear?.(kind);
        }),
      write: () => Effect.void,
      failure: () => Effect.void,
      read: () => Effect.succeed([]),
      lines: () => Effect.void,
      settled: Effect.void,
    });
    const launch = QuarkLaunch.of({
      open: (of) =>
        Effect.sync(() => {
          aliveAtSpawn.push(
            spawned.filter((each) => !Deferred.isDoneUnsafe(each.process.closed)).length,
          );
          const fake: Fake = fakeProcess(of, () => options.ready?.(fake) ?? Effect.void);
          spawned.push(fake);
          return fake.process as QuarkProcess;
        }),
      activationMs: 1000,
    });
    const ports = portsOf();
    const context = yield* Layer.build(
      QuarkHost.layer().pipe(
        Layer.provideMerge(Gluons.layer),
        Layer.provideMerge(AgentTools.layer),
        Layer.provideMerge(Router.layer),
        Layer.provideMerge(Layer.mergeAll(Bindings.layer, CallAgents.layer, SetupNeeds.layer)),
        Layer.provideMerge(
          Layer.mergeAll(
            QuarkSlots.layer,
            Layer.succeed(QuarkLaunch, launch),
            Layer.succeed(QuarkLogs, logs),
          ),
        ),
        Layer.provideMerge(QuarkStates.layer({ installed: options.quarks ?? [quark] })),
        Layer.provide(
          Layer.mergeAll(Layer.succeedContext(ports), Layer.succeed(Home, { path: home })),
        ),
      ),
    );
    const host = Context.get(context, QuarkHost);
    const router = Context.get(context, Router);
    const slots = Context.get(context, QuarkSlots);
    const states = Context.get(context, QuarkStates);
    const phase = Effect.flatMap(slots.phaseOf(quark.manifest.id), Effect.succeed);
    /** Waits, turn by turn, until the slot's phase is `kind`. */
    const until = (kind: QuarkPhase["kind"]) =>
      Effect.gen(function* () {
        while ((yield* phase).kind !== kind) yield* Effect.yieldNow;
      });
    return {
      host,
      router,
      slots,
      states,
      phase,
      until,
      spawned,
      aliveAtSpawn,
      transitions,
      onTransition,
      ports,
    };
  });

const first = (spawned: Fake[]) => {
  const [fake] = spawned;
  if (!fake) throw new Error("A start spawns a process");
  return fake;
};

it.effect("an unverified stop stays failed and owned, and refuses a replacement", () =>
  Effect.gen(function* () {
    const test = yield* hostOf();
    yield* test.host.start;
    const fake = first(test.spawned);
    fake.stopError = matterFailureOf({
      code: "PROCESS_STOP_FAILED",
      message: "Matter couldn't confirm that the quark stopped.",
      agentGuidance: "Restart Matter. Writer 421 still holds /data/notes.db.",
    });
    // Turned off: its stop can't be verified.
    yield* test.host.apply([{ ...quark, enabled: false }]);
    // Why, as the process said it, is for the log; the person reads that it didn't stop.
    const failed = {
      kind: "failed",
      reason: expect.any(String),
      detail:
        "PROCESS_STOP_FAILED: Matter couldn't confirm that the quark stopped.\nRestart Matter. Writer 421 still holds /data/notes.db.",
      process: fake.process,
    };
    expect(yield* test.phase).toEqual(failed);
    expect(yield* test.phase).not.toMatchObject({ reason: "Writer still alive" });
    expect(yield* test.host.heldInstallations).toEqual([quark.installation]);
    // Its replacement doesn't start beside it.
    yield* test.host.apply([{ ...quark, revision: "two" }]);
    const slot = yield* test.slots.find(quark.manifest.id);
    if (!slot) throw new Error("Its slot is held with its process");
    expect((yield* Ref.get(slot.quark)).revision).toBe("one");
    expect(yield* test.phase).toEqual(failed);
    expect(test.spawned).toHaveLength(1);
    expect(test.transitions).toEqual(["starting", "ready", "stopping", "failed"]);
  }).pipe(Effect.scoped),
);

it.effect("a failed activation whose cleanup rejects settles failed once", () =>
  Effect.gen(function* () {
    const test = yield* hostOf({
      ready: (fake) =>
        Effect.suspend(() => {
          fake.stopError = matterFailureOf({
            code: "PROCESS_STOP_FAILED",
            message: "Couldn't verify exit",
          });
          return Effect.fail(new Error("Activation failed"));
        }),
    });
    yield* test.host.start;
    // An uncoded throw isn't words for the person; it and the cleanup's are the detail.
    expect(yield* test.phase).toEqual({
      kind: "failed",
      reason: expect.any(String),
      detail: "Activation failed; PROCESS_STOP_FAILED: Couldn't verify exit",
      process: first(test.spawned).process,
    });
    expect(yield* test.phase).not.toMatchObject({
      reason: expect.stringContaining("Activation failed"),
    });
    expect(test.transitions).toEqual(["starting", "failed"]);
  }).pipe(Effect.scoped),
);

it.effect("a process ending while its consumers release fails once and says its reason", () =>
  Effect.gen(function* () {
    const test = yield* hostOf();
    yield* test.host.start;
    const fake = first(test.spawned);
    test.onTransition.hear = (kind) => {
      if (kind === "stopping") fake.die("Crashed");
    };
    yield* test.host.stop();
    expect(yield* test.phase).toEqual({
      kind: "failed",
      reason: expect.any(String),
      detail: "Cleanup failed: Crashed",
      process: fake.process,
    });
    expect((yield* test.states.raw).hostStatus).toBe("failed");
    expect(test.transitions).toEqual(["starting", "ready", "stopping", "failed"]);
  }).pipe(Effect.scoped),
);

it.effect("stopping during activation catches a rejected stop and leaves the process owned", () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const test = yield* hostOf({ ready: () => Deferred.await(gate) });
    const starting = yield* Effect.forkChild(test.host.start);
    yield* test.until("starting");
    const fake = first(test.spawned);
    fake.stopError = matterFailureOf({
      code: "PROCESS_STOP_FAILED",
      message: "Couldn't verify exit",
    });
    const stopping = yield* Effect.forkChild(test.host.stop());
    yield* test.until("failed");
    yield* Deferred.succeed(gate, undefined);
    yield* Fiber.join(starting);
    yield* Fiber.join(stopping);
    expect(yield* test.phase).toEqual({
      kind: "failed",
      reason: expect.any(String),
      detail: "PROCESS_STOP_FAILED: Couldn't verify exit",
      process: fake.process,
    });
    expect(test.transitions).toEqual(["starting", "failed"]);
  }).pipe(Effect.scoped),
);

it.effect("turning off a failed process releases its slot once cleanup is verified", () =>
  Effect.gen(function* () {
    const test = yield* hostOf();
    yield* test.host.start;
    const slot = yield* test.slots.find(quark.manifest.id);
    if (!slot) throw new Error("Its slot");
    first(test.spawned).die("Crashed");
    yield* test.until("failed");
    yield* test.host.apply([{ ...quark, enabled: false }]);
    expect(yield* SubscriptionRef.get(slot.phase)).toEqual({ kind: "off" });
    expect(test.transitions).toEqual(["starting", "ready", "failed", "off"]);
  }).pipe(Effect.scoped),
);

it.effect("a stop during a failed process's cleanup keeps its replacement from starting", () =>
  Effect.gen(function* () {
    const test = yield* hostOf();
    yield* test.host.start;
    const fake = first(test.spawned);
    fake.die("Crashed");
    yield* test.until("failed");
    const cleaned = yield* Deferred.make<string | undefined, StopFailed>();
    fake.stopping = Deferred.await(cleaned);
    const replacing = yield* Effect.forkChild(test.host.apply([{ ...quark, revision: "two" }]));
    yield* Effect.yieldNow;
    const stopping = yield* Effect.forkChild(test.host.stop());
    yield* Effect.yieldNow;
    yield* Deferred.succeed(cleaned, undefined);
    expect(yield* Fiber.join(replacing)).toBe(false);
    yield* Fiber.join(stopping);
    expect(yield* test.slots.callable(quark.manifest.id, false)).toBeUndefined();
    expect(test.spawned).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect(
  "only a ready process takes calls; one that is stopping takes those of a stop alone",
  () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const test = yield* hostOf({ ready: () => Deferred.await(gate) });
      const look = Effect.all([
        test.slots.callable(quark.manifest.id, false),
        test.slots.callable(quark.manifest.id, true),
      ]);
      const seen: Record<string, unknown[]> = { off: yield* look };
      const starting = yield* Effect.forkChild(test.host.start);
      yield* test.until("starting");
      seen.starting = yield* look;
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(starting);
      seen.ready = yield* look;
      const fake = first(test.spawned);
      const stopped = yield* Deferred.make<string | undefined, StopFailed>();
      fake.stopping = Deferred.await(stopped);
      const stopping = yield* Effect.forkChild(test.host.stop());
      yield* test.until("stopping");
      seen.stopping = yield* look;
      fake.stopping = undefined;
      yield* Deferred.succeed(stopped, undefined);
      yield* Fiber.join(stopping);
      expect(seen).toEqual({
        off: [undefined, undefined],
        starting: [undefined, undefined],
        ready: [fake.process, fake.process],
        stopping: [undefined, fake.process],
      });
      expect(yield* look).toEqual([undefined, undefined]);
    }).pipe(Effect.scoped),
);

it.effect("a process the slot has let go can't end the one that replaced it", () =>
  Effect.gen(function* () {
    const test = yield* hostOf();
    yield* test.host.start;
    yield* test.host.apply([{ ...quark, enabled: false }]);
    yield* test.host.apply([quark]);
    const [one, two] = test.spawned;
    if (!one || !two) throw new Error("Each start spawns a process");
    one.die("Crashed");
    yield* Effect.yieldNow;
    expect(yield* test.phase).toEqual({ kind: "ready", process: two.process });
    two.die("Crashed");
    yield* test.until("failed");
    expect(yield* test.phase).toEqual({
      kind: "failed",
      reason: expect.any(String),
      detail: "Crashed",
      process: two.process,
    });
    expect(test.transitions).toEqual([
      "starting",
      "ready",
      "stopping",
      "off",
      "starting",
      "ready",
      "failed",
    ]);
  }).pipe(Effect.scoped),
);

it.effect("a restart asked while a quark is starting never has two of its processes alive", () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const test = yield* hostOf({ ready: () => Deferred.await(gate) });
    const starting = yield* Effect.forkChild(test.host.start);
    yield* test.until("starting");
    const restarting = yield* Effect.forkChild(test.host.restart());
    yield* Effect.yieldNow;
    yield* Deferred.succeed(gate, undefined);
    yield* Fiber.join(starting);
    yield* Fiber.join(restarting);
    expect(test.spawned).toHaveLength(2);
    expect(test.aliveAtSpawn).toEqual([0, 0]);
    expect((yield* test.phase).kind).toBe("ready");
  }).pipe(Effect.scoped),
);

it.effect(
  "an allowed action turned off has reached the running quark when the change returns",
  () =>
    Effect.gen(function* () {
      const test = yield* hostOf();
      yield* test.host.start;
      const fake = first(test.spawned);
      yield* test.states.setPermissions({
        installations: { [quark.installation]: { send: true } },
        seeWindows: true,
      });
      yield* test.states.setPermissions({ installations: {}, seeWindows: true });
      // In the same turn: nothing the host sends after can overtake it.
      expect(fake.told.permissions).toEqual([{ send: true }, {}]);
    }).pipe(Effect.scoped),
);

it.effect("what main tells a run after it ended, or for another revision, reaches nothing", () =>
  Effect.gen(function* () {
    const test = yield* hostOf();
    yield* test.host.start;
    const fake = first(test.spawned);
    const hearing = hearingOf(test.ports);
    const identity = identityOf(quark);
    const other = identityOf({ ...quark, revision: "two" });
    hearing.secrets.tellNow(identityKey(other), "token");
    hearing.secrets.tellNow(identityKey(identity), "first");
    expect(fake.told.secretSet).toEqual(["first"]);
    fake.die("Crashed");
    yield* test.until("failed");
    // Its run has closed with it: it hears nothing more. (Its pages' events
    // reach it through the pages its own run opened, which close with it:
    // `process-handle.ts`.)
    yield* Effect.yieldNow;
    hearing.secrets.tellNow(identityKey(identity), "token");
    hearing.agents.tellNow(quark.installation, {
      type: "reopen-failed",
      key: "k",
      problem: {},
    } as never);
    expect(fake.told.secretSet).toEqual(["first"]);
    expect(fake.told.agentsNews).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.effect("a change asked while the host stops answers false and starts nothing", () =>
  Effect.gen(function* () {
    const test = yield* hostOf();
    yield* test.host.start;
    const fake = first(test.spawned);
    const stopped = yield* Deferred.make<string | undefined, StopFailed>();
    fake.stopping = Deferred.await(stopped);
    const stopping = yield* Effect.forkChild(test.host.stop());
    yield* test.until("stopping");
    const applied = yield* Effect.forkChild(test.host.apply([{ ...quark, revision: "two" }]));
    fake.stopping = undefined;
    yield* Deferred.succeed(stopped, undefined);
    yield* Fiber.join(stopping);
    expect(yield* Fiber.join(applied)).toBe(false);
    expect(test.spawned).toHaveLength(1);
  }).pipe(Effect.scoped),
);

/** The fixture with a tool that describes its calls. */
const board: InstalledQuark = {
  ...quark,
  manifest: {
    ...quark.manifest,
    services: { "fixture.board": { move: { input: { type: "object" } } } },
    operations: [
      {
        name: "matter_fixture_move",
        title: "Move a card",
        description: "Moves a card.",
        inputSchema: { type: "object" },
        effect: "write",
        service: "fixture.board",
        member: "move",
        describes: true,
      },
    ],
  },
};
const move = { service: "fixture.board", member: "move", input: { card: "c1" } };

/** The host over `board`, started, with its process's describe held until
 * the test answers it. */
const describing = Effect.gen(function* () {
  const test = yield* hostOf({ quarks: [board] });
  yield* test.host.start;
  const fake = first(test.spawned);
  const asked = yield* Deferred.make<void>();
  const answer = yield* Deferred.make<string>();
  fake.describing = Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(answer)));
  const said = yield* Effect.forkChild(test.router.describe(identityOf(board), move));
  yield* Deferred.await(asked);
  return { test, fake, said, answer: (line: string) => Deferred.succeed(answer, line) };
});

it.effect("a describe answered while its quark runs on gives its line", () =>
  Effect.gen(function* () {
    const { said, answer } = yield* describing;
    yield* answer("Move Launch to Done");
    expect(yield* Fiber.join(said)).toBe("Move Launch to Done");
  }).pipe(Effect.scoped),
);

it.effect("a line that comes back once its quark began to stop is dropped", () =>
  Effect.gen(function* () {
    const { test, fake, said, answer } = yield* describing;
    const stopped = yield* Deferred.make<string | undefined, StopFailed>();
    fake.stopping = Deferred.await(stopped);
    // The quark is turned off, Matter's host running on.
    const stopping = yield* Effect.forkChild(test.host.apply([{ ...board, enabled: false }]));
    yield* test.until("stopping");
    yield* answer("Move Launch to Done");
    expect(yield* Fiber.join(said)).toBeUndefined();
    fake.stopping = undefined;
    yield* Deferred.succeed(stopped, undefined);
    yield* Fiber.join(stopping);
  }).pipe(Effect.scoped),
);

it.effect("a line that comes back from a revision another has replaced is dropped", () =>
  Effect.gen(function* () {
    const { test, said, answer } = yield* describing;
    yield* test.host.apply([{ ...board, revision: "two" }]);
    expect(test.spawned).toHaveLength(2);
    yield* answer("Move Launch to Done");
    expect(yield* Fiber.join(said)).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.effect(
  "removing a quark whose cleanup fails drops its slot and descriptor once its exit is verified, but keeps them when unverified",
  () =>
    Effect.gen(function* () {
      const verified = yield* hostOf();
      yield* verified.host.start;
      const firstRun = first(verified.spawned);
      firstRun.stopping = Effect.sync(() => {
        Deferred.doneUnsafe(firstRun.process.stopAsked, Effect.void);
        Deferred.doneUnsafe(
          firstRun.process.ended,
          Effect.succeed({ kind: "stopped", reason: "Stopped" }),
        );
        Deferred.doneUnsafe(firstRun.process.closed, Effect.void);
        return "cleanup refused";
      });
      yield* verified.host.apply([]);
      expect(yield* verified.slots.find(quark.manifest.id)).toBeUndefined();
      expect((yield* verified.states.raw).quarks).toEqual([]);
      expect(yield* verified.host.heldInstallations).toEqual([]);

      const unverified = yield* hostOf();
      yield* unverified.host.start;
      first(unverified.spawned).stopError = matterFailureOf({
        code: "PROCESS_STOP_FAILED",
        message: "Couldn't confirm stop",
      });
      yield* unverified.host.apply([]);
      expect(yield* unverified.slots.find(quark.manifest.id)).toBeDefined();
      expect((yield* unverified.states.raw).quarks).toMatchObject([
        { manifest: { id: quark.manifest.id }, status: "failed" },
      ]);
      expect(yield* unverified.host.heldInstallations).toEqual([quark.installation]);
    }).pipe(Effect.scoped),
);

it.effect(
  "stopping breaks waits in a dependency cycle while still stopping outside consumers before the cycle",
  () =>
    Effect.gen(function* () {
      const fingerprint = "f".repeat(64);
      const dep = (id: string) => ({
        [id]: { [`${id}.workspace`]: { version: 1, members: { read: fingerprint } } },
      });
      const make = (id: string, uses?: string): InstalledQuark => ({
        ...quark,
        installation: id,
        manifest: {
          ...quark.manifest,
          id,
          title: id,
          exports: { [`${id}.workspace`]: { 1: { read: fingerprint } } },
          ...(uses ? { optionalDependencies: dep(uses) } : {}),
        },
      });
      const provider = make("provider");
      const consumer = make("consumer", "provider");
      const leaf = make("leaf", "consumer");
      const test = yield* hostOf({ quarks: [provider, consumer, leaf] });
      yield* test.host.start;
      // Live update turns provider + consumer into a cycle while consumer and leaf stay ready.
      yield* test.host.apply([
        { ...make("provider", "consumer"), revision: "two" },
        consumer,
        leaf,
      ]);
      const stopped: string[] = [];
      for (const fake of test.spawned) {
        const id = fake.process.quark.manifest.id;
        fake.stopping = Effect.sync(() => {
          stopped.push(id);
          Deferred.doneUnsafe(fake.process.stopAsked, Effect.void);
          Deferred.doneUnsafe(
            fake.process.ended,
            Effect.succeed({ kind: "stopped", reason: "Stopped" }),
          );
          Deferred.doneUnsafe(fake.process.closed, Effect.void);
          return undefined;
        });
      }
      yield* test.host.stop();
      expect((yield* test.states.raw).hostStatus).toBe("stopped");
      expect(stopped.indexOf("leaf")).toBeLessThan(stopped.indexOf("consumer"));
    }).pipe(Effect.scoped),
);
