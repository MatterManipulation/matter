import { defineQuark, implement, Shell, ShellRefused, Windows } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { views } from "../ui/views.js";

/** The code this probe refuses, in words of its own. */
const REFUSED = "refuse";

export default defineQuark({
  services: [Shell],
  start: Effect.succeed([
    implement(Shell, {
      // Its window opens on exactly what it was given, for a test to read.
      run: Effect.fn(function* ({ code, folder }) {
        if (code === REFUSED)
          return yield* new ShellRefused({ description: "The probe won't run that." });
        yield* Windows.open(views.ran, { code, folder });
      }),
    }),
  ]),
});
