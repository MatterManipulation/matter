import { expect, it } from "@effect/vitest";
import { CodedError, defineService, GenerateUnavailable, publicInterface } from "@matter/sdk";
import { Call, defineQuark, Gluons, implement, Poller, Quark } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { NativeRpcs } from "../src/quark-host/rpc.ts";
import { gluonItemSchema } from "../src/sdk/gluons-schema.ts";
import { wireOf } from "../src/sdk/service.ts";

const Tally = defineService("tally", { total: { output: Schema.Int } });

class Source extends Context.Service<Source, { readonly value: number }>()("test/Source") {}
const logged: string[] = [];
const ended: string[] = [];

class Broke extends CodedError<Broke>()("BROKE", { message: "It broke." }) {}

/** A Poller as the host's: runs each check once, now, in a scope of its
 * own, and tells once. */
const pollOnce = Layer.succeed(Poller, {
  every: (_gap, check, tell) =>
    Effect.gen(function* () {
      const now = yield* Effect.exit(Effect.scoped(check));
      if (tell) yield* tell(now, undefined);
      return Effect.scoped(check);
    }),
});

it.effect(
  "a poll check runs with what start had and a scope of its own, and a failing tell is logged",
  () =>
    Effect.gen(function* () {
      const told: string[] = [];
      const closed: string[] = [];
      const checkNow = yield* Poller.every(
        "1 minute",
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() => Effect.sync(() => void closed.push("check")));
          return (yield* Source).value;
        }),
        {
          tell: (now) =>
            Effect.sync(() =>
              told.push(Exit.isSuccess(now) ? `value ${now.value}` : "failed"),
            ).pipe(Effect.andThen(Effect.fail(new GenerateUnavailable({ reason: "signed-out" })))),
        },
      );
      expect([told, closed, logged]).toEqual([["value 7"], ["check"], ["A poll's tell failed"]]);
      expect(yield* checkNow).toBe(7);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          pollOnce,
          Layer.succeed(Source, { value: 7 }),
          Logger.layer([
            Logger.make(({ message }) => void logged.push(String([message].flat()[0]))),
          ]),
        ),
      ),
    ),
);

it.effect(
  "forked work runs with what its caller had and the run's scope, never as the call that forked it",
  () =>
    Effect.gen(function* () {
      const fiber = yield* Quark.background(
        Effect.gen(function* () {
          // Held until the run ends, never the call.
          yield* Effect.addFinalizer(() => Effect.sync(() => void ended.push("work")));
          const source = yield* Source;
          const call = yield* Effect.serviceOption(Call);
          return { value: source.value * 2, call: call._tag };
        }),
      ).pipe(
        // Forked as a handler would: in a call, whose scope ends right after.
        Effect.provideService(Call, {
          id: "1",
          caller: { kind: "agent" },
          agent: undefined,
          ownAgent: undefined,
          attach: () => Effect.void,
        }),
        Effect.scoped,
      );
      expect(yield* Fiber.join(fiber)).toEqual({ value: 14, call: "None" });
      expect(ended).toEqual([]);
    }).pipe(
      Effect.provide(
        Layer.merge(
          // As the host's: forked into the run's scope, which the layer's is here.
          Layer.effect(
            Quark,
            Effect.map(Effect.scope, (run) => ({
              id: "test",
              dataDir: "/data",
              confirm: () => Effect.void,
              ask: () => Effect.die(new Error("No typed input in this test")),
              pick: () => Effect.die(new Error("No alternatives in this test")),
              background: <A, E>(work: Effect.Effect<A, E, Scope.Scope>) =>
                Effect.forkIn(Effect.provideService(work, Scope.Scope, run), run),
              allowed: () => Effect.succeed(false),
            })),
          ),
          Layer.succeed(Source, { value: 7 }),
        ),
      ),
    ),
);

it("Matter's hooks keep their names: a quark's service can't take one, and a gluon kind is a view's name", () => {
  expect(() => defineService("copies", { plan: {} })).toThrow(/Matter's hooks/);
  expect(() => defineService("forks", { fork: {} })).toThrow(/Matter's hooks/);
  expect(() => defineService("gluons-notes", { find: {} })).toThrow(/Matter's hooks/);
  expect(() => defineService("shell", { run: {} })).toThrow(/Matter's hooks/);
  expect(() => Gluons.of("Pinned_Note")).toThrow(/gluon kind is the name of a view/);
  expect(Gluons.of("pinned-note").find.service).toBe("gluons-pinned-note");
});

it("a gluon's hooks and its change notice take what a reference takes: code points, to the same limits", () => {
  const Pinned = Gluons.of("pinned-note");
  const passes = (checked: Effect.Effect<unknown, unknown>) =>
    Exit.isSuccess(Effect.runSyncExit(checked));
  const find = wireOf(Pinned.find);
  const describe = wireOf(Pinned.describe);
  const changed = NativeRpcs.requests.get("GluonChanged")?.payloadSchema as Schema.Codec<unknown>;
  const reference = Schema.decodeUnknownEffect(gluonItemSchema);
  const emoji = (count: number) => "😀".repeat(count);
  // Each boundary alone, at its limit and one past it: 512 emoji are 1,024
  // UTF-16 units and 200 are 400, so a limit counted in units refuses both.
  const boundaries: Record<
    string,
    [limit: number, (text: string) => Effect.Effect<unknown, unknown>]
  > = {
    "a reference's id": [512, (id) => reference({ kind: "pinned-note", id, title: "Note" })],
    "describe's id": [512, (id) => describe.input.decode({ id })],
    "a found item's id": [
      512,
      (id) => find.output.encode({ items: [{ id, title: "Note" }], more: false }),
    ],
    "the change notice's id": [
      512,
      (id) => Schema.encodeUnknownEffect(changed)({ kind: "pinned-note", id }),
    ],
    "a reference's title": [200, (title) => reference({ kind: "pinned-note", id: "note", title })],
    "a found item's title": [
      200,
      (title) => find.output.encode({ items: [{ id: "note", title }], more: false }),
    ],
    "a described title": [200, (title) => describe.output.encode({ title })],
    "a described status": [200, (status) => describe.output.encode({ title: "Note", status })],
    "a search's query": [200, (query) => find.input.decode({ query, limit: 50 })],
  };
  for (const [boundary, [limit, check]] of Object.entries(boundaries))
    expect([boundary, passes(check(emoji(limit))), passes(check(emoji(limit + 1)))]).toEqual([
      boundary,
      true,
      false,
    ]);
});

it("implement refuses a missing or undeclared member, and defineQuark a service listed twice", () => {
  expect(() => implement(Tally, {} as never)).toThrow(/total not implemented/);
  expect(() =>
    implement(Tally, { total: () => Effect.succeed(1), more: () => Effect.void } as never),
  ).toThrow(/more not declared/);
  // A handler under a name every object has is undeclared too, not found on the members' prototype.
  expect(() =>
    implement(Tally, { total: () => Effect.succeed(1), toString: () => Effect.void } as never),
  ).toThrow(/toString not declared/);
  const start = Effect.succeed([implement(Tally, { total: () => Effect.succeed(1) })]);
  expect(() => defineQuark({ services: [Tally, Tally], start } as never)).toThrow(/twice/);
  expect(() => defineQuark({ services: [Tally], uses: [Tally] as never, start })).toThrow(
    /contract's version/,
  );
});

it("a provider lists two versions of one contract as two services", () => {
  const Counter = publicInterface(
    { provider: "p", name: "counter" },
    { v1: { read: { output: Schema.Int } }, v2: { read: { output: Schema.Int } } },
  );
  const definition = defineQuark({
    services: [Counter.v1, Counter.v2],
    start: Effect.succeed([
      implement(Counter.v1, { read: () => Effect.succeed(1) }),
      implement(Counter.v2, { read: () => Effect.fail(new Broke()).pipe(Effect.orDie) }),
    ]),
  });
  expect(definition.services).toHaveLength(2);
});
