import type * as Effect from "effect/Effect";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Stream from "effect/Stream";
import type {
  ConfirmationInput,
  ConfirmationResolution,
  RequestCaller,
  Requester,
} from "../src/sdk/confirmations.ts";
import { ConfirmationAnswers } from "../src/server/confirmation-answers.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import type { Asked } from "./native-handlers.ts";

/** Main's one queue of cards, as the tests that stand it in for the quark
 * host's confirmations drive it: `request` is the native port stood in for by
 * this fixture, and the person answers through `ConfirmationAnswers`. */
export function confirmationQueue() {
  const runtime = ManagedRuntime.make(Confirmations.layer);
  const confirmations = runtime.runSync(Confirmations);
  const answers = runtime.runSync(ConfirmationAnswers);
  return {
    /** The queue as a service, for an owner on Effect. */
    service: confirmations,
    request: unmovedAsk(runtime.runPromise, confirmations),
    snapshot: () => [...runtime.runSync(confirmations.snapshot)],
    resolve: (resolution: ConfirmationResolution) => runtime.runSync(answers.resolve(resolution)),
    cancelInstallation: (installation: string) =>
      runtime.runSync(confirmations.closeInstallation(installation)),
    /** Settles once `count` cards wait. */
    waiting: (count: number) =>
      runtime.runPromise(
        Stream.runDrain(
          Stream.take(
            Stream.filter(confirmations.changes, (cards) => cards.length === count),
            1,
          ),
        ),
      ),
    dispose: () => runtime.dispose(),
  };
}

/**
 * The test host’s native confirmation callback, in the shape it takes
 * (`Asked`): whether the card waits for the person now, and their answer. A
 * fiber runs in the turn it is started until it first waits
 * (`Effect.runForkWith`), so whether the card was put is known when `run`
 * returns. `signal` ending closes the card unanswered, as it always has.
 */
const unmovedAsk =
  (
    run: <A>(effect: Effect.Effect<A>, options: { signal: AbortSignal }) => Promise<A>,
    confirmations: Confirmations["Service"],
  ) =>
  (
    input: ConfirmationInput,
    requester: Requester,
    signal: AbortSignal,
    caller?: RequestCaller,
  ): Asked => {
    if (signal.aborted)
      return { waiting: false, outcome: Promise.resolve({ decision: "timeout" } as const) };
    let waiting = false;
    const outcome = run(
      confirmations.ask(input, requester, caller, () => {
        waiting = true;
      }),
      { signal },
    ).catch((error: unknown) => {
      // Its asker stopped: the card closed unanswered.
      if (signal.aborted) return { decision: "timeout" } as const;
      throw error;
    });
    return { waiting, outcome };
  };
