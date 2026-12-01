// A test's own answers to the person's cards, as main's `Confirmations` service.
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { PersonTurns } from "../src/quark-host/person-turns.ts";
import type { ConfirmationInput, RequestCaller } from "../src/sdk/confirmations.ts";
import type { AskContext } from "../src/server/agent-asks.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import type { Asked } from "./native-handlers.ts";

/** `Confirmations` answering each card as `confirm` does: whether it waited
 * for the person, then their answer. */
export const confirmationsOf = (
  confirm: (input: ConfirmationInput, signal: AbortSignal, caller?: RequestCaller) => Asked,
) =>
  Confirmations.of({
    ask: (input, _requester, caller, waiting) =>
      Effect.promise(async () => {
        const asked = confirm(input, new AbortController().signal, caller);
        if (asked.waiting) waiting?.();
        return asked.outcome;
      }),
    snapshot: Effect.succeed([]),
    changes: Stream.empty,
    closeInstallation: () => Effect.void,
    closeComputer: () => Effect.void,
  });

/** An agent's ask of main as the host calls it, `(request, signal, turns,
 * asker)`, with the person's cards answered by `confirm`. */
export const askOf =
  <Q, A, E>(
    ask: (request: Q, context: AskContext) => Effect.Effect<A, E, Confirmations>,
    confirm: Parameters<typeof confirmationsOf>[0],
  ) =>
  (
    request: Q,
    signal?: AbortSignal,
    turns?: PersonTurns,
    asker?: AskContext["asker"],
  ): Promise<A> =>
    Effect.runPromise(
      ask(request, { ...(turns ? { turns } : {}), ...(asker ? { asker } : {}) }).pipe(
        Effect.provideService(Confirmations, confirmationsOf(confirm)),
      ),
      signal ? { signal } : undefined,
    );
