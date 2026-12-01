import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { runQuark } from "../src/testing/index.ts";
import { List } from "../templates/quark/src/service.ts";

it.effect("the Starter's window and agents change one list, kept from before", () =>
  Effect.gen(function* () {
    const kept = { id: "kept", title: "Kept", done: false, at: "2026-01-01T00:00:00.000Z" };
    const quark = yield* runQuark({
      folder: "templates/quark",
      data: { "list.json": JSON.stringify({ version: 1, data: { items: [kept] } }) },
    });
    const added = yield* quark.call(List.add, { title: " From the window " });
    yield* quark.call(List.toggle, { id: added.id });
    yield* quark.agent.call(List.add, { title: "From an agent" });
    expect(yield* quark.agent.call(List.items)).toMatchObject([
      { title: "From an agent", done: false },
      { title: "From the window", done: true },
      { title: "Kept" },
    ]);
  }),
);

it.effect(
  "the Starter refuses an agent's blank title as input, and counts a title's characters",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({ folder: "templates/quark" });
      expect(yield* Effect.flip(quark.agent.call(List.add, { title: "   " }))).toMatchObject({
        code: "INVALID_INPUT",
      });
      const emoji = "😀".repeat(200);
      expect(yield* quark.agent.call(List.add, { title: emoji })).toMatchObject({ title: emoji });
    }),
);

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
