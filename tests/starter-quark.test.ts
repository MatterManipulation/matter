import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { runQuark } from "../src/testing/index.ts";
import { List } from "../templates/quark/src/service.ts";

it.live(
  "saved data the Starter can't read stops its start, and the quark's log says which file and why",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({
        folder: "templates/quark",
        data: { "list.json": "{ not json" },
      });
      expect(yield* Effect.flip(quark.call(List.items))).toMatchObject({
        code: "QUARK_NOT_RUNNING",
      });
      const log = join(dirname(dirname(quark.dataDir)), "logs", "starter.quark.log");
      yield* untilWritten(log, "list.json can't be read as the quark's state").pipe(
        Effect.timeout("10 seconds"),
      );
    }),
);

/** The file once it holds `words`: read again at each change of its folder. */
const untilWritten = (file: string, words: string) =>
  Effect.callback<string>((resume) => {
    const check = () =>
      void readFile(file, "utf8").then(
        (text) => text.includes(words) && resume(Effect.succeed(text)),
        () => {},
      );
    const watcher = watch(dirname(file), check);
    check();
    return Effect.sync(() => watcher.close());
  });
