// startQuark runs a quark's start in the test's process on the test clock,
// with the run's services Matter's process gives it: the watch
// and tools examples, which need no Matter beside them, and quarks written here.

import { expect, it } from "@effect/vitest";
import { CodedError, defineService, publicInterface, StateUnreadable } from "@matter/sdk";
import { defineQuark, Generate, implement, Person, Quark } from "@matter/sdk/backend";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { makeWorld, type Native, nativesOf } from "../src/quark-host/quark-natives.ts";
import { Call, Palette } from "../src/sdk/backend/services.ts";
import { startQuark } from "../src/testing/index.ts";
import Outboxes from "../templates/examples/tools/src/index.ts";
import { Outbox } from "../templates/examples/tools/src/service.ts";
import Watcher from "../templates/examples/watch/src/index.ts";
import { SiteDown, Watch } from "../templates/examples/watch/src/service.ts";
import { Site } from "../templates/examples/watch/src/site.ts";

it.effect("a paced check runs on the test's clock, and the person is told once it fails", () =>
  Effect.gen(function* () {
    const up = yield* Ref.make(true);
    const quark = yield* startQuark(Watcher, {
      provide: Layer.succeed(Site, {
        status: Ref.get(up).pipe(
          Effect.filterOrFail(
            (isUp) => isUp,
            () => new SiteDown({ status: 503 }),
          ),
          Effect.as("Up"),
        ),
      }),
    });
    yield* quark.until(Watch.state, (s) => s.checks.length === 1);
    yield* Ref.set(up, false);
    // Nothing checks again before its gap has passed.
    yield* TestClock.adjust("59 seconds");
    expect((yield* quark.read(Watch.state)).checks).toHaveLength(1);
    yield* TestClock.adjust("1 second");
    yield* quark.until(Watch.state, (s) => s.checks.length === 2);
    expect((yield* quark.read(Watch.state)).checks.map((c) => c.ok)).toEqual([false, true]);
    expect(quark.notified.map((n) => n.title)).toEqual(["The site is down"]);
  }),
);

// A check that writes its state ends outside the test clock's view, and the
// next is paced from that end: a span of gaps moves a gap at a time.
it.effect("a paced check moves a gap at a time, each after the last kept what it found", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(Watcher, {
      provide: Layer.succeed(Site, { status: Effect.succeed("Up") }),
    });
    let checks = (yield* quark.until(Watch.state, (s) => s.checks.length === 1)).checks.length;
    for (let gap = 0; gap < 3; gap++) {
      yield* TestClock.adjust("1 minute");
      checks = (yield* quark.until(Watch.state, (s) => s.checks.length > checks)).checks.length;
    }
    expect((yield* quark.read(Watch.state)).checks.map((c) => c.at)).toEqual([
      "1970-01-01T00:03:00.000Z",
      "1970-01-01T00:02:00.000Z",
      "1970-01-01T00:01:00.000Z",
      "1970-01-01T00:00:00.000Z",
    ]);
  }),
);

it.effect(
  "each card is answered as the test says, under the allowed action the test turned on",
  () =>
    Effect.gen(function* () {
      const quark = yield* startQuark(Outboxes, {
        permissions: { send: true },
        answer: ({ rows }) => (rows?.[0]?.value === "Hello" ? "confirmed" : "cancelled"),
      });
      const send = (text: string) => quark.agent.call(Outbox.send, { to: "team", text });
      expect(yield* send("Hello")).toMatchObject({ to: "team", text: "Hello" });
      expect((yield* Effect.flip(send("Hello")))._tag).toBe("ALREADY_SENT");
      expect((yield* Effect.flip(send("Bye")))._tag).toBe("DECLINED");
      expect(quark.asked.map((a) => a.answer)).toEqual(["confirmed", "cancelled"]);
      // What it keeps outlasts a restart, as it does in Matter.
      yield* quark.restart;
      expect((yield* quark.read(Outbox.state)).sent.map((s) => s.text)).toEqual(["Hello"]);
    }),
);

const Probe = defineService("probe", {
  readLater: {
    input: { days: Schema.FiniteFromString },
    output: Schema.Finite,
    tool: { title: "Later", description: "Days later.", read: true },
  },
  hold: { output: Schema.String, permission: "hold" },
  allowed: { output: Schema.Boolean },
});

it.effect("an agent's tool takes its input as JSON, a call as its type", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(
      defineQuark({
        services: [Probe],
        start: Effect.succeed([
          implement(Probe, {
            readLater: ({ days }) => Effect.succeed(days),
            hold: () => Effect.never,
            allowed: () => Quark.allowed("hold"),
          }),
        ]),
      }),
    );
    expect(yield* quark.call(Probe.readLater, { days: 12 })).toBe(12);
    const result = yield* quark.agent.mcp("matter_quark_read_later", { days: "12" });
    expect(result.content).toEqual([{ type: "text", text: "12" }]);
  }),
);

it.effect("startQuark refuses a call whose allowed action is off, as Matter does", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    const definition = defineQuark({
      services: [Probe],
      start: Effect.succeed([
        implement(Probe, {
          readLater: ({ days }) => Effect.succeed(days),
          allowed: () => Quark.allowed("hold"),
          hold: () =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(gate)),
              Effect.as("sent"),
            ),
        }),
      ]),
    });
    // Off until the person turns it on: refused before the handler runs.
    const off = yield* startQuark(definition);
    expect(yield* Effect.flip(off.call(Probe.hold))).toMatchObject({ code: "PERMISSION_OFF" });
    expect(Deferred.isDoneUnsafe(entered)).toBe(false);
    const quark = yield* startQuark(definition, { permissions: { hold: true } });
    expect(yield* quark.call(Probe.allowed)).toBe(true);
    const held = yield* Effect.forkScoped(quark.call(Probe.hold));
    yield* Deferred.await(entered);
    yield* quark.permit("hold", false);
    expect(yield* quark.call(Probe.allowed)).toBe(false);
    expect(yield* Effect.flip(quark.call(Probe.hold))).toMatchObject({ code: "PERMISSION_OFF" });
    // A call already under way runs on: the re-check as it acts is runQuark's.
    yield* Deferred.succeed(gate, undefined);
    expect(yield* Fiber.join(held)).toBe("sent");
  }),
);

/** A method with a deadline of its own, whose handler waits for `gate`. */
const Slow = defineService("slow", {
  wait: { output: Schema.String, timeout: "2 seconds" },
  ask: { output: Schema.String, timeout: "2 seconds" },
});
const slowQuark = (gate: Effect.Effect<void>) =>
  defineQuark({
    services: [Slow],
    start: Effect.succeed([
      implement(Slow, {
        wait: () => Effect.as(gate, "answered"),
        ask: () =>
          Person.confirm({ title: "Go on?", confirmLabel: "Go on" }).pipe(
            Effect.andThen(gate),
            Effect.as("answered"),
          ),
      }),
    ]),
  });

it.effect(
  "a call past its method's declared timeout fails as the host fails it, on the test's clock",
  () =>
    Effect.gen(function* () {
      const quark = yield* startQuark(slowQuark(Effect.never));
      const waiting = yield* Effect.forkScoped(quark.call(Slow.wait));
      yield* TestClock.adjust("1999 millis");
      expect(waiting.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 millis");
      expect(yield* Effect.flip(Fiber.join(waiting))).toMatchObject({
        code: "QUARK_TIMEOUT",
        message: "quark didn't answer wait within 2 s.",
      });
    }),
);

it.effect(
  "a call past its deadline fails then, while its handler's cleanup still runs, as on the host",
  () =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>();
      const cleaned = yield* Deferred.make<void>();
      const cleanup = Deferred.await(release).pipe(
        Effect.andThen(Deferred.succeed(cleaned, undefined)),
      );
      const quark = yield* startQuark(slowQuark(Effect.ensuring(Effect.never, cleanup)));
      const waiting = yield* Effect.forkScoped(quark.call(Slow.wait));
      yield* TestClock.adjust("2 seconds");
      // Answered while the cleanup still waits: a runner that waited for it never answers.
      expect(yield* Effect.flip(Fiber.join(waiting))).toMatchObject({ code: "QUARK_TIMEOUT" });
      expect(yield* Deferred.isDone(cleaned)).toBe(false);
      yield* Deferred.succeed(release, undefined);
      yield* Deferred.await(cleaned);
    }),
);

it.effect(
  "the person's time on a call's card doesn't count against its deadline, as on the host",
  () =>
    Effect.gen(function* () {
      // The person takes five seconds to answer; the handler then answers at once.
      const shown = yield* Deferred.make<void>();
      const quark = yield* startQuark(slowQuark(Effect.void), {
        answer: () =>
          Deferred.succeed(shown, undefined).pipe(
            Effect.andThen(Effect.sleep("5 seconds")),
            Effect.as("confirmed" as const),
          ),
      });
      const asking = yield* Effect.forkScoped(quark.call(Slow.ask));
      yield* Deferred.await(shown);
      // Past the call's two seconds, with the card still waiting: it goes on.
      yield* TestClock.adjust("3 seconds");
      expect(asking.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("2 seconds");
      expect(yield* Fiber.join(asking)).toBe("answered");
    }),
);

it.effect("a start that fails ends what it acquired", () =>
  Effect.gen(function* () {
    const released = yield* Deferred.make<void>();
    const failed = yield* Effect.flip(
      Effect.scoped(
        startQuark(
          defineQuark({
            services: [],
            start: Effect.gen(function* () {
              yield* Effect.acquireRelease(Effect.void, () =>
                Deferred.succeed(released, undefined),
              );
              return yield* new StateUnreadable({ file: "probe.json" });
            }),
          }),
        ),
      ),
    );
    expect((failed as { _tag: string })._tag).toBe("STATE_UNREADABLE");
    expect(yield* Deferred.isDone(released)).toBe(true);
  }),
);

const Titles = defineService("titles", {
  make: { output: Schema.Struct({ title: Schema.String }) },
});
const titles = defineQuark({
  services: [Titles],
  start: Effect.succeed([
    implement(Titles, {
      make: () =>
        Generate.run({
          prompt: "Name this",
          purpose: "Title",
          output: Schema.Struct({ title: Schema.String }),
        }),
    }),
  ]),
});

it.effect("a generation uses the runner script and decodes its answer", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(titles, {
      generate: ({ prompt, purpose }) => Effect.succeed({ title: `${purpose}: ${prompt}` }),
    });
    expect(yield* quark.call(Titles.make)).toEqual({ title: "Title: Name this" });
    const malformed = yield* startQuark(titles, { generate: () => Effect.succeed({ title: 7 }) });
    expect((yield* Effect.flip(malformed.call(Titles.make))).code).toBe("GENERATE_UNREADABLE");
  }),
);

it.effect("generation without a script fails as where no agent is set up", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(titles);
    expect((yield* Effect.flip(quark.call(Titles.make))).code).toBe("GENERATE_UNAVAILABLE");
  }),
);

class Full extends CodedError<Full>()("FULL", {
  fields: { count: Schema.Int },
  message: "Full.",
  guidance: "Wait.",
  agentGuidance: "Retry later.",
}) {}

const Shelf = publicInterface(
  { provider: "shelf", name: "shelf" },
  { v1: { count: { output: Schema.Int } } },
);
// Another quark's contract of the same name and version: only its provider differs.
const Elsewhere = publicInterface(
  { provider: "elsewhere", name: "shelf" },
  { v1: { count: { output: Schema.Int } } },
);

it.effect("a contract version the quark implements is called by its ref, and only its own", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(
      defineQuark({
        services: [Shelf.v1],
        start: Effect.succeed([implement(Shelf.v1, { count: () => Effect.succeed(42) })]),
      }),
    );
    expect(yield* quark.call(Shelf.v1.count)).toBe(42);
    const foreign = yield* Effect.exit(quark.call(Elsewhere.v1.count));
    expect(Exit.isFailure(foreign) && Cause.hasDies(foreign.cause)).toBe(true);
  }),
);

const Desk = defineService("desk", {
  count: { output: Schema.Int },
  add: { errors: [Full], tool: { title: "Add", description: "Adds one." } },
  broken: { errors: [Full], tool: { title: "Broken", description: "Fails and has a bug." } },
  held: { output: Schema.String },
});
const desk = (held: {
  started: Deferred.Deferred<void>;
  ended: Deferred.Deferred<Exit.Exit<string>>;
}) =>
  defineQuark({
    services: [Desk],
    start: Effect.succeed([
      implement(Desk, {
        count: () => Effect.succeed(42),
        add: () => Effect.fail(new Full({ count: 5 })),
        // A declared failure beside a defect: a bug, as Matter's process reads it.
        broken: () =>
          Effect.failCause(
            Cause.combine(Cause.fail(new Full({ count: 5 })), Cause.die(new Error("a bug"))),
          ),
        held: () =>
          Deferred.succeed(held.started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onExit((exit) => Deferred.succeed(held.ended, exit)),
          ),
      }),
    ]),
  });
const gates = Effect.all({
  started: Deferred.make<void>(),
  ended: Deferred.make<Exit.Exit<string>>(),
});

it.effect("a stopped quark answers no call, and a call running as it stops is stopped", () =>
  Effect.gen(function* () {
    const held = yield* gates;
    const quark = yield* startQuark(desk(held));
    const running = yield* quark.call(Desk.held).pipe(Effect.forkScoped);
    yield* Deferred.await(held.started);
    yield* quark.stop;
    expect(Exit.hasInterrupts(yield* Deferred.await(held.ended))).toBe(true);
    expect((yield* Effect.flip(Fiber.join(running)))._tag).toBe("ABORTED");
    expect((yield* Effect.flip(quark.call(Desk.count)))._tag).toBe("QUARK_NOT_RUNNING");
    // Its tools are still its tools: an agent reads the same refusal.
    const told = (yield* quark.agent.mcp("matter_quark_add")).content[0];
    expect(told?.type === "text" && JSON.parse(told.text)).toMatchObject({
      ok: false,
      code: "QUARK_NOT_RUNNING",
    });
    yield* quark.restart;
    expect(yield* quark.call(Desk.count)).toBe(42);
  }),
);

it.effect("an agent reads a failure as Matter's endpoint writes it, and a bug as no failure", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(desk(yield* gates));
    const read = (result: { content: readonly { type: string; text?: string }[] }) =>
      JSON.parse(result.content[0]?.text ?? "null") as unknown;
    // Its fields, and the agent's next step where the person's differs.
    expect(read(yield* quark.agent.mcp("matter_quark_add"))).toEqual({
      ok: false,
      code: "FULL",
      message: "Full.",
      guidance: "Retry later.",
      count: 5,
    });
    const bug = yield* Effect.exit(quark.agent.mcp("matter_quark_broken"));
    expect(Exit.isFailure(bug) && Cause.hasDies(bug.cause)).toBe(true);
    const typed = yield* Effect.exit(quark.agent.call(Desk.broken));
    expect(Exit.isFailure(typed) && Cause.hasDies(typed.cause)).toBe(true);
  }),
);

it.effect("a caller that stops waiting for its call ends the call", () =>
  Effect.gen(function* () {
    const held = yield* gates;
    const quark = yield* startQuark(desk(held));
    const waiting = yield* quark.call(Desk.held).pipe(Effect.forkScoped);
    yield* Deferred.await(held.started);
    yield* Fiber.interrupt(waiting);
    expect(Exit.hasInterrupts(yield* Deferred.await(held.ended))).toBe(true);
    expect(yield* quark.call(Desk.count)).toBe(42);
  }),
);

it.effect("startQuark answers confirm, typed input and alternatives outside a call", () =>
  Effect.gen(function* () {
    let result: readonly unknown[] = [];
    const card = { title: "Continue?", confirmLabel: "Allow" };
    const definition = defineQuark({
      services: [],
      start: Effect.gen(function* () {
        yield* Quark.confirm(card);
        const typed = yield* Quark.ask({ ...card, input: { label: "Password", secret: true } });
        const picked = yield* Quark.pick({ ...card, alternative: { label: "Always allow" } });
        const declined = yield* Effect.result(Quark.confirm({ ...card, danger: true }));
        result = [Redacted.isRedacted(typed), Redacted.value(typed), picked, declined];
        return [];
      }),
    });
    const quark = yield* startQuark(definition, {
      answer: (input) =>
        input.input
          ? { decision: "confirmed", inputValue: "test-credential" }
          : input.alternative
            ? { decision: "confirmed", alternative: true }
            : input.danger
              ? { decision: "cancelled", note: "Stop here" }
              : "confirmed",
    });
    expect(result).toEqual([
      true,
      "test-credential",
      "alternative",
      expect.objectContaining({
        failure: expect.objectContaining({ _tag: "DECLINED", note: "Stop here" }),
      }),
    ]);
    expect(quark.asked).toHaveLength(4);
    expect(quark.asked[1]?.input.input).toEqual({ label: "Password", secret: true });
  }),
);

const personNative = (outcome: Record<string, unknown>) =>
  Effect.gen(function* () {
    const asked: unknown[] = [];
    const native = {
      Confirm: ({ input }: { input: unknown }) =>
        Effect.sync(() => {
          asked.push(input);
          return outcome;
        }),
    } as unknown as Native;
    const world = yield* makeWorld({ grants: {}, seen: false, connections: {} });
    const run = <A, E>(effect: Effect.Effect<A, E, Person | Call>) =>
      effect.pipe(
        Effect.provideService(Call, {
          id: "c",
          caller: { kind: "window" },
          agent: undefined,
          ownAgent: undefined,
          attach: () => Effect.void,
        }),
        Effect.provide(nativesOf(native, world) as never),
      ) as Effect.Effect<A, E>;
    return { asked, run };
  });

it.effect(
  "Person.ask redacts typed input, Person.pick distinguishes confirm vs alternative, and refusals map to DECLINED or ACTION_UNCONFIRMED",
  () =>
    Effect.gen(function* () {
      const card = { title: "Sign in?", confirmLabel: "Sign in" };
      const typed = yield* personNative({ decision: "confirmed", inputValue: "123456" });
      const code = yield* typed.run(
        Person.ask({
          ...card,
          danger: true,
          input: {
            label: "Code",
            pattern: "^\\d{6}$",
            source: { label: "Get a code", url: "https://example.com/code" },
          },
        }),
      );
      expect(Redacted.value(code)).toBe("123456");
      expect(String(code)).not.toContain("123456");
      expect(typed.asked).toEqual([
        {
          ...card,
          danger: true,
          rows: [],
          input: {
            label: "Code",
            pattern: "^\\d{6}$",
            source: { label: "Get a code", url: "https://example.com/code" },
          },
        },
      ]);

      const ask = { ...card, alternative: { label: "Always" } };
      expect(
        yield* (yield* personNative({ decision: "confirmed", alternative: true })).run(
          Person.pick(ask),
        ),
      ).toBe("alternative");
      expect(yield* (yield* personNative({ decision: "confirmed" })).run(Person.pick(ask))).toBe(
        "confirm",
      );

      expect(
        yield* Effect.flip(
          (yield* personNative({ decision: "cancelled", note: "Not today" })).run(
            Person.confirm(card),
          ),
        ),
      ).toMatchObject({
        _tag: "DECLINED",
        note: "Not today",
        agentGuidance: "The person said no, and wrote you `note`.",
      });
      expect(
        yield* Effect.flip(
          (yield* personNative({ decision: "timeout" })).run(Person.confirm(card)),
        ),
      ).toMatchObject({ _tag: "ACTION_UNCONFIRMED" });
    }),
);

it.effect("Person.notify sends its place by the view's name", () =>
  Effect.gen(function* () {
    const sent: unknown[] = [];
    const native = {
      Notify: ({ notification }: { notification: unknown }) =>
        Effect.sync(() => {
          sent.push(notification);
          return { outcome: "waiting" };
        }),
    } as unknown as Native;
    const world = yield* makeWorld({ grants: {}, seen: false, connections: {} });
    const view = { name: "entry", title: "Entry", params: Schema.Struct({ id: Schema.String }) };
    yield* Person.notify({ title: "Due", place: Palette.open(view, { id: "a" }) }).pipe(
      Effect.provide(nativesOf(native, world)),
    );
    expect(sent).toEqual([{ title: "Due", place: { view: "entry", params: { id: "a" } } }]);
  }),
);
