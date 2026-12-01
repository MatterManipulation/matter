import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import type { QuarkIdentity } from "../src/quark-host/identity.ts";
import { LoopbackOffers } from "../src/quark-host/ports.ts";
import { loopbackOffersLayer } from "../src/server/loopback-offers.ts";

const run = (installation: string): QuarkIdentity => ({
  id: "devices",
  installation,
  revision: "1",
});

it.effect(
  "a port is offered for its scope, by its own installation alone, and its end is heard",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const offers = Context.get(yield* Layer.build(loopbackOffersLayer), LoopbackOffers);
        const scope = yield* Scope.make();
        yield* Scope.provide(offers.offer(run("one"), 4100), scope);
        const gone = yield* offers.offered("one", 4100);
        if (!gone) throw new Error("Not offered");
        expect(yield* Deferred.isDone(gone)).toBe(false);
        expect(yield* offers.offered("two", 4100)).toBeUndefined();
        expect(yield* offers.offered("one", 4101)).toBeUndefined();
        yield* Scope.close(scope, Exit.void);
        expect(yield* Deferred.isDone(gone)).toBe(true);
        expect(yield* offers.offered("one", 4100)).toBeUndefined();
      }),
    ),
);
