import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defineService } from "@matter/sdk";
import { defineQuark, implement, Quark, Windows } from "@matter/sdk/backend";
import { defineViews } from "@matter/sdk/window";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

const views = defineViews({ main: { title: "Main", params: Schema.Struct({}) } });
const Open = defineService("open", { show: {} });
export default defineQuark({
  services: [Open],
  start: Effect.gen(function* () {
    const { dataDir } = yield* Quark;
    return [
      implement(Open, {
        show: () =>
          Effect.gen(function* () {
            const result = yield* Effect.exit(Windows.open(views.main, {}));
            // Whole once it has a name, which the test waits for.
            yield* Effect.promise(async () => {
              await writeFile(
                join(dataDir, "finishing"),
                Exit.isFailure(result) ? "failed" : "opened",
              );
              await rename(join(dataDir, "finishing"), join(dataDir, "finished"));
            });
          }).pipe(Effect.uninterruptible),
      }),
    ];
  }),
});
