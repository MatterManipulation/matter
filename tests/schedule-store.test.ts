import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { type Schedule, Schedules } from "../src/home/schedules.ts";
import { onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const opened = (home: string) =>
  Layer.build(onHome(home, Schedules.layer)).pipe(
    Effect.flatMap((context) => Effect.provide(Schedules, context)),
  );
const reopened = (home: string) =>
  Schedules.use((s) => s.current).pipe(Effect.provide(onHome(home, Schedules.layer)));
const daily: Schedule = {
  id: "0b6f2a4e-8f7b-4c1e-9d2a-3e5f6a7b8c9d",
  conversation: { kind: "matter" },
  text: "What's on today?",
  repeat: { kind: "days", days: ["mon", "tue", "wed", "thu", "fri"], hour: 9, minute: 0 },
  on: true,
  after: Date.UTC(2026, 9, 26, 11, 0),
};
const hourly: Schedule = {
  id: "6c1d9e2f-3a4b-4c5d-8e6f-7a8b9c0d1e2f",
  conversation: {
    kind: "quark",
    installation: "code-1",
    key: "builder",
    record: "a".repeat(32),
  },
  text: "Check the build",
  repeat: { kind: "hours", every: 3 },
  on: false,
  after: Date.parse("2026-10-26T09:00:00Z"),
  last: { outcome: "skipped", at: Date.parse("2026-10-26T12:00:00Z"), reason: "Code is off." },
};

it.effect("a first use starts empty; changes are written in order and read back", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("schedules"));
    const store = yield* opened(home);
    expect(yield* store.current).toEqual([]);
    yield* Effect.all(
      [
        store.change((now) => Effect.succeed([...now, daily])),
        store.change((now) => Effect.succeed([...now, hourly])),
      ],
      { concurrency: "unbounded" },
    );
    expect(yield* store.current).toEqual([daily, hourly]);
    expect(yield* reopened(home)).toEqual([daily, hourly]);
  }),
);

it.effect("a change its edit refuses changes nothing", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("schedules-refused"));
    const store = yield* opened(home);
    yield* store.change(() => Effect.succeed([daily]));
    expect(yield* Effect.flip(store.change(() => Effect.fail(new Error("refused"))))).toMatchObject(
      { message: "refused" },
    );
    expect(yield* store.current).toEqual([daily]);
    // A value that doesn't fit the format is never written.
    expect(
      yield* Effect.flip(store.change(() => Effect.succeed([{ ...daily, text: "  " }]))),
    ).toMatchObject({
      code: "HOME_RECORD_INVALID",
    });
    expect(yield* reopened(home)).toEqual([daily]);
  }),
);

// Windows lets files be written into a read-only folder: chmod can't make the disk refuse there.
it.effect.skipIf(process.platform === "win32")("a change the disk refuses changes nothing", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("schedules-disk"));
    const store = yield* opened(home);
    yield* store.change(() => Effect.succeed([daily]));
    yield* Effect.promise(() => chmod(home, 0o500));
    try {
      expect(
        yield* Effect.flip(store.change((now) => Effect.succeed([...now, hourly]))),
      ).toMatchObject({
        code: "HOME_FILE_WRITE_FAILED",
      });
    } finally {
      yield* Effect.promise(() => chmod(home, 0o700));
    }
    expect(yield* store.current).toEqual([daily]);
    expect(yield* reopened(home)).toEqual([daily]);
  }),
);

it.effect(
  "a file this Matter can't read runs no schedule, refuses to save over it, and is left as it was",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("schedules-strict"));
      const path = join(home, "schedules.json");
      const written = (schedules: unknown[]) => JSON.stringify(schedules, null, 2);
      const { on: _on, ...unsaid } = daily;
      const { after: _after, ...previous } = daily;
      for (const text of [
        "{ not json",
        // The format before a schedule's next run was worked out, not stored.
        JSON.stringify({ zone: "Europe/Brussels", schedules: [] }),
        written([{ ...daily, next: daily.after }]),
        // The format before a schedule kept where its runs come after.
        written([{ ...previous, since: daily.after }]),
        written([unsaid]),
        written([{ ...daily, colour: "blue" }]),
        written([{ ...daily, repeat: { ...daily.repeat, days: ["fri", "mon"] } }]),
        written([{ ...daily, repeat: { ...daily.repeat, days: ["mon", "mon"] } }]),
        written([{ ...daily, repeat: { kind: "hours", every: 0 } }]),
        written([{ ...daily, repeat: { ...daily.repeat, hour: 24 } }]),
        written([{ ...hourly, conversation: { ...hourly.conversation, record: "nope" } }]),
        written([daily, daily]),
        written([{ ...daily, last: { outcome: "skipped", at: 1 } }]),
        written([{ ...daily, after: 8.64e15 + 1 }]),
      ]) {
        yield* Effect.promise(() => writeFile(path, text));
        yield* Effect.gen(function* () {
          const store = yield* Schedules;
          expect(yield* store.current).toEqual([]);
          expect(
            yield* Effect.flip(store.change((now) => Effect.succeed([...now, daily]))),
          ).toMatchObject({ code: "SCHEDULES_UNREADABLE" });
          expect(yield* store.current).toEqual([]);
        }).pipe(Effect.provide(onHome(home, Schedules.layer)));
        expect(yield* Effect.promise(() => readFile(path, "utf8"))).toBe(text);
      }
    }),
);

it.effect(
  "a file written before Continue at reset reads as it was, and a reset one on a quark's agent reads back",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("schedules-before"));
      // As Matter wrote it before instants and `continues`.
      yield* Effect.promise(() =>
        writeFile(
          join(home, "schedules.json"),
          `${JSON.stringify(
            [
              {
                id: daily.id,
                conversation: { kind: "matter" },
                text: "What's on today?",
                repeat: { kind: "once", at: "2026-10-27T09:00" },
                on: true,
                after: daily.after,
              },
            ],
            null,
            2,
          )}\n`,
        ),
      );
      const store = yield* opened(home);
      expect(yield* store.current).toEqual([
        { ...daily, repeat: { kind: "once", at: "2026-10-27T09:00" } },
      ]);
      const reset: Schedule = {
        id: hourly.id,
        conversation: {
          kind: "quark",
          installation: "i".repeat(32),
          key: "k",
          record: "c".repeat(32),
        },
        repeat: {
          kind: "reset",
          at: Date.parse("2026-10-26T14:00:00Z"),
          turn: "t-9",
          engine: "codex",
        },
        on: true,
        after: Date.parse("2026-10-26T13:20:00Z"),
      };
      yield* store.change((now) => Effect.succeed([...now, reset]));
      expect((yield* reopened(home)).at(-1)).toEqual(reset);
    }),
);
