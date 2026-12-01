import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import { ChannelGone, openChannel, type Port } from "../src/quark-host/channel.ts";

/** Two ends of a channel that carries JSON, a message at a time, as Node's IPC does. */
function pair() {
  const listeners: [((message: unknown) => void)[], ((message: unknown) => void)[]] = [[], []];
  const goneListeners: [(() => void)[], (() => void)[]] = [[], []];
  const sent: unknown[][] = [[], []];
  let open = true;
  /** What a side sent while it was held, delivered once it is released. */
  const held: [unknown[] | undefined, unknown[] | undefined] = [undefined, undefined];
  const deliver = (side: 0 | 1, copy: unknown) =>
    setImmediate(() => {
      for (const listener of listeners[1 - side] ?? []) listener(copy);
    });
  const end = (side: 0 | 1): Port => ({
    send(message) {
      if (!open) return false;
      sent[side]?.push(message);
      const copy = JSON.parse(JSON.stringify(message));
      const holding = held[side];
      if (holding) holding.push(copy);
      else deliver(side, copy);
      return true;
    },
    listen(receive, gone) {
      listeners[side]?.push(receive);
      goneListeners[side]?.push(gone);
      return () => {};
    },
  });
  return {
    ends: [end(0), end(1)] as const,
    sent,
    /** What arrives at `side` from outside the channel's own ends. */
    inject(side: 0 | 1, message: unknown) {
      for (const listener of listeners[side] ?? []) listener(message);
    },
    /** Holds what `side` sends, as a process whose event loop is held does. */
    hold(side: 0 | 1) {
      held[side] = [];
    },
    release(side: 0 | 1) {
      for (const copy of held[side]?.splice(0) ?? []) deliver(side, copy);
      held[side] = undefined;
    },
    close() {
      open = false;
      for (const gone of [...goneListeners[0], ...goneListeners[1]]) gone();
    },
  };
}

class Refused extends Schema.TaggedError<Refused>()("Refused", { why: Schema.String }) {}
const Served = RpcGroup.make(
  Rpc.make("Echo", { payload: { text: Schema.String }, success: Schema.String, error: Refused }),
  Rpc.make("Hold", { success: Schema.Void }),
  Rpc.make("Die", { success: Schema.Void }),
);
const Nothing = RpcGroup.make();

/** Both ends of a channel, the far one serving `Served`; `held` resolves once
 * a Hold reached its handler, `interrupted` once it was interrupted there. */
const opened = (wire: ReturnType<typeof pair>, events: unknown[] = []) =>
  Effect.gen(function* () {
    const held = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<void>();
    yield* openChannel(wire.ends[1], {
      served: Served,
      called: Nothing,
      handlers: Served.toHandlers({
        Echo: ({ text }) =>
          text === "no" ? Effect.fail(new Refused({ why: "no" })) : Effect.succeed(text),
        Hold: () =>
          Deferred.succeed(held, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
          ),
        Die: () => Effect.die(new Error("a bug")),
      }),
      onEvent: (event) => events.push(event),
    });
    const near = yield* openChannel(wire.ends[0], {
      served: Nothing,
      called: Served,
      handlers: Nothing.toHandlers({}),
      onEvent: () => {},
    });
    return { ...near, held, interrupted };
  });

it.live(
  "a call crosses and answers, a refusal arrives typed, and an interrupt reaches the handler",
  () =>
    Effect.gen(function* () {
      const { client, held, interrupted } = yield* opened(pair());
      expect(yield* client.Echo({ text: "hi" })).toBe("hi");
      const refused = yield* Effect.exit(client.Echo({ text: "no" }));
      expect(refused).toMatchObject(Exit.fail(new Refused({ why: "no" })));
      const holding = yield* Effect.forkScoped(client.Hold(undefined));
      yield* Deferred.await(held);
      yield* Fiber.interrupt(holding);
      yield* Deferred.await(interrupted);
    }),
);

it.live("a handler's defect answers its own request alone; the rest of the channel goes on", () =>
  Effect.gen(function* () {
    const { client, held } = yield* opened(pair());
    const holding = yield* Effect.forkScoped(Effect.exit(client.Hold(undefined)));
    yield* Deferred.await(held);
    const died = yield* Effect.exit(client.Die(undefined));
    expect(Exit.isFailure(died)).toBe(true);
    expect(yield* client.Echo({ text: "still" })).toBe("still");
    expect(holding.pollUnsafe()).toBeUndefined();
  }),
);

it.live("what isn't one of the channel's messages is dropped, and the channel goes on", () =>
  Effect.gen(function* () {
    const wire = pair();
    const events: unknown[] = [];
    const { client, emit } = yield* opened(wire, events);
    for (const junk of [
      null,
      7,
      "c",
      ["c"],
      ["c", null],
      ["s", { tag: 1 }],
      ["x", {}],
      { type: "reply" },
    ])
      wire.inject(1, junk);
    wire.inject(0, ["s", { _tag: "Exit" }]);
    expect(emit({ said: 1 })).toBe(true);
    expect(yield* client.Echo({ text: "still" })).toBe("still");
    expect(events).toEqual([{ said: 1 }]);
  }),
);

/** Whether `exit` failed as Matter's own failure for a channel gone. */
const wentAway = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) && Cause.squash(exit.cause) instanceof ChannelGone;

it.live("the other end gone fails what waits on it at once, as Matter's own failure", () =>
  Effect.gen(function* () {
    const wire = pair();
    const { client, emit, held } = yield* opened(wire);
    const holding = yield* Effect.forkScoped(Effect.exit(client.Hold(undefined)));
    yield* Deferred.await(held);
    wire.close();
    expect(wentAway(yield* Fiber.join(holding))).toBe(true);
    expect(emit({})).toBe(false);
    expect(wentAway(yield* Effect.exit(client.Echo({ text: "late" })))).toBe(true);
  }),
);
