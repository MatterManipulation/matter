// A hosted quark's members as a test calls and reads them: a method as its
// window calls it, through the host; a tool as an agent calls it, through
// Matter's endpoint; a state member as a window follows it.

import { randomUUID } from "node:crypto";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Connection } from "../door/connection.ts";
import type { InstalledQuark } from "../home/registry.ts";
import type { Caller } from "../quark-host/callers.ts";
import { describeCall } from "../quark-host/described-calls.ts";
import type { HostServices } from "../quark-host/quark-host.ts";
import { QuarkLogs } from "../quark-host/quark-log.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import { Router } from "../quark-host/router.ts";
import type { MatterFailure } from "../sdk/coded-error.ts";
import type { MatterState } from "../sdk/contracts.ts";
import { failureOf } from "../sdk/errors.ts";
import { arrivedFailure } from "../sdk/failures.ts";
import type { JsonValue } from "../sdk/json.ts";
import type { LiveUpdate } from "../sdk/live-frame.ts";
import { serviceAddress } from "../sdk/routes.ts";
import { type AnyFollowRef, type AnyMethodRef, type AnyStateRef, wireOf } from "../sdk/service.ts";
import { frameReader } from "../state/frames.ts";
import type { endpointClient } from "./endpoint-client.ts";

/** A member crosses in its wire form (`wireOf`), as a window's does. An
 * input that doesn't encode goes as it is: main checks every input. */
const sent = (method: AnyMethodRef | AnyFollowRef, input: unknown) =>
  wireOf(method as AnyMethodRef)
    .input.encode(input)
    .pipe(Effect.orElseSucceed(() => input));

/** What an agent read, as JSON where it is JSON. */
const parsed = (text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
    Effect.orElseSucceed(() => undefined),
  );

type MemberRef = Pick<AnyMethodRef, "service" | "provider">;
type Serving = Pick<InstalledQuark, "manifest">;

/** Where a ref's member is served, among the quark under test and those
 * beside it. A contract version's ref says whose it is. A quark's own
 * service's doesn't: it is the quark's under test, or else the one quark
 * beside it that serves that name. */
/** A connection of the test's own, as a window's, for the scope it is made
 * in: the frames of its subscriptions reach `hear`, and its end ends them. */
const framesTo = (hear: (update: LiveUpdate) => void) =>
  Connection.make("window", {
    send: (path, args) => {
      if (path === "matter.subscribeServices") hear(args[0] as LiveUpdate);
      return true;
    },
    ask: (path) => Effect.die(new Error(`A quark's test isn't asked ${path}`)),
    presence: () => ({ visible: true, focused: true }),
    report: () => {},
  });

export function servedBy(quark: Serving, installed: readonly Serving[], ref: MemberRef) {
  const at = (each: Serving) => ({
    quark: each.manifest.id,
    route: serviceAddress(each.manifest.id, { name: ref.service }),
  });
  const serves = (each: Serving) => Object.hasOwn(each.manifest.services ?? {}, at(each).route);
  if (ref.provider !== undefined) {
    const provider = installed.find((each) => each.manifest.id === ref.provider);
    if (!provider)
      throw new Error(`${ref.provider} isn't in this test: add its folder to providers`);
    return at(provider);
  }
  if (serves(quark)) return at(quark);
  const beside = installed.filter((each) => each !== quark && serves(each));
  if (beside.length > 1)
    throw new Error(
      `${ref.service} is served by ${beside.map((each) => each.manifest.id).join(" and ")}: its ref can't say which`,
    );
  return at(beside[0] ?? quark);
}

/** The run `quark` is in now, which a window bound to it calls; while it
 * isn't running, a run that never was (runs count from 1), which the host
 * refuses as the quark not running before it looks at the run. */
export const runNow = (state: MatterState, quark: string): number => {
  const run = state.quarks.find((each) => each.manifest.id === quark)?.run;
  return typeof run === "number" ? run : 0;
};

export function hostedCalls(matter: {
  /** The host's services, which outlive a restart of its quarks. */
  readonly context: Context.Context<HostServices>;
  readonly installed: readonly InstalledQuark[];
  readonly quark: InstalledQuark;
  readonly client: ReturnType<typeof endpointClient>;
}) {
  const { installed, quark, client } = matter;
  const served = (ref: MemberRef) => servedBy(quark, installed, ref);

  /** Runs `use` hearing `quarkId`'s own log, which it reads as `log`: the
   * lines heard while the call ran, for a call that ended unexpectedly. The
   * quark sends its line for that call before it answers (`Run.logged`), and
   * `log` waits for every line main has asked to write. */
  const hearingLog = <A, E>(
    quarkId: string,
    use: (log: Effect.Effect<string>) => Effect.Effect<A, E, HostServices>,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const logs = yield* QuarkLogs;
        const lines: string[] = [];
        yield* logs.lines((heard) => {
          if (heard.quarkId === quarkId) lines.push(heard.line);
        });
        // Main's `Log` handler, forked as the line arrives, starts before the
        // answer behind it reaches here, so `settled` covers the line; were
        // that ever not so, a failure would come without its own line, never
        // with a wrong one.
        const log = Effect.map(logs.settled, () =>
          lines.length ? `\n${quarkId}'s log while the call ran:\n${lines.join("\n")}` : "",
        );
        return yield* use(log);
      }),
    ).pipe(Effect.provide(matter.context));

  /** Calls a method as the quark's window does. */
  const call = (method: AnyMethodRef, typed: unknown) =>
    Effect.gen(function* () {
      const input = yield* sent(method, typed);
      const at = served(method);
      const value = yield* hearingLog(at.quark, (log) =>
        Effect.flatMap(
          QuarkStates.use((states) => states.raw),
          (state) =>
            Router.use((router) =>
              router.call(
                at.quark,
                {
                  service: at.route,
                  member: method.member,
                  ...(input === undefined ? {} : { input: input as never }),
                },
                runNow(state, at.quark),
              ),
            ),
        ).pipe(
          // A failure the host refused or the quark answered, as the caller reads it.
          Effect.mapError(
            (error) => arrivedFailure(method.errors, failureOf(error)) as MatterFailure,
          ),
          // A bug's says what the quark's log said of it, which the test can't read.
          Effect.catchIf(
            (failure) => failure._tag === "UNEXPECTED",
            (failure) =>
              Effect.flatMap(log, (said) =>
                Effect.fail(
                  Object.defineProperty(failure, "message", {
                    value: `${failure.message}${said}`,
                    configurable: true,
                    writable: true,
                  }),
                ),
              ),
          ),
        ),
      );
      return yield* wireOf(method).output.decode(value).pipe(Effect.orDie);
    });

  /** Follows a state member as a window does, until `done` answers a value. */
  const follow = <A>(state: AnyStateRef, done: (value: A) => boolean) =>
    Effect.gen(function* () {
      const read = frameReader();
      const found = yield* Deferred.make<A>();
      // Its own name for the subscription, as a window gives one: what
      // comes under it before main answers is heard too.
      const watch = randomUUID();
      const at = served(state);
      const router = yield* Router;
      const connection = yield* framesTo((update) => {
        if (update.quarkId !== at.quark || update.watch !== watch) return;
        if ("lost" in update)
          return Deferred.doneUnsafe(found, Effect.die(new Error(update.lost.message)));
        const value = read(update.frame) as A;
        if (done(value)) Deferred.doneUnsafe(found, Effect.succeed(value));
      });
      const reply = yield* router
        .watch(at.quark, at.route, state.member, watch)
        .pipe(Effect.provideService(Connection, connection));
      if (!reply.ok) Deferred.doneUnsafe(found, Effect.die(new Error(reply.error.message)));
      return yield* Deferred.await(found);
    }).pipe(Effect.scoped, Effect.provide(matter.context));

  /** Reads a state with an input as a window does, until the scope ends:
   * one watch, whose latest value each `until` starts from. */
  const followInput = (ref: AnyFollowRef, typed: unknown) =>
    Effect.gen(function* () {
      const router = yield* Router;
      const input = yield* sent(ref, typed);
      const at = served(ref);
      const watch = randomUUID();
      const read = frameReader();
      const values = yield* PubSub.unbounded<unknown>({ replay: 1 });
      const lost = yield* Deferred.make<never, MatterFailure>();
      const fail = (failure: Parameters<typeof arrivedFailure>[1]) =>
        Deferred.doneUnsafe(
          lost,
          Effect.fail(arrivedFailure(ref.errors, failure) as MatterFailure),
        );
      const connection = yield* framesTo((update) => {
        if (update.quarkId !== at.quark || update.watch !== watch) return;
        if ("lost" in update) return fail(update.lost);
        PubSub.publishUnsafe(values, read(update.frame));
      });
      const reply = yield* router
        .watch(at.quark, at.route, ref.member, watch, undefined, input)
        .pipe(Effect.provideService(Connection, connection));
      if (!reply.ok) fail(reply.error);
      return {
        until: (holds: (value: never) => boolean) =>
          Stream.fromPubSub(values).pipe(
            Stream.filter((value) => holds(value as never)),
            Stream.runHead,
            Effect.flatMap((found) =>
              Option.isSome(found) ? Effect.succeed(found.value) : Effect.never,
            ),
            Effect.raceFirst(Deferred.await(lost)),
          ),
      };
    }).pipe(Effect.provide(matter.context));

  /** Calls a method's tool as the agent `by` does, with its `token` when it
   * is one of the quark's own, a call that became a task followed to its
   * end, and answers what the method declares. */
  const agentCall = (method: AnyMethodRef, typed: unknown, by: Caller, token?: string) =>
    Effect.gen(function* () {
      const input = yield* sent(method, typed);
      const at = served(method);
      const operation = installed
        .find((each) => each.manifest.id === at.quark)
        ?.manifest.operations.find(
          (each) => each.service === at.route && each.member === method.member,
        );
      if (!operation)
        return yield* Effect.die(new Error(`${method.service}.${method.member} is no tool`));
      const { result, said } = yield* hearingLog(at.quark, (log) =>
        Effect.gen(function* () {
          const result = yield* client.followed(
            yield* client.call(operation.name, (input ?? {}) as JsonValue, token),
            by,
          );
          return { result, said: result.isError ? yield* log : "" };
        }),
      );
      const text = result.content.find((part) => part.type === "text")?.text ?? "";
      // A coded failure is `{ ok: false, code, message, … }`; an answer is a
      // text as itself or anything else as JSON (`QuarkHost.runTool`).
      const json = yield* parsed(text);
      if (result.isError) return yield* Effect.die(new Error(`${text}${said}`));
      if (typeof json === "object" && json !== null && (json as { ok?: unknown }).ok === false) {
        const { code, message, guidance, agentGuidance, ...detail } = json as Record<
          string,
          string
        >;
        return yield* Effect.fail(
          arrivedFailure(method.errors, {
            ...(code ? { code } : {}),
            message: message ?? "",
            ...(guidance ? { guidance } : {}),
            ...(agentGuidance ? { agentGuidance } : {}),
            detail,
          }) as MatterFailure,
        );
      }
      for (const answer of [text, json, ...(text === "Done." ? [null, undefined] : [])]) {
        const decoded = yield* Effect.option(wireOf(method).output.decode(answer));
        if (decoded._tag === "Some") return decoded.value;
      }
      return yield* Effect.die(
        new Error(`${operation.name} answered what it doesn't declare: ${text}`),
      );
    });

  const describe = (method: AnyMethodRef, typed: unknown, by: Caller) =>
    Effect.gen(function* () {
      const input = yield* sent(method, typed);
      const at = served(method);
      const operation = installed
        .find((each) => each.manifest.id === at.quark)
        ?.manifest.operations.find(
          (each) => each.service === at.route && each.member === method.member,
        );
      if (!operation) return undefined;
      const ask = describeCall(yield* QuarkStates, yield* Router, yield* QuarkLogs);
      const json = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
        input ?? {},
      ).pipe(Effect.orDie);
      return yield* ask(operation.name, json, Effect.succeed(Option.some(by)));
    }).pipe(Effect.provide(matter.context));

  return { call, follow, followInput, agentCall, describe };
}
