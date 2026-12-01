import { defineQuark, implement, Settings } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { commands, Probe, settings, unlisted } from "./service.ts";
export default defineQuark({
  services: [Probe],
  settings,
  commands,
  start: Effect.succeed([
    implement(Probe, {
      get: () => Settings.get(settings.compact),
      missing: () => Settings.get(unlisted().absent).pipe(Effect.asVoid),
    }),
  ]),
});
