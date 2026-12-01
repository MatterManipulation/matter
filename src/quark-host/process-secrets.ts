import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import type { InstalledQuark } from "../home/registry.ts";
import { declaredSecret } from "../sdk/build/manifest.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { failureOf } from "../sdk/errors.ts";
import { HOST_LIMITS } from "../sdk/limits.ts";
import type { QuarkIdentity } from "./identity.ts";
import { type PortFailure, SecretRequests, unthrown } from "./ports.ts";
import type { Failure } from "./rpc.ts";
import { type NativeSecretRequest, secretFailure, secretFailureCode } from "./secret-broker.ts";

class NativeRequestsNotEnded extends matterFailure<NativeRequestsNotEnded>()(
  "PROCESS_STOP_FAILED",
  {
    message: "Matter couldn't confirm that the quark's work stopped.",
    guidance: "Restart Matter before starting this quark again.",
    agentGuidance: `Restart Matter before starting this quark again.\nCouldn't verify native requests of this installation ended.`,
  },
) {}

/** The run's native writers, for the scope they are made in: interrupting a
 * request's RPC tells its writer to stop, but only the writer's own end gives
 * its place back and lets removal drain. */
export const processSecrets = Effect.fnUntraced(function* (
  quark: InstalledQuark,
  identity: QuarkIdentity,
  stopping: () => boolean,
) {
  const store = yield* SecretRequests;
  /** Each writer main's store runs for the quark, until it has ended. */
  const writers = yield* FiberSet.make<string | null | undefined, PortFailure>();
  /** Only a declared secret, under this channel's identity, within its
   * deadline and ended with the process; never an identity the quark gives. */
  const receive = (request: NativeSecretRequest) =>
    Effect.gen(function* () {
      if (stopping() || (yield* FiberSet.size(writers)) >= HOST_LIMITS.pendingSecretRequests)
        return yield* Effect.fail(secretFailure("SECRET_STORE_UNAVAILABLE"));
      // Only a key its quark.json declares, named as the person sees it.
      if (!declaredSecret(quark.manifest.secrets, request.key))
        return yield* Effect.fail(secretFailure("SECRET_UNDECLARED"));
      // Removal waits for the writer itself, however its RPC ended: the RPC
      // stopping tells the writer to stop, and the writer's own end frees its place.
      const writer = yield* FiberSet.run(writers, store.request(identity, request));
      const result = yield* Fiber.join(writer).pipe(
        Effect.onInterrupt(() => Effect.sync(() => writer.interruptUnsafe())),
        Effect.timeoutOrElse({
          duration: HOST_LIMITS.secretRequestMs,
          orElse: () => Effect.fail(secretFailure("SECRET_REQUEST_TIMEOUT")),
        }),
      );
      if (
        (request.action === "get" && result !== null && typeof result !== "string") ||
        (request.action !== "get" && result !== undefined)
      )
        return yield* Effect.fail(secretFailure("SECRET_STORE_FAILED"));
      return result === undefined ? {} : { value: result };
    }).pipe(
      Effect.mapError(
        (error) => failureOf(secretFailure(secretFailureCode(unthrown(error)))) as Failure,
      ),
    );

  /** Settles once every writer has, within the shutdown grace; one still
   * running after it is an end Matter can't verify. */
  const drain = FiberSet.awaitEmpty(writers).pipe(
    Effect.timeoutOrElse({
      duration: HOST_LIMITS.shutdownMs,
      orElse: () => Effect.die(new NativeRequestsNotEnded()),
    }),
  );
  return { receive, drain };
});
