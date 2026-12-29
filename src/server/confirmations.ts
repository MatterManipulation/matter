import { randomUUID } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { QuarkIdentity } from "../contract/quark-identity.ts";
import type { ActionOffer } from "../quark-host/ports.ts";
import {
  type ConfirmationInput,
  type ConfirmationOutcome,
  type ConfirmationRequest,
  outcomeOfAnswer,
  type RequestCaller,
  type Requester,
  WAITING_AT_MOST,
  WAITING_PER_REQUESTER,
} from "../sdk/confirmations.js";
import type { QuarkNotification } from "../sdk/notifications.ts";
import { ConfirmationAnswers } from "./confirmation-answers.ts";

/** A card waiting for the person, and the answer its asker waits on. */
interface Card {
  readonly request: ConfirmationRequest;
  readonly answered: Deferred.Deferred<ConfirmationOutcome>;
  readonly offer?: ActionOffer & { readonly identity: QuarkIdentity };
  answering: boolean;
}

/** A card that closed unanswered. */
const TIMEOUT: ConfirmationOutcome = { decision: "timeout" };
const BUSY: ConfirmationOutcome = { decision: "busy" };

/**
 * The human decisions: every card waiting for the person, in the order
 * asked, for as long as they take. A card is the server's: it waits while no
 * connection is there to show it, shows in every one, and the first answer
 * wins. It lives while its asker waits: the asker's interruption or its
 * installation going closes it unanswered, and no connection's end does.
 * This asks; answering is `ConfirmationAnswers`', a separate service over the
 * same cards that only the door's handlers require.
 */
export class Confirmations extends Context.Service<
  Confirmations,
  {
    /** Puts a card to the person and waits for their answer. Refused at once
     * past the limits (`busy`); `waiting` is told once the card waits for them. */
    readonly ask: (
      input: ConfirmationInput,
      requester: Requester,
      caller?: RequestCaller,
      waiting?: () => void,
      notification?: QuarkNotification,
      offer?: ActionOffer & { readonly identity: QuarkIdentity },
    ) => Effect.Effect<ConfirmationOutcome>;
    /** The cards waiting now, oldest first. */
    readonly snapshot: Effect.Effect<readonly ConfirmationRequest[]>;
    /** The cards waiting now, then after each change. */
    readonly changes: Stream.Stream<readonly ConfirmationRequest[]>;
    /** Closes, unanswered, every card of an installation that went. */
    readonly closeInstallation: (installation: string) => Effect.Effect<void>;
    /** Closes, unanswered, every card an agent of another computer asked:
     * that computer's device was unpaired here. */
    readonly closeComputer: (device: string) => Effect.Effect<void>;
  }
>()("@matter/Confirmations") {
  static readonly layer: Layer.Layer<Confirmations | ConfirmationAnswers> = Layer.effectContext(
    Effect.gen(function* () {
      const cards = yield* SubscriptionRef.make<readonly Card[]>([]);
      return Context.make(
        Confirmations,
        Confirmations.of({
          ask: asking(cards),
          snapshot: Effect.map(SubscriptionRef.get(cards), requests),
          changes: Stream.map(SubscriptionRef.changes(cards), requests),
          closeInstallation: Effect.fn("Confirmations.closeInstallation")(function* (
            installation: string,
          ) {
            for (const { request, answered } of yield* SubscriptionRef.get(cards))
              if (request.requester.installation === installation)
                yield* Deferred.succeed(answered, TIMEOUT);
          }),
          closeComputer: Effect.fn("Confirmations.closeComputer")(function* (device: string) {
            for (const { request, answered } of yield* SubscriptionRef.get(cards))
              if (request.caller?.kind === "computer" && request.caller.device === device)
                yield* Deferred.succeed(answered, TIMEOUT);
          }),
        }),
      ).pipe(
        Context.add(ConfirmationAnswers, ConfirmationAnswers.of({ resolve: resolving(cards) })),
      );
    }),
  );
}

type Cards = SubscriptionRef.SubscriptionRef<readonly Card[]>;

/** Copies: whoever reads the cards changes neither them nor what answers them. */
const requests = (all: readonly Card[]) => all.map(({ request }) => structuredClone(request));

/** The card while its asker waits on it. */
const put = (cards: Cards, card: Card) =>
  Effect.acquireRelease(
    SubscriptionRef.update(cards, (all) => [...all, card]),
    () => SubscriptionRef.update(cards, (all) => all.filter((each) => each !== card)),
  );

const asking = (cards: Cards) =>
  Effect.fn("Confirmations.ask")(function* (
    input: ConfirmationInput,
    requester: Requester,
    caller?: RequestCaller,
    waiting?: () => void,
    notification?: QuarkNotification,
    offer?: ActionOffer & { readonly identity: QuarkIdentity },
  ) {
    const all = yield* SubscriptionRef.get(cards);
    const theirs = all.filter(({ request }) => request.requester.id === requester.id);
    if (theirs.length >= WAITING_PER_REQUESTER || all.length >= WAITING_AT_MOST) return BUSY;
    // What was asked, as asked: changing what was passed in changes neither
    // the card nor what answers it.
    const request: ConfirmationRequest = {
      ...structuredClone(input),
      id: randomUUID(),
      requester: { ...requester },
      ...(caller ? { caller: structuredClone(caller) } : {}),
      askedAt: yield* Clock.currentTimeMillis,
      ...(notification ? { notification: structuredClone(notification) } : {}),
      // What the switch covers is the host's, from the installed manifest.
      ...(offer ? { permission: structuredClone(offer.card) } : {}),
    };
    const card: Card = {
      request,
      answered: yield* Deferred.make<ConfirmationOutcome>(),
      answering: false,
      ...(offer ? { offer } : {}),
    };
    return yield* Effect.scoped(
      put(cards, card).pipe(
        Effect.andThen(Effect.sync(() => waiting?.())),
        Effect.andThen(Deferred.await(card.answered)),
      ),
    );
  });

const resolving = (cards: Cards) =>
  Effect.fn("ConfirmationAnswers.resolve")(function* (
    { id, ...answer }: Parameters<ConfirmationAnswers["Service"]["resolve"]>[0],
    allow?: Parameters<ConfirmationAnswers["Service"]["resolve"]>[1],
  ) {
    const card = (yield* SubscriptionRef.get(cards)).find(({ request }) => request.id === id);
    const outcome = card && outcomeOfAnswer(card.request, answer);
    if (!card || !outcome || card.answering || Deferred.isDoneUnsafe(card.answered)) return false;
    card.answering = true;
    return yield* Effect.gen(function* () {
      // Matter's card turning an allowed action on: the person's yes writes
      // it on and Keep off writes it off, each only while the card still
      // stands and the switch is still undecided as it is written; one that
      // no longer stands closes unanswered, writing nothing.
      const { offer } = card;
      if (offer) {
        if (!allow) return false;
        const begun = yield* offer
          .begin(answer.decision)
          .pipe(Effect.tapError(() => Deferred.succeed(card.answered, TIMEOUT)));
        if (begun === "ended") {
          yield* Deferred.succeed(card.answered, TIMEOUT);
          return false;
        }
        const written = yield* allow(
          offer.identity,
          offer.permission,
          answer.decision === "confirmed",
        ).pipe(Effect.onExit((exit) => offer.answered(Exit.isSuccess(exit) && exit.value)));
        if (!written) {
          yield* Deferred.succeed(card.answered, TIMEOUT);
          return false;
        }
      }
      return yield* Deferred.succeed(card.answered, outcome);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          card.answering = false;
        }),
      ),
    );
  });
