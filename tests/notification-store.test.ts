import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { NotificationAnswers } from "../src/home/notifications.ts";
import { onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const reopened = (home: string) =>
  NotificationAnswers.use((answers) => answers.current).pipe(
    Effect.provide(onHome(home, NotificationAnswers.layer)),
  );
it.effect("answers either way are kept as the last change left them; a removed quark's go", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("notifications"));
    const onDisk = Effect.promise(async () =>
      JSON.parse(await readFile(join(home, "notifications.json"), "utf8")),
    );
    yield* Effect.gen(function* () {
      const store = yield* NotificationAnswers;
      expect(yield* store.current).toEqual({});
      yield* Effect.all(
        [store.set("deadlines", true), store.set("pages", true), store.set("pages", false)],
        { concurrency: "unbounded" },
      );
      expect(yield* onDisk).toEqual({ deadlines: true, pages: false });
      expect(yield* reopened(home)).toEqual({ deadlines: true, pages: false });
      yield* store.collect((id) => id === "pages");
      expect(yield* onDisk).toEqual({ pages: false });
    }).pipe(Effect.provide(onHome(home, NotificationAnswers.layer)));
    // An unreadable answer never becomes permission to overwrite the file:
    // no quark has an answer, and Matter refuses to save one over it.
    yield* Effect.promise(() => writeFile(join(home, "notifications.json"), "{ pages: no"));
    yield* Effect.gen(function* () {
      const store = yield* NotificationAnswers;
      expect(yield* store.current).toEqual({});
      expect(yield* Effect.flip(store.set("pages", true))).toMatchObject({
        code: "NOTIFICATION_ANSWERS_UNREADABLE",
      });
      yield* store.collect(() => false);
    }).pipe(Effect.provide(onHome(home, NotificationAnswers.layer)));
    expect(yield* Effect.promise(() => readFile(join(home, "notifications.json"), "utf8"))).toBe(
      "{ pages: no",
    );
  }),
);
