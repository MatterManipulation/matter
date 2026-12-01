import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { Confirmation, Quark } from "../sdk/backend/services.ts";
import type { ConfirmationOutcome } from "../sdk/confirmations.ts";
import {
  ActionUnconfirmed,
  ConfirmationBusy,
  Declined,
  InvalidInput,
  PermissionOff,
} from "../sdk/failures.ts";
import type { Native } from "./quark-natives.ts";
import { isFailure } from "./rpc.ts";

/** The person's answer as the quark's code reads it: their yes, or why
 * there was none. */
const yes = <E, R>(decision: Effect.Effect<ConfirmationOutcome, E, R>) =>
  Effect.gen(function* () {
    const outcome = yield* decision;
    if (outcome.decision === "confirmed") return outcome;
    if (outcome.decision === "cancelled")
      return yield* new Declined(outcome.note === undefined ? {} : { note: outcome.note });
    if (outcome.decision === "busy") return yield* new ConfirmationBusy();
    return yield* new ActionUnconfirmed();
  });

/** `confirm`, `ask` and `pick` over one way of putting a card to the person,
 * for `Person` (in a call) and `Quark` (the quark's own) alike. */
export const asks = <A extends Confirmation, E, R>(
  service: "Person" | "Quark",
  /** Asks, as `what` (`Person.confirm`), which names it in a failure. */
  decide: (ask: A, what: string) => Effect.Effect<ConfirmationOutcome, E, R>,
) => ({
  confirm: (ask: A) =>
    yes(decide(ask, `${service}.confirm`)).pipe(
      Effect.asVoid,
      Effect.withSpan(`${service}.confirm`),
    ),
  ask: (ask: A) =>
    yes(decide(ask, `${service}.ask`)).pipe(
      Effect.map(({ inputValue }) => Redacted.make(inputValue ?? "")),
      Effect.withSpan(`${service}.ask`),
    ),
  pick: (ask: A) =>
    yes(decide(ask, `${service}.pick`)).pipe(
      Effect.map(({ alternative }) =>
        alternative ? ("alternative" as const) : ("confirm" as const),
      ),
      Effect.withSpan(`${service}.pick`),
    ),
});

/** This request owns its card. Ending the scope explicitly closes it in
 * main; RPC interruption alone never cancels work at the other end. */
export const quarkConfirm = (
  native: Native,
): Pick<typeof Quark.Service, "confirm" | "ask" | "pick"> =>
  asks(
    "Quark",
    Effect.fnUntraced(function* ({
      permission,
      ...ask
    }: Parameters<(typeof Quark.Service)["confirm"]>[0]) {
      const id = randomUUID();
      yield* Effect.acquireRelease(Effect.succeed(id), (id) =>
        native.QuarkConfirmCancel({ id }).pipe(Effect.catch(Effect.die)),
      );
      return yield* native
        .QuarkConfirm({
          id,
          input: { ...ask, rows: ask.rows ?? [] },
          ...(permission === undefined ? {} : { permission }),
        })
        .pipe(
          Effect.catch((error): Effect.Effect<never, PermissionOff | InvalidInput> => {
            if (!isFailure(error)) return Effect.die(error);
            if (error.code === "PERMISSION_OFF")
              return Effect.fail(new PermissionOff({ permission: permission ?? "" }));
            if (error.code === "INVALID_INPUT")
              return Effect.fail(new InvalidInput({ description: error.message }));
            return Effect.die(error);
          }),
        );
    }, Effect.scoped),
  );
