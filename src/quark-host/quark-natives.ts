// Matter's parts as a quark's run yields them (`src/sdk/backend/services.ts`),
// each reaching main through the channel's native requests (`NativeRpcs`,
// `rpc.ts`). Main checks every request against the channel's own quark;
// nothing here is trusted beyond the quark's own process.

import { randomUUID } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { OwnAgentEvent } from "../sdk/agent-journal.ts";
import {
  type Agents,
  Call,
  type Confirmation,
  Generate,
  GluonChanges,
  GluonRefs,
  Loopback,
  Palette,
  Person,
  Secrets,
  Setup,
  Windows,
} from "../sdk/backend/services.ts";
import type { CallAgentChange } from "../sdk/call-agent.ts";
import { type MatterFailure, matterFailureOf } from "../sdk/coded-error.ts";
import {
  arrivedFailure,
  DependencyUnavailable,
  GenerateFailure,
  GenerateTooLarge,
  GenerateUnavailable,
  GenerateUnreadable,
  GluonGone,
  GluonKindUnknown,
  InvalidInput,
} from "../sdk/failures.ts";
import type { GluonRef } from "../sdk/gluons.ts";
import type { JsonValue } from "../sdk/json.ts";
import type { LiveFrame } from "../sdk/live-frame.ts";
import { fitPalette } from "../sdk/palette.ts";
import { quickAnswerRequestSchema } from "../sdk/quick-answer.ts";
import { saidNeed, setupNeedsSchema } from "../sdk/setup.ts";
import { MATTER_AGENT } from "./agent-address-format.ts";
import { whileCalled } from "./call-life.ts";
import type { Channel } from "./channel.ts";
import type { ProviderState } from "./process-protocol.ts";
import { asks } from "./quark-confirm.ts";
import { type Failure, isFailure, type NativeRpcs } from "./rpc.ts";

/** What the quark's process asks main, as its channel calls it. */
export type Native = Channel<RpcGroup.Rpcs<typeof NativeRpcs>>["client"];
export { isFailure };

/** What main tells the process of its world, as it changes, for whichever
 * run is current: read by the services below and by the poller. */
export interface World {
  /** The allowed actions the person grants it now, by key. */
  readonly grants: SubscriptionRef.SubscriptionRef<Readonly<Record<string, boolean>>>;
  /** Something of it is on screen: a window, its Settings page or a gluon. */
  readonly seen: SubscriptionRef.SubscriptionRef<boolean>;
  /** Its providers as Matter has them, by quark ID. */
  readonly providers: SubscriptionRef.SubscriptionRef<Readonly<Record<string, ProviderState>>>;
  /** Each secret key the person set through Matter. */
  readonly secretSets: PubSub.PubSub<string>;
  /** What changed about agents that called it. */
  readonly agentNews: PubSub.PubSub<OwnAgentEvent>;
  readonly callAgents: PubSub.PubSub<CallAgentChange>;
  /** Each follow of a provider's state the quark has open, by its name:
   * what reads its frames as main sends them. */
  readonly follows: Map<string, (frame: LiveFrame) => void>;
}

export const makeWorld = (start: {
  readonly grants: Readonly<Record<string, boolean>>;
  readonly seen: boolean;
  readonly connections: Readonly<Record<string, ProviderState>>;
}) =>
  Effect.gen(function* () {
    return {
      grants: yield* SubscriptionRef.make(start.grants),
      seen: yield* SubscriptionRef.make(start.seen),
      providers: yield* SubscriptionRef.make(start.connections),
      secretSets: yield* PubSub.unbounded<string>(),
      agentNews: yield* PubSub.unbounded<OwnAgentEvent>(),
      callAgents: yield* PubSub.unbounded<CallAgentChange>(),
      follows: new Map(),
    } satisfies World;
  });

/** A failure main answered, as the quark's code reads it: one of Matter's,
 * with main's code and words. */
export const fromMain = (failure: Failure): MatterFailure => matterFailureOf(failure);

/** A native request's answer, failing only as main refused it, as one of
 * Matter's failures. Any other failure is the channel's: the process is
 * ending, which nothing in the quark's code could act on. */
const answered = <A, E>(request: Effect.Effect<A, E>): Effect.Effect<A, MatterFailure> =>
  Effect.catch(request, (error) =>
    isFailure(error) ? Effect.fail(fromMain(error)) : Effect.die(error),
  );
/** Generate's answer, failing only as it declares. Main refusing with any
 * other code means no agent could be asked (its process isn't running, or
 * ended as it answered), which the quark's log names; a failure with no code
 * is main's bug. */
const generated = <A, E>(request: Effect.Effect<A, E>): Effect.Effect<A, GenerateFailure> =>
  Effect.catch(request, (error) => {
    if (!isFailure(error) || error.code === undefined) return Effect.die(error);
    const failure = arrivedFailure(GenerateFailure, error);
    return Schema.is(GenerateFailure)(failure)
      ? Effect.fail(failure)
      : Effect.logWarning(`No agent could be asked for a quick answer: ${failure.code}`).pipe(
          Effect.andThen(Effect.fail(new GenerateUnavailable({ reason: "failed" }))),
        );
  });
/** What a held reference's request declares, by its code; any other is Matter's. */
const GluonRefFailures = Schema.Union([GluonKindUnknown, GluonGone, DependencyUnavailable]);
/** Main's reference, failing as a held reference's request declares. */
const gluonRef = <E>(request: Effect.Effect<{ readonly ref: GluonRef }, E>) =>
  request.pipe(
    Effect.map(({ ref }) => ref),
    Effect.catch((error) =>
      isFailure(error) && error.code !== undefined
        ? Effect.fail(arrivedFailure(GluonRefFailures, error) as never)
        : Effect.die(error),
    ),
  );

/** A native request that declares no failure: any is the channel's. */
const settled = <A, E>(request: Effect.Effect<A, E>): Effect.Effect<A> =>
  Effect.catch(request, Effect.die);

/** The person, as the quark's calls ask and tell them through main. Main
 * draws the card in the call (it parses `ask` itself, `confirmationInputSchema`). */
const personOf = (native: Native): typeof Person.Service => ({
  ...asks("Person", (ask: Confirmation, what) =>
    Effect.gen(function* () {
      const call = yield* Call;
      yield* whileCalled(call, what);
      return yield* settled(
        native.Confirm({ call: call.id, input: { ...ask, rows: ask.rows ?? [] } }),
      );
    }),
  ),
  notify: Effect.fn("Person.notify")(function* ({ place, ...notification }) {
    yield* answered(
      native.Notify({
        notification: {
          ...notification,
          ...(place
            ? { place: { view: place.view, ...(place.params ? { params: place.params } : {}) } }
            : {}),
        },
      }),
    );
  }),
});

/** Agents, as the quark tells them things: Matter's, or one behind a call. */
export const agentsTell =
  (native: Native): (typeof Agents.Service)["tell"] =>
  (to, text) =>
    Effect.gen(function* () {
      // The agent's own name for itself, as main stamped it: main says
      // whether it can be told (one outside Matter, or gone, can't).
      yield* answered(native.TellAgent({ to: to === "matter" ? MATTER_AGENT : to.id, text }));
    }).pipe(Effect.withSpan("Agents.tell"));

const windowsOf = (native: Native): typeof Windows.Service => ({
  open: Effect.fn("Windows.open")(function* (view, params) {
    const call = yield* Call;
    yield* whileCalled(call, "Windows.open");
    yield* answered(
      native.Open({ call: call.id, place: { view: view.name, params: params as JsonValue } }),
    );
  }),
});

/** The quark's secrets: main keeps them for its installation. */
const secretsOf = (native: Native, world: World): typeof Secrets.Service => {
  const request = (body: { action: "get" | "set" | "delete"; key: string; value?: string }) =>
    answered(native.Secret({ request: body }));
  return {
    get: Effect.fn("Secrets.get")(function* (key) {
      // A store that can't answer (a file it can't read, the installation removed)
      // is Matter's failure, with its code and the person's way out.
      const { value } = yield* request({ action: "get", key });
      return typeof value === "string" ? Option.some(Redacted.make(value)) : Option.none();
    }),
    set: Effect.fn("Secrets.set")(function* (key, value) {
      yield* request({ action: "set", key, value: Redacted.value(value) });
    }),
    remove: Effect.fn("Secrets.remove")(function* (key) {
      yield* request({ action: "delete", key });
    }),
    changes: Stream.fromPubSub(world.secretSets),
  };
};

const paletteOf = (native: Native): typeof Palette.Service => {
  let last: string | undefined;
  const lane = Semaphore.makeUnsafe(1);
  return {
    publish: Effect.fn("Palette.publish")(function* (entries, options) {
      const index = yield* Effect.try({
        try: () => fitPalette(entries, options?.search),
        catch: () =>
          new InvalidInput({
            description:
              "Give each palette entry and action its own ID and at most eight actions per entry.",
          }),
      });
      // A decoded index, plain data, compared by value: it stringifies.
      // @effect-diagnostics-next-line globalJsonInEffect:off
      const text = JSON.stringify(index);
      if (text === last) return;
      yield* settled(native.Palette(index));
      last = text;
    }, lane.withPermit),
  };
};
const loopbackOf = (native: Native): typeof Loopback.Service => ({
  offer: Effect.fn("Loopback.offer")(function* (port) {
    const id = randomUUID();
    yield* Effect.acquireRelease(settled(native.LoopbackOffer({ id, port })), () =>
      // The process ending withdraws it all the same.
      Effect.ignore(native.LoopbackWithdraw({ id })),
    );
  }),
});
const setupOf = (native: Native): typeof Setup.Service => ({
  needs: Effect.fn("Setup.needs")(function* (needs) {
    // A setting crosses by its key.
    const crossing = Array.isArray(needs)
      ? needs.map((need) => (typeof need?.setting === "object" ? saidNeed(need) : need))
      : needs;
    const parsed = yield* Schema.decodeUnknownEffect(setupNeedsSchema)(crossing, {
      onExcessProperty: "error",
    }).pipe(
      Effect.mapError(
        () =>
          new InvalidInput({
            description:
              "Give at most twenty setup needs with a settings page or setting, short label and declared actions.",
          }),
      ),
    );
    yield* settled(native.Setup({ needs: parsed }));
  }),
});

/** The services every run has, whatever the quark declares. */
export const nativesOf = (native: Native, world: World) =>
  Context.make(Person, personOf(native)).pipe(
    Context.add(Palette, paletteOf(native)),
    Context.add(Setup, setupOf(native)),
    Context.add(Loopback, loopbackOf(native)),
    Context.add(Windows, windowsOf(native)),
    Context.add(Secrets, secretsOf(native, world)),
    Context.add(GluonChanges, {
      changed: (kind, id) =>
        settled(native.GluonChanged({ kind, ...(id === undefined ? {} : { id }) })),
    }),
    Context.add(GluonRefs, {
      ref: (provider, service, kind, id) =>
        gluonRef(native.GluonRef({ provider, service, kind, id })),
      named: (call, { quark, kind, id }) =>
        whileCalled(call, "Gluons.named").pipe(
          Effect.andThen(gluonRef(native.GluonRef({ provider: quark, call: call.id, kind, id }))),
        ),
    }),
    Context.add(Generate, {
      run: Effect.fn("Generate.run")(function* ({
        prompt,
        output,
        purpose,
      }: Parameters<(typeof Generate.Service)["run"]>[0]) {
        const document = Schema.toJsonSchemaDocument(output, { onExcessProperty: "error" });
        const schema = {
          ...document.schema,
          ...(Object.keys(document.definitions).length ? { $defs: document.definitions } : {}),
        };
        const request = yield* Schema.decodeUnknownEffect(quickAnswerRequestSchema)({
          prompt,
          schema,
          purpose,
        }).pipe(Effect.mapError(() => new GenerateTooLarge()));
        const { value } = yield* generated(native.Generate(request));
        return yield* Schema.decodeUnknownEffect(output)(value, { onExcessProperty: "error" }).pipe(
          Effect.mapError(() => new GenerateUnreadable()),
        );
      }),
    }),
  );
