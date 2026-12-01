import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { defineQuark, implement, Quark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { count } from "../public/count.js";
import { Grants } from "./service.js";

export default defineQuark({
  services: [count.v1, Grants],
  start: Effect.gen(function* () {
    // It counts on from a start.txt in its data folder, when one is there.
    const { dataDir } = yield* Quark;
    const start = yield* Effect.promise(() =>
      readFile(join(dataDir, "start.txt"), "utf8").then(Number, () => 0),
    );
    const value = yield* Ref.make(start);
    return [
      implement(Grants, { counting: () => Quark.allowed("count") }),
      implement(count.v1, {
        read: () => Ref.get(value),
        add: ({ by }) => Ref.updateAndGet(value, (n) => n + by),
      }),
    ];
  }),
});
