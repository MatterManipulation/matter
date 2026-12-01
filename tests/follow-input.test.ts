// A state with an input, as its author tests it (`startQuark`, on the test's
// clock): its handler runs from the first reader of an input to the last,
// once per input, and what ends it ends what it began.

import { expect, it } from "@effect/vitest";
import { CodedError, defineService } from "@matter/sdk";
import { defineQuark, implement, State } from "@matter/sdk/backend";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { QUARK_LIMITS } from "../src/sdk/limits.ts";
import { startQuark } from "../src/testing/index.ts";

class NotReady extends CodedError<NotReady>()("DEVICE_NOT_READY", { message: "Not ready." }) {}

/** A device's id, whose decoding for "stuck" never ends, as a decoder that
 * waits on something can. */
const Id = Schema.String.pipe(
  Schema.decodeTo(
    Schema.String,
    SchemaTransformation.transformEffect({
      decode: (id) => (id === "stuck" ? Effect.never : Effect.succeed(id)),
      encode: Effect.succeed,
    }),
  ),
);

const Devices = defineService("devices", {
  log: {
    input: { id: Id },
    state: Schema.Struct({ lines: Schema.Array(Schema.String) }),
    errors: [NotReady],
  },
});

/** A device as the quark reaches it: what it printed, which a log follows,
 * how many logs began and ended, and the most it held at once. Opening waits
 * for `ready`; letting a log go says `releasing`, then waits for `letGo`. */
class Device extends Context.Service<
  Device,
  {
    readonly printed: SubscriptionRef.SubscriptionRef<readonly string[]>;
    readonly ready: Deferred.Deferred<void>;
    readonly entered: Deferred.Deferred<void>;
    readonly began: Ref.Ref<number>;
    readonly ended: Ref.Ref<number>;
    readonly releasing: Deferred.Deferred<void>;
    readonly letGo: Deferred.Deferred<void>;
    /** What "breaks-late" waits for before it dies letting go. */
    readonly breakNow: Deferred.Deferred<void>;
    readonly held: Ref.Ref<number>;
    readonly peak: Ref.Ref<number>;
  }
>()("test/Device") {}

type DeviceOf = Context.Service.Shape<typeof Device>;

/** Work that stops of something other than its scope's end, each after
 * setting one value: interrupted from within, and a failure or a defect
 * that arrives with an interruption. */
const stoppedWork = {
  "work-interrupted": () => Cause.interrupt(),
  "work-fails-interrupted": () => Cause.combine(Cause.fail(new NotReady()), Cause.interrupt()),
  "work-dies-interrupted": () =>
    Cause.combine(Cause.die(new Error("It broke as it went")), Cause.interrupt()),
};

const definition = (device: DeviceOf) =>
  defineQuark({
    services: [Devices],
    provide: Layer.succeed(Device, device),
    start: Effect.succeed([
      implement(Devices, {
        log: Effect.fn(function* ({ id }) {
          const device = yield* Device;
          yield* Effect.acquireRelease(
            Effect.all([
              Ref.update(device.began, (n) => n + 1),
              Ref.updateAndGet(device.held, (n) => n + 1).pipe(
                Effect.flatMap((held) => Ref.update(device.peak, (peak) => Math.max(peak, held))),
              ),
            ]),
            // A device that breaks as it lets go doesn't wait to be let go.
            () =>
              Deferred.succeed(device.releasing, undefined).pipe(
                Effect.andThen(
                  id === "breaks-late"
                    ? Deferred.await(device.breakNow)
                    : id.startsWith("breaks")
                      ? Effect.void
                      : Deferred.await(device.letGo),
                ),
                Effect.andThen(Ref.update(device.held, (n) => n - 1)),
                Effect.andThen(Ref.update(device.ended, (n) => n + 1)),
                // The late one breaks once it has let go, when told to.
                Effect.andThen(
                  id === "breaks-late" ? Effect.die(new Error("It broke letting go")) : Effect.void,
                ),
              ),
          );
          // A device whose letting go breaks: a bug in the quark's cleanup.
          if (id.startsWith("breaks"))
            yield* Effect.addFinalizer(() => Effect.die(new Error("The device wouldn't let go")));
          // One that never opens, whose cleanup dies as it is stopped.
          if (id === "hangs")
            return yield* Effect.never.pipe(
              Effect.ensuring(Effect.die(new Error("It broke as it was stopped"))),
            );
          // One that breaks as it opens, too.
          if (id === "breaks-opening") return yield* Effect.fail(new NotReady());
          yield* Deferred.succeed(device.entered, undefined);
          yield* Deferred.await(device.ready);
          const log = yield* State.memory(Devices.log, { lines: [] });
          return {
            state: log,
            // Work whose cleanup dies as its follow is let go, for one, and
            // work that sets one value and ends, for another.
            work:
              id === "work-ends"
                ? log.set({ lines: ["once"] })
                : id in stoppedWork
                  ? Effect.andThen(
                      log.set({ lines: ["once"] }),
                      Effect.failCause(stoppedWork[id as keyof typeof stoppedWork]()),
                    )
                  : id === "working-breaks"
                    ? Effect.never.pipe(
                        Effect.ensuring(Effect.die(new Error("It broke as it stopped"))),
                      )
                    : SubscriptionRef.changes(device.printed).pipe(
                        Stream.runForEach((printed) =>
                          printed.includes("fail")
                            ? Effect.fail(new NotReady())
                            : log.set({ lines: printed.map((line) => `${id}:${line}`) }),
                        ),
                      ),
          };
        }),
      }),
    ]),
  });

/** A device, ready at once unless `ready` is false, letting go at once
 * unless `letGo` is false, and the quark on it. */
const onDevice = (ready = true, letGo = true) =>
  Effect.gen(function* () {
    const device = {
      printed: yield* SubscriptionRef.make<readonly string[]>([]),
      ready: yield* Deferred.make<void>(),
      entered: yield* Deferred.make<void>(),
      began: yield* Ref.make(0),
      ended: yield* Ref.make(0),
      releasing: yield* Deferred.make<void>(),
      letGo: yield* Deferred.make<void>(),
      breakNow: yield* Deferred.make<void>(),
      held: yield* Ref.make(0),
      peak: yield* Ref.make(0),
    };
    if (ready) yield* Deferred.succeed(device.ready, undefined);
    if (letGo) yield* Deferred.succeed(device.letGo, undefined);
    const quark = yield* startQuark(definition(device));
    return { device, quark };
  });

it.effect(
  "one handler serves every reader of an input, from the first to the last, and another input is another",
  () =>
    Effect.gen(function* () {
      const { device, quark } = yield* onDevice();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const first = yield* quark.follow(Devices.log, { id: "pixel" });
          const second = yield* quark.follow(Devices.log, { id: "pixel" });
          yield* SubscriptionRef.set(device.printed, ["boot"]);
          expect((yield* second.until(({ lines }) => lines.length === 1)).lines).toEqual([
            "pixel:boot",
          ]);
          yield* first.until(({ lines }) => lines.length === 1);
          expect(yield* Ref.get(device.began)).toBe(1);
          const other = yield* quark.follow(Devices.log, { id: "tablet" });
          expect((yield* other.until(({ lines }) => lines.length === 1)).lines).toEqual([
            "tablet:boot",
          ]);
          expect(yield* Ref.get(device.began)).toBe(2);
          expect(yield* Ref.get(device.ended)).toBe(0);
        }),
      );
      // The scope's end is every reader leaving.
      expect(yield* Ref.get(device.ended)).toBe(2);
    }),
);

it.effect(
  "a reader that leaves while it opens interrupts the opening, and what it began ends",
  () =>
    Effect.gen(function* () {
      const { device, quark } = yield* onDevice(false);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* quark.follow(Devices.log, { id: "pixel" });
          yield* Deferred.await(device.entered);
        }),
      );
      expect(yield* Ref.get(device.began)).toBe(1);
      expect(yield* Ref.get(device.ended)).toBe(1);
    }),
);

it.effect(
  "its work's declared failure ends the read with it, and the next read opens it anew",
  () =>
    Effect.gen(function* () {
      const { device, quark } = yield* onDevice();
      yield* SubscriptionRef.set(device.printed, ["fail"]);
      const failed = yield* Effect.scoped(
        Effect.flatMap(quark.follow(Devices.log, { id: "pixel" }), (log) =>
          Effect.flip(log.until(() => false)),
        ),
      );
      expect(failed).toBeInstanceOf(NotReady);
      yield* SubscriptionRef.set(device.printed, ["boot"]);
      const read = yield* Effect.scoped(
        Effect.flatMap(quark.follow(Devices.log, { id: "pixel" }), (log) =>
          log.until(({ lines }) => lines.length === 1),
        ),
      );
      expect(read.lines).toEqual(["pixel:boot"]);
      expect(yield* Ref.get(device.began)).toBe(2);
    }),
);

it.effect("an opening that runs past a call's 30 s ends the read", () =>
  Effect.gen(function* () {
    const { device, quark } = yield* onDevice(false);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const log = yield* quark.follow(Devices.log, { id: "pixel" });
        const waiting = yield* Effect.forkScoped(Effect.flip(log.until(() => true)));
        yield* Deferred.await(device.entered);
        yield* TestClock.adjust("29 seconds");
        expect(waiting.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 second");
        expect((yield* Fiber.join(waiting))._tag).toBe("QUARK_TIMEOUT");
      }),
    );
    // What it began is let go with its reader.
    expect(yield* Ref.get(device.ended)).toBe(1);
  }),
);

it.effect("the run ending ends every read, and what each began", () =>
  Effect.gen(function* () {
    const { device, quark } = yield* onDevice();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const log = yield* quark.follow(Devices.log, { id: "pixel" });
        yield* log.until(() => true);
        yield* quark.stop;
        expect((yield* Effect.flip(log.until(() => false)))._tag).toBe("QUARK_NOT_RUNNING");
        expect(yield* Ref.get(device.ended)).toBe(1);
      }),
    );
  }),
);

it.effect("an input whose decoding doesn't end is bounded as its opening is, a call's 30 s", () =>
  Effect.gen(function* () {
    const { device, quark } = yield* onDevice();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const following = yield* Effect.forkScoped(quark.follow(Devices.log, { id: "stuck" }));
        yield* TestClock.adjust("30 seconds");
        // Read at once, as a window's read is, its decoding part of its opening.
        expect(following.pollUnsafe()).toBeDefined();
        const log = yield* Fiber.join(following);
        expect((yield* Effect.flip(log.until(() => true)))._tag).toBe("QUARK_TIMEOUT");
        expect(yield* Ref.get(device.began)).toBe(0);
      }),
    );
  }),
);

/** A device whose letting go waits until the test lets it, and the quark on
 * it, for `body`; as `body` ends, whatever it found, the device lets go, so
 * nothing the test forked is left holding. */
const onHeldDevice = <A, E, R>(
  body: (on: Effect.Success<ReturnType<typeof onDevice>>) => Effect.Effect<A, E, R>,
) =>
  Effect.flatMap(onDevice(true, false), (on) =>
    body(on).pipe(Effect.ensuring(Deferred.succeed(on.device.letGo, undefined))),
  );

it.effect(
  "a read of an input whose last reader is still letting it go waits for that, then opens it anew",
  () =>
    onHeldDevice(({ device, quark }) =>
      Effect.gen(function* () {
        const first = yield* Scope.make();
        const log = yield* quark.follow(Devices.log, { id: "pixel" }).pipe(Scope.provide(first));
        yield* log.until(() => true);
        yield* Effect.forkScoped(Scope.close(first, Exit.void));
        yield* Deferred.await(device.releasing);
        const again = yield* Effect.forkScoped(
          Effect.scoped(
            Effect.flatMap(quark.follow(Devices.log, { id: "pixel" }), (read) =>
              read.until(() => true),
            ),
          ),
        );
        // Its read has run as far as it can before the first is let go.
        yield* TestClock.adjust("1 second");
        yield* Deferred.succeed(device.letGo, undefined);
        yield* Fiber.join(again);
        expect(yield* Ref.get(device.began)).toBe(2);
        expect(yield* Ref.get(device.peak)).toBe(1);
      }),
    ),
);

it.effect(
  "a read of an input whose last reader's release never ends waits a call's 30 s for it, then fails QUARK_TIMEOUT",
  () =>
    onHeldDevice(({ device, quark }) =>
      Effect.gen(function* () {
        const first = yield* Scope.make();
        const log = yield* quark.follow(Devices.log, { id: "pixel" }).pipe(Scope.provide(first));
        yield* log.until(() => true);
        // Its last reader leaves; its device never lets go.
        yield* Effect.forkScoped(Scope.close(first, Exit.void));
        yield* Deferred.await(device.releasing);
        const again = yield* Effect.forkScoped(
          Effect.scoped(
            Effect.flatMap(quark.follow(Devices.log, { id: "pixel" }), (read) =>
              Effect.flip(read.until(() => true)),
            ),
          ),
        );
        yield* TestClock.adjust("29 seconds");
        expect(again.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 second");
        const failure = yield* Fiber.join(again);
        expect(failure._tag).toBe("QUARK_TIMEOUT");
        expect(failure.guidance).toBe("Turn the quark off and on again.");
        // Never opened beside the one still being let go.
        expect(yield* Ref.get(device.began)).toBe(1);
      }),
    ),
);

it.effect(
  "work that ends leaves its value, and its readers, those who come after included, hear no more until the last has gone",
  () =>
    Effect.gen(function* () {
      const { device, quark } = yield* onDevice();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const first = yield* quark.follow(Devices.log, { id: "work-ends" });
          expect((yield* first.until(({ lines }) => lines.length === 1)).lines).toEqual(["once"]);
          // What the device prints now reaches no one: the work that fed it ended.
          yield* SubscriptionRef.set(device.printed, ["later"]);
          const waiting = yield* Effect.forkScoped(first.until(({ lines }) => lines[0] !== "once"));
          yield* TestClock.adjust("1 minute");
          expect(waiting.pollUnsafe()).toBeUndefined();
          // A reader who comes meanwhile shares it as it is.
          const second = yield* quark.follow(Devices.log, { id: "work-ends" });
          expect((yield* second.until(() => true)).lines).toEqual(["once"]);
          expect(yield* Ref.get(device.began)).toBe(1);
        }),
      );
      // Once every reader has gone, the next opens it anew.
      yield* Effect.scoped(
        Effect.flatMap(quark.follow(Devices.log, { id: "work-ends" }), (log) =>
          log.until(() => true),
        ),
      );
      expect(yield* Ref.get(device.began)).toBe(2);
    }),
);

/** What a reader of `id` hears after its work's one value, once its work has stopped. */
const afterStop = (id: keyof typeof stoppedWork) =>
  Effect.gen(function* () {
    const { quark } = yield* onDevice();
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const log = yield* quark.follow(Devices.log, { id });
        const heard = yield* Effect.forkScoped(Effect.exit(log.until(() => false)));
        yield* TestClock.adjust("1 minute");
        expect(heard.pollUnsafe()).toBeDefined();
        return yield* Fiber.join(heard);
      }),
    );
  });

it.effect("work interrupted from within, not by its scope's end, ends its read ABORTED", () =>
  Effect.gen(function* () {
    const heard = yield* afterStop("work-interrupted");
    expect(Exit.isFailure(heard) && Cause.findErrorOption(heard.cause)).toMatchObject({
      value: { _tag: "ABORTED" },
    });
  }),
);

it.effect("work's failure that arrives with an interruption ends its read with that failure", () =>
  Effect.gen(function* () {
    const heard = yield* afterStop("work-fails-interrupted");
    expect(Exit.isFailure(heard) && Cause.findErrorOption(heard.cause)).toMatchObject({
      value: expect.any(NotReady),
    });
  }),
);

it.effect("work's defect that arrives with an interruption ends its read as the defect", () =>
  Effect.gen(function* () {
    const heard = yield* afterStop("work-dies-interrupted");
    expect(Exit.isFailure(heard) && Cause.squash(heard.cause)).toMatchObject({
      message: "It broke as it went",
    });
  }),
);

it.effect("the run's end waits for a log still being let go", () =>
  onHeldDevice(({ device, quark }) =>
    Effect.gen(function* () {
      const first = yield* Scope.make();
      const log = yield* quark.follow(Devices.log, { id: "pixel" }).pipe(Scope.provide(first));
      yield* log.until(() => true);
      yield* Effect.forkScoped(Scope.close(first, Exit.void));
      yield* Deferred.await(device.releasing);
      const stopping = yield* Effect.forkScoped(quark.stop);
      yield* TestClock.adjust("1 second");
      expect(stopping.pollUnsafe()).toBeUndefined();
      yield* Deferred.succeed(device.letGo, undefined);
      yield* Fiber.join(stopping);
      expect(yield* Ref.get(device.held)).toBe(0);
    }),
  ),
);

it.effect("a run's follows still being let go count toward its 64: the 65th is refused", () =>
  onHeldDevice(({ device, quark }) =>
    Effect.gen(function* () {
      for (let at = 0; at < QUARK_LIMITS.follows; at++) {
        const scope = yield* Scope.make();
        const log = yield* quark.follow(Devices.log, { id: `${at}` }).pipe(Scope.provide(scope));
        yield* log.until(() => true);
        yield* Effect.forkScoped(Scope.close(scope, Exit.void));
      }
      // Every one of them is still letting its device go.
      yield* TestClock.adjust("1 second");
      expect(yield* Ref.get(device.held)).toBe(QUARK_LIMITS.follows);
      // Read in a scope the test leaves open: closing it would wait on the
      // held release too.
      const more = yield* quark
        .follow(Devices.log, { id: "more" })
        .pipe(Scope.provide(yield* Scope.make()));
      const refused = yield* Effect.flip(more.until(() => true));
      expect(refused._tag).toBe("FOLLOW_LIMIT");
      expect(yield* Ref.get(device.peak)).toBe(QUARK_LIMITS.follows);
    }),
  ),
);

it.effect(
  "a cleanup that dies after its work failed fails the scope of the reader that lets it go, as the bug it is",
  () =>
    Effect.gen(function* () {
      const { device, quark } = yield* onDevice();
      yield* SubscriptionRef.set(device.printed, ["fail"]);
      const scope = yield* Scope.make();
      const log = yield* quark.follow(Devices.log, { id: "breaks" }).pipe(Scope.provide(scope));
      expect((yield* Effect.flip(log.until(() => false)))._tag).toBe("DEVICE_NOT_READY");
      const closed = yield* Effect.exit(Scope.close(scope, Exit.void));
      expect(Exit.isFailure(closed) && Cause.hasDies(closed.cause)).toBe(true);
    }),
);

it.effect("the run's end waits for every follow being let go, though one of them breaks", () =>
  onHeldDevice(({ device, quark }) =>
    Effect.gen(function* () {
      for (const id of ["breaks-late", "held"]) {
        const scope = yield* Scope.make();
        const log = yield* quark.follow(Devices.log, { id }).pipe(Scope.provide(scope));
        yield* log.until(() => true);
        // Its reader leaves, and it lets go: the first breaks once told to.
        yield* Effect.forkScoped(Effect.exit(Scope.close(scope, Exit.void)));
      }
      const stopping = yield* Effect.forkScoped(Effect.exit(quark.stop));
      yield* TestClock.adjust("1 second");
      yield* Deferred.succeed(device.breakNow, undefined);
      yield* TestClock.adjust("1 second");
      // "held" still holds its device: the run hasn't ended.
      expect(stopping.pollUnsafe()).toBeUndefined();
      yield* Deferred.succeed(device.letGo, undefined);
      yield* Fiber.join(stopping);
      expect(yield* Ref.get(device.held)).toBe(0);
    }),
  ),
);

it.effect(
  "an opening that fails after a cleanup that dies fails its reader's scope as the bug it is",
  () =>
    Effect.gen(function* () {
      const { quark } = yield* onDevice();
      const scope = yield* Scope.make();
      const log = yield* quark
        .follow(Devices.log, { id: "breaks-opening" })
        .pipe(Scope.provide(scope));
      expect((yield* Effect.flip(log.until(() => true)))._tag).toBe("DEVICE_NOT_READY");
      const closed = yield* Effect.exit(Scope.close(scope, Exit.void));
      expect(Exit.isFailure(closed) && Cause.hasDies(closed.cause)).toBe(true);
    }),
);

it.effect("a run's end that lets a follow go whose cleanup dies says so to whoever ended it", () =>
  Effect.gen(function* () {
    const { quark } = yield* onDevice();
    const log = yield* quark
      .follow(Devices.log, { id: "breaks" })
      .pipe(Scope.provide(yield* Scope.make()));
    yield* log.until(() => true);
    // A read still waiting as the run ends hears that it isn't running.
    const waiting = yield* Effect.forkScoped(Effect.flip(log.until(() => false)));
    yield* TestClock.adjust("1 second");
    const stopped = yield* Effect.exit(quark.stop);
    expect(Exit.isFailure(stopped) && Cause.hasDies(stopped.cause)).toBe(true);
    expect((yield* Fiber.join(waiting)).code).toBe("QUARK_NOT_RUNNING");
  }),
);

it.effect(
  "a reader let go in the turn it reads opens it once and lets it go once, as a window's Watch does",
  () =>
    Effect.gen(function* () {
      const { device, quark } = yield* onDevice();
      const scope = yield* Scope.make();
      yield* quark.follow(Devices.log, { id: "pixel" }).pipe(Scope.provide(scope));
      yield* Scope.close(scope, Exit.void);
      yield* TestClock.adjust("1 second");
      expect([yield* Ref.get(device.began), yield* Ref.get(device.ended)]).toEqual([1, 1]);
    }),
);

it.effect("a run that ends in the turn a reader reads opens it once and lets it go once", () =>
  Effect.gen(function* () {
    const { device, quark } = yield* onDevice();
    yield* quark.follow(Devices.log, { id: "pixel" }).pipe(Scope.provide(yield* Scope.make()));
    yield* quark.stop;
    expect([yield* Ref.get(device.began), yield* Ref.get(device.ended)]).toEqual([1, 1]);
  }),
);

it.effect("of two readers yet to begin, the first leaving, the second opens it once", () =>
  Effect.gen(function* () {
    const { device, quark } = yield* onDevice();
    const first = yield* Scope.make();
    yield* quark.follow(Devices.log, { id: "pixel" }).pipe(Scope.provide(first));
    const second = yield* quark
      .follow(Devices.log, { id: "pixel" })
      .pipe(Scope.provide(yield* Scope.make()));
    yield* Scope.close(first, Exit.void);
    yield* second.until(() => true);
    expect(yield* Ref.get(device.began)).toBe(1);
  }),
);

it.effect(
  "an opening let go while it waits, whose cleanup dies, says so to whoever let it go",
  () =>
    Effect.gen(function* () {
      const { quark } = yield* onDevice();
      const scope = yield* Scope.make();
      yield* quark.follow(Devices.log, { id: "hangs" }).pipe(Scope.provide(scope));
      yield* TestClock.adjust("1 second");
      const closed = yield* Effect.exit(Scope.close(scope, Exit.void));
      expect(Exit.isFailure(closed) && Cause.hasDies(closed.cause)).toBe(true);
    }),
);

it.effect(
  "an opening past its deadline, whose cleanup dies as it is stopped, reads as the bug it is",
  () =>
    Effect.gen(function* () {
      const { quark } = yield* onDevice();
      const scope = yield* Scope.make();
      const log = yield* quark.follow(Devices.log, { id: "hangs" }).pipe(Scope.provide(scope));
      const read = yield* Effect.forkScoped(Effect.flip(log.until(() => true)));
      yield* TestClock.adjust(`${QUARK_LIMITS.callMs + 1000} millis`);
      expect((yield* Fiber.join(read))._tag).toBe("QUARK_TIMEOUT");
      const closed = yield* Effect.exit(Scope.close(scope, Exit.void));
      expect(Exit.isFailure(closed) && Cause.hasDies(closed.cause)).toBe(true);
    }),
);

it.effect("work let go whose cleanup dies says so to whoever let it go", () =>
  Effect.gen(function* () {
    const { quark } = yield* onDevice();
    const scope = yield* Scope.make();
    const log = yield* quark
      .follow(Devices.log, { id: "working-breaks" })
      .pipe(Scope.provide(scope));
    yield* log.until(() => true);
    // Its work has begun.
    yield* TestClock.adjust("1 second");
    const closed = yield* Effect.exit(Scope.close(scope, Exit.void));
    expect(Exit.isFailure(closed) && Cause.hasDies(closed.cause)).toBe(true);
  }),
);
