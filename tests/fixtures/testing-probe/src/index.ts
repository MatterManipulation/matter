import { defineQuark, Generate, implement, Person } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Probe } from "./service.js";

export default defineQuark({
  services: [Probe],
  start: Effect.succeed([
    implement(Probe, {
      title: () =>
        Generate.run({ prompt: "Name this note", output: Schema.String, purpose: "Title" }),
      variable: ({ name }) => Effect.sync(() => process.env[name] ?? null),
      brokenWith: ({ cause }) => Effect.die(new Error(cause)),
      breakAway: () =>
        Effect.forkDetach(Effect.die(new Error("The detached work broke.")), {
          startImmediately: true,
        }).pipe(Effect.asVoid),
      ask: Effect.fn(function* ({ title }) {
        yield* Person.confirm({ title, confirmLabel: "Go" });
        return "done";
      }),
    }),
  ]),
});
