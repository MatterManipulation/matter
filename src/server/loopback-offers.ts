import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import { LoopbackOffers } from "../quark-host/ports.ts";

/** One port a run offers, and its end. */
interface Offer {
  readonly installation: string;
  readonly port: number;
  readonly gone: Deferred.Deferred<void>;
}

/** The ports running quarks offer now, each for the scope its run offers it in. */
export const loopbackOffersLayer = Layer.effect(
  LoopbackOffers,
  Effect.gen(function* () {
    const offers = yield* Ref.make<readonly Offer[]>([]);
    return LoopbackOffers.of({
      offer: ({ installation }, port) =>
        Effect.acquireRelease(
          Effect.sync((): Offer => ({ installation, port, gone: Deferred.makeUnsafe() })).pipe(
            Effect.tap((offer) => Ref.update(offers, (all) => [...all, offer])),
          ),
          (offer) =>
            Effect.andThen(
              Ref.update(offers, (all) => all.filter((each) => each !== offer)),
              Deferred.succeed(offer.gone, undefined),
            ),
        ).pipe(Effect.asVoid),
      offered: (installation, port) =>
        Effect.map(
          Ref.get(offers),
          (all) =>
            all.find((each) => each.installation === installation && each.port === port)?.gone,
        ),
    });
  }),
);
