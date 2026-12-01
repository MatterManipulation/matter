// Stands in for a quark's process where a test needs one to ask main for a
// native capability before the SDK has its service: it starts at once, and
// each `Invoke` of `<capability>` asks main for it with its input as the
// payload, answering what main answered.
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import { type Channel, openChannel, processPort } from "../../src/quark-host/channel.ts";
import { type Failure, isFailure, NativeRpcs, QuarkRpcs } from "../../src/quark-host/rpc.ts";

const program = Effect.gen(function* () {
  const opened = yield* Deferred.make<Channel<RpcGroup.Rpcs<typeof NativeRpcs>>>();
  const ask = (member: string, input: unknown): Effect.Effect<{ value?: unknown }, Failure> =>
    Effect.flatMap(Deferred.await(opened), ({ client }) =>
      member === "secret"
        ? client.Secret({ request: input }).pipe(
            Effect.mapError(
              (failure): Failure => (isFailure(failure) ? failure : { message: "Gone" }),
            ),
            Effect.map(({ value }) => ({ value: value === undefined ? "nothing" : value })),
          )
        : member === "offer"
          ? Effect.as(client.LoopbackOffer(input as never), {}).pipe(Effect.orDie)
          : member === "withdraw"
            ? Effect.as(client.LoopbackWithdraw(input as never), {}).pipe(Effect.orDie)
            : Effect.fail({ message: `No capability ${member}` }),
    );
  const channel = yield* openChannel(processPort(process), {
    served: QuarkRpcs,
    called: NativeRpcs,
    onEvent: () => {},
    handlers: QuarkRpcs.toHandlers({
      AgentsNews: () => Effect.void,
      Start: () => Effect.void,
      Invoke: ({ member, input }) => ask(member, input),
      Describe: () => Effect.succeed({}),
      Cancel: () => Effect.void,
      Watch: () => Effect.never,
      Unwatch: () => Effect.void,
      Grants: () => Effect.void,
      Seen: () => Effect.void,
      WebEvent: () => Effect.void,
      SecretSet: () => Effect.void,
      CallAgentChanged: () => Effect.void,
      ProviderStates: () => Effect.void,
      Stop: () => Effect.succeed({}),
    }),
  });
  yield* Deferred.succeed(opened, channel);
  return yield* Effect.never;
});
void Effect.runPromise(Effect.scoped(program));
