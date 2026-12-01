// What a consumer quark yields for each contract version its definition
// uses (`yield* Counter.v1`): a client whose calls and follows go through
// main, which checks the version is one the consumer's manifest declares,
// routes it to the provider running now and stamps the consumer as caller.

import { randomUUID } from "node:crypto";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Call } from "../sdk/backend/services.ts";
import { arrivedFailure } from "../sdk/failures.ts";
import {
  type AnyContractVersion,
  type Availability,
  contractOf,
  routeOf,
} from "../sdk/public-interface.ts";
import { type AnyMethodRef, type AnyStateRef, SERVICE, wireOf } from "../sdk/service.ts";
import { frameReader } from "../state/frames.ts";
import { fromMain, isFailure, type Native, type World } from "./quark-natives.ts";

/** One method of a used version, as a call through main. */
const callOf = (native: Native, provider: string, service: string, ref: AnyMethodRef) => {
  const { input: inputs, output } = wireOf(ref);
  return (input?: unknown) =>
    Effect.gen(function* () {
      // Made within one of the consumer's calls, it is made as that call:
      // whoever is behind it is behind this one too.
      const during = yield* Effect.serviceOption(Call);
      const encoded = yield* Effect.orDie(inputs.encode(input));
      const use = `use-${randomUUID()}`;
      const answer = yield* native
        .Use({
          use,
          provider,
          service,
          member: ref.member,
          ...(encoded === undefined ? {} : { input: encoded }),
          ...(during._tag === "Some" ? { during: during.value.id } : {}),
        })
        .pipe(
          Effect.catch((error) =>
            isFailure(error) ? Effect.fail(arrivedFailure(ref.errors, error)) : Effect.die(error),
          ),
          // Stopped here, it is stopped at the provider by name.
          Effect.onInterrupt(() => Effect.ignore(native.CancelUse({ use }, { discard: true }))),
        );
      // An answer that doesn't fit the contract is the provider's bug.
      return yield* Effect.orDie(output.decode(answer.value));
    }).pipe(Effect.withSpan(`${ref.service}.${ref.member}`));
};

/** One state member of a used version, as its values through main. */
const followOf = (
  native: Native,
  world: World,
  provider: string,
  service: string,
  ref: AnyStateRef,
) => {
  const form = wireOf(ref);
  return Stream.callback<unknown, unknown>((queue) =>
    Effect.gen(function* () {
      const follow = `follow-${randomUUID()}`;
      const read = frameReader();
      world.follows.set(follow, (frame) => {
        try {
          Queue.offerUnsafe(queue, read(frame));
        } catch (error) {
          // A frame out of order: what it had is no longer current.
          Queue.failCauseUnsafe(queue, Cause.die(error));
        }
      });
      // Ended here, it is ended at main by name, which answers the follow.
      yield* Effect.addFinalizer(() =>
        Effect.andThen(
          Effect.sync(() => world.follows.delete(follow)),
          Effect.ignore(native.Unfollow({ follow }, { discard: true })),
        ),
      );
      yield* native.Follow({ follow, provider, service, member: ref.member }).pipe(
        // It ends with why: the provider stopped, or it isn't connected.
        Effect.matchCauseEffect({
          onSuccess: () => Queue.end(queue),
          onFailure: (cause) => {
            const failure = Cause.findErrorOption(cause);
            return Option.isSome(failure)
              ? Queue.fail(queue, fromMain(failure.value))
              : Queue.failCause(queue, cause);
          },
        }),
        Effect.forkScoped,
      );
    }),
  ).pipe(Stream.mapEffect((value) => Effect.orDie(form.decode(value))));
};

/** Each used version's client, under the version's own key. */
export const usesOf = (
  native: Native,
  world: World,
  uses: readonly AnyContractVersion[],
): Context.Context<never> =>
  uses.reduce(
    (context, version) => {
      const contract = contractOf(version);
      if (!contract) return context;
      const { provider } = contract;
      const service = routeOf(provider, version);
      const members = Object.keys(version[SERVICE].members).map((member) => {
        const ref = (version as unknown as Record<string, AnyMethodRef | AnyStateRef>)[member];
        return [
          member,
          ref?.kind === "method"
            ? callOf(native, provider, service, ref)
            : followOf(native, world, provider, service, ref as AnyStateRef),
        ] as const;
      });
      const availability = SubscriptionRef.changes(world.providers).pipe(
        Stream.map((providers): Availability => providers[provider]?.connection ?? "unavailable"),
        Stream.changes,
      );
      const client = Object.fromEntries([...members, ["availability", availability]]);
      return Context.add(context, version as never, client as never);
    },
    Context.empty() as Context.Context<never>,
  );
