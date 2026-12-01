import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Agents, defineQuark, implement, Quark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { DESK } from "./desk.js";
import { Desk } from "./service.js";

export default defineQuark({
  services: [Desk],
  start: Effect.gen(function* () {
    const quark = yield* Quark;
    const folder = join(quark.dataDir, "desk");
    yield* Effect.promise(() => mkdir(folder, { recursive: true }));
    // Open lazily: Matter's engines need not be ready during startup.
    const open = Agents.open({
      ...DESK,
      folder,
      instructions: "Do the tasks handed to you, then say what you did and where it is.",
    });
    return [
      implement(Desk, {
        open: () => Effect.asVoid(open),
        hand: Effect.fn(function* ({ task }) {
          const desk = yield* open;
          yield* desk.tell(task);
        }),
      }),
    ];
  }),
});
