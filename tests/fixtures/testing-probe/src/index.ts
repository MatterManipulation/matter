import { defineQuark, Generate, implement, Person } from "@matter/sdk/backend";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { Probe } from "./service.js";

export default defineQuark({
  services: [Probe],
  start: Effect.succeed([
    implement(Probe, {
      title: () =>
        Generate.run({ prompt: "Name this note", output: Schema.String, purpose: "Title" }),
      variable: ({ name }) => Effect.sync(() => process.env[name] ?? null),
      broken: () => Effect.die(new Error("The probe broke here.")),
      brokenWith: ({ cause }) => Effect.die(new Error(cause)),
      breakAway: () =>
        Effect.forkDetach(Effect.die(new Error("The detached work broke.")), {
          startImmediately: true,
        }).pipe(Effect.asVoid),
      breakJoined: () =>
        Effect.forkChild(Effect.die(new Error("The joined work broke."))).pipe(
          Effect.flatMap(Fiber.join),
        ),
      askOnCancel: Effect.fn(function* () {
        const released = yield* Deferred.make<void>();
        yield* Effect.forkDetach(
          Effect.andThen(
            Deferred.await(released),
            Person.confirm({ title: "Too late?", confirmLabel: "Go" }),
          ),
          { startImmediately: true },
        );
        yield* Effect.log("askOnCancel waits");
        return yield* Effect.never.pipe(Effect.ensuring(Deferred.succeed(released, undefined)));
      }),
      ask: Effect.fn(function* ({ title }) {
        yield* Person.confirm({ title, confirmLabel: "Go" });
        return "done";
      }),
    }),
  ]),
});
