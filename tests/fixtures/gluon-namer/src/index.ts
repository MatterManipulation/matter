import { defineQuark, Gluons, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { Name } from "./service.js";

export default defineQuark({
  services: [Name],
  start: Effect.succeed([implement(Name, { hold: (item) => Gluons.named(item) })]),
});
