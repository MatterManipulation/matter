// What the asks agents make of main (installs, removals, secrets, schedules,
// marketplaces) share: the call they come in, and the person's card.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { PersonTurns } from "../quark-host/person-turns.ts";
import type { AskContext } from "../quark-host/ports.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { type ConfirmationInput, type Requester, refusalFor } from "../sdk/confirmations.ts";
import { Confirmations } from "./confirmations.ts";

export type { AskContext } from "../quark-host/ports.ts";

/** Puts `card` to the person for `requester`, and answers their refusal of
 * `what`, if they refused: none when they confirmed. The caller's turn hears
 * that the person is asked, and what they decided, when the card waited. */
export const personDecides = Effect.fn("AgentAsks.personDecides")(function* (
  card: ConfirmationInput,
  what: string,
  requester: Requester,
  context: AskContext,
  /** What the agent may read while the person decides on its call. */
  toRead?: Parameters<PersonTurns>[1],
) {
  const confirmations = yield* Confirmations;
  const caller = context.asker ? yield* context.asker : undefined;
  let waited = false;
  const outcome = yield* confirmations.ask(card, requester, caller, () => {
    waited = true;
    context.turns?.("asking", toRead);
  });
  if (waited) context.turns?.(outcome.decision);
  return refusalFor(outcome, what);
});

/** No Matter window on the computer for an ask the person answers there (a
 * start from a terminal, or the window closed): there is nowhere to do
 * `nowhere`, and the person does it `instead`. */
export class NoMatterWindow extends matterFailure<NoMatterWindow>()("MATTER_WINDOW_CLOSED", {
  fields: { nowhere: Schema.String, instead: Schema.String },
  unsent: ["nowhere", "instead"],
  message: ({ nowhere }) =>
    `Matter's window isn't open on the computer, so there is nowhere to ${nowhere}.`,
  agentGuidance: ({ instead }) => `${instead}, or opens Matter's window and you ask again.`,
}) {}
