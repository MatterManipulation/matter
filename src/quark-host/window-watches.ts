import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Schema from "effect/Schema";
import { Connection, perConnection } from "../door/connection.ts";
import { declaredFollow } from "../sdk/build/manifest.ts";
import { type CodedFailure, matterFailure } from "../sdk/coded-error.ts";
import type { QuarkManifest } from "../sdk/contracts.ts";
import type { WatchReply } from "../sdk/desktop.ts";
import { failureOf, problemText } from "../sdk/errors.ts";
import { startedAgainSince } from "./failures.ts";
import { StateInputInvalid, WatchNameTaken } from "./input-failures.ts";
import { JsonCheck } from "./json-check.ts";
import { QuarkSlots } from "./quark-slot.ts";
import { QuarkStates } from "./quark-states.ts";
import type { Router } from "./router.ts";

class TakesNoInput extends matterFailure<TakesNoInput>()("INVALID_INPUT", {
  fields: { member: Schema.String },
  unsent: ["member"],
  message: "This data is read without extra details.",
  agentGuidance: ({ member }) => `${member} takes no input`,
}) {}
class StateSchemaInvalid extends matterFailure<StateSchemaInvalid>()("SERVICE_SCHEMA_INVALID", {
  fields: { member: Schema.String, reason: Schema.String, title: Schema.String },
  unsent: ["member", "reason", "title"],
  message: "The quark couldn't check those details.",
  guidance: "Ask your agent to check the request.",
  agentGuidance: ({ member, reason, title }) =>
    `Fix it in ${title} and install it again.\n${member}'s input schema doesn't compile: ${reason}`,
}) {}
class UnknownService extends matterFailure<UnknownService>()("UNKNOWN_STATE", {
  fields: { title: Schema.String, service: Schema.String },
  unsent: ["title", "service"],
  message: ({ title }) => `${title} doesn't offer that connection.`,
  agentGuidance: ({ title, service }) => `${title} has no service ${service}`,
}) {}

/** One of a connection's subscriptions as its provider's process knows it,
 * where a consumer's follow (`follow-<uuid>`) is named in the same map: no
 * name a connection gives meets one, nor another connection's. */
const windowWatch = (connection: string, watch: string) => `window-${connection}-${watch}`;

/** One of a connection's subscriptions while it is open: `token` tells it
 * from a later one under the same name. */
interface WindowWatch {
  readonly provider: string;
  readonly token: object;
  readonly fiber?: Fiber.Fiber<void>;
}
/** A connection's subscriptions, by `<quark>/<its name>`. */
type Watches = ReadonlyMap<string, WindowWatch>;

const without = (all: Watches, key: string): Watches => {
  const next = new Map(all);
  next.delete(key);
  return next;
};

/**
 * Each connection's subscriptions to quarks' states, by its own names for
 * them (`Router.watch`): each frame, then once that it is lost, if it is,
 * reaches that connection alone. Its end ends them; a provider that stops
 * lets go of them unsaid.
 */
/** Checks a state's input against what it declares, as a call's is. */
const inputs = new JsonCheck();

/** Why a watch's `input` can't open: a state with an input takes one that
 * fits what it declares, as a call's is checked; any other state takes none.
 * How many a run holds is its process's to count (`runFollows`), which owns
 * each until its release has ended. */
function followProblem(
  manifest: QuarkManifest,
  service: string,
  member: string,
  input: unknown,
): CodedFailure | undefined {
  const follow = declaredFollow(manifest, service, member);
  if (!follow) return input === undefined ? undefined : new TakesNoInput({ member });
  let problem: string | undefined;
  try {
    problem = inputs.problem(follow.input, input ?? {}, "input");
  } catch (error) {
    return new StateSchemaInvalid({
      member,
      reason: problemText(error),
      title: manifest.title,
    });
  }
  return problem ? new StateInputInvalid({ member, problem }) : undefined;
}

export const makeWindowWatches = (unavailable: (quarkId: string) => Effect.Effect<never, Error>) =>
  Effect.gen(function* () {
    const states = yield* QuarkStates;
    const slots = yield* QuarkSlots;
    const watching = yield* FiberSet.make<void>();
    const end = (entry: WindowWatch) =>
      entry.fiber ? FiberSet.run(watching, Fiber.interrupt(entry.fiber)) : Effect.void;
    const watches = yield* perConnection<Watches>(
      () => new Map(),
      (left) => Effect.forEach(left.values(), end, { discard: true }),
    );
    const unwatch = (quarkId: string, watch: string) =>
      Effect.gen(function* () {
        const key = `${quarkId}/${watch}`;
        const entry = yield* watches.modify((all) => [all.get(key), without(all, key)] as const);
        if (entry) yield* end(entry);
      });

    return {
      watch: (quarkId, service, member, watch, run, input) =>
        Effect.gen(function* () {
          const connection = yield* Connection;
          const refused = (error: Error): WatchReply => ({ ok: false, error: failureOf(error) });
          const child = yield* slots.callable(quarkId, false);
          if (!child) return refused(yield* Effect.flip(unavailable(quarkId)));
          const { manifest } = child.quark;
          if (
            run !== undefined &&
            (yield* states.raw).quarks.find((quark) => quark.manifest.id === quarkId)?.run !== run
          )
            return refused(startedAgainSince(quarkId, manifest.title));
          if (!manifest.services?.[service])
            return refused(new UnknownService({ title: manifest.title, service }));
          const key = `${quarkId}/${watch}`;
          if ((yield* watches.own).has(key)) return refused(new WatchNameTaken());
          const problem = followProblem(manifest, service, member, input);
          if (problem) return refused(problem);
          const token = {};
          const current = () => watches.peek(connection)?.get(key)?.token === token;
          yield* watches.modify(
            (all) => [undefined, new Map(all).set(key, { provider: quarkId, token })] as const,
          );
          const lost = (error: unknown) =>
            Effect.gen(function* () {
              if (!current()) return;
              yield* watches.modify((all) => [undefined, without(all, key)] as const);
              connection.push("matter.subscribeServices", {
                quarkId,
                watch,
                lost: failureOf(error),
              });
            });
          const fiber = yield* FiberSet.run(
            watching,
            child
              .watch(
                windowWatch(connection.id, watch),
                service,
                member,
                (frame) => {
                  if (current())
                    connection.push("matter.subscribeServices", { quarkId, watch, frame });
                },
                input,
              )
              .pipe(
                Effect.scoped,
                Effect.catch(lost),
                Effect.provideService(Connection, connection),
              ),
          );
          yield* watches.modify((all) => {
            const entry = all.get(key);
            return [
              undefined,
              entry?.token === token ? new Map(all).set(key, { ...entry, fiber }) : all,
            ] as const;
          });
          return { ok: true } as const;
        }),
      unwatch,
      unwatchAll: Effect.gen(function* () {
        const all = yield* watches.all;
        yield* watches.updateAll(() => new Map());
        for (const [, own] of all) yield* Effect.forEach(own.values(), end, { discard: true });
      }),
      providerGone: (provider) =>
        watches.updateAll(
          (all) => new Map([...all].filter(([, entry]) => entry.provider !== provider)),
        ),
    } satisfies Pick<Router["Service"], "watch" | "unwatch" | "unwatchAll" | "providerGone">;
  });
