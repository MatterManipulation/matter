import { mkdir, readFile, rename, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { quarkState, watchedOf } from "../src/quark-host/quark-state.ts";
import { defineService } from "../src/sdk/service.ts";
import { applyImmutable, type Op } from "../src/state/delta/index.ts";
import { frameReader } from "../src/state/frames.ts";
import { tempFolder } from "./temp-folder.ts";

const List = defineService("list", {
  state: Schema.Struct({
    items: Schema.Array(Schema.Struct({ id: Schema.String, count: Schema.Int })),
  }),
});
const Log = defineService("log", {
  state: Schema.Struct({ text: Schema.String, rows: Schema.Array(Schema.Int) }),
});
const Tally = defineService("tally", {
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  stock: Schema.Struct({ left: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
  picked: Schema.NullOr(Schema.Struct({ id: Schema.String, tags: Schema.Array(Schema.String) })),
});

const items = (n: number) =>
  Array.from({ length: n }, (_, count) => ({ id: `item-${count}`, count }));

/** What a window following `state` holds: its snapshot, then each commit applied. */
const followed = (state: object) => {
  const sent: (readonly Op[])[] = [];
  let replica: unknown;
  const watch = watchedOf(state)?.watch((ops) => {
    sent.push(ops);
    replica = applyImmutable(replica, ops);
  });
  replica = watch?.snapshot;
  return { sent, replica: () => replica, stop: () => watch?.stop() };
};

const saved = (dir: string, file: string) =>
  Effect.promise(
    async () => (JSON.parse(await readFile(join(dir, file), "utf8")) as { data: unknown }).data,
  );

it.live("a file that doesn't hold the state's shape fails the start and is left as it is", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state"));
    const text = JSON.stringify({ version: 1, data: { items: [], extra: true } });
    yield* Effect.promise(() => writeFile(join(dir, "list.json"), text));
    const exit = yield* Effect.exit(
      quarkState(dir).stored(List.state, { file: "list.json", initial: { items: [] } }),
    );
    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("STATE_UNREADABLE");
    expect(yield* Effect.promise(() => readFile(join(dir, "list.json"), "utf8"))).toBe(text);
  }),
);

it.live(
  "a change that doesn't fit the state is the quark's bug, and the state and its file stay as they were",
  () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() => tempFolder("state"));
      const state = yield* quarkState(dir).stored(List.state, {
        file: "list.json",
        initial: { items: [] },
      });
      const exit = yield* Effect.exit(
        state.change((draft) => {
          (draft.items as unknown as unknown[]).push({ id: 1 });
        }),
      );
      expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
      expect(yield* state.get).toEqual({ items: [] });
      expect(yield* saved(dir, "list.json")).toEqual({ items: [] });
    }),
);

it.live("of two states asked for one file at once, one owns it and the other is refused", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state"));
    const state = quarkState(dir);
    const ask = state.stored(List.state, { file: "list.json", initial: { items: [] } });
    const [first, second] = yield* Effect.all([Effect.exit(ask), Effect.exit(ask)], {
      concurrency: 2,
    });
    expect([first, second].filter(Exit.isSuccess)).toHaveLength(1);
  }),
);

it.live("a state whose file couldn't be read gives the file back, so the quark can try again", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state"));
    const state = quarkState(dir);
    const ask = state.stored(List.state, { file: "list.json", initial: { items: [] } });
    yield* Effect.promise(() => writeFile(join(dir, "list.json"), "not json"));
    expect(Exit.isFailure(yield* Effect.exit(ask))).toBe(true);
    // Repaired, the same run asks again, in the same scope, and owns it.
    yield* Effect.promise(() =>
      writeFile(join(dir, "list.json"), JSON.stringify({ version: 1, data: { items: [] } })),
    );
    const kept = yield* ask;
    expect(yield* kept.get).toEqual({ items: [] });
    // Once it is the state's, the file is its own until its scope ends.
    expect(Exit.isFailure(yield* Effect.exit(ask))).toBe(true);
  }),
);

it.live("a state that couldn't own its file gives back nothing as its scope ends", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state"));
    const state = quarkState(dir);
    const ask = (scope: Scope.Scope) =>
      Effect.exit(state.stored(List.state, { file: "list.json", initial: { items: [] } })).pipe(
        Scope.provide(scope),
      );
    const [owner, refused, later] = yield* Effect.all([Scope.make(), Scope.make(), Scope.make()]);
    expect(Exit.isSuccess(yield* ask(owner))).toBe(true);
    expect(Exit.isFailure(yield* ask(refused))).toBe(true);
    yield* Scope.close(refused, Exit.void);
    expect(Exit.isFailure(yield* ask(later))).toBe(true);
    // The owner's ending does give it back, to the next that asks.
    yield* Scope.close(owner, Exit.void);
    expect(Exit.isSuccess(yield* ask(later))).toBe(true);
    yield* Scope.close(later, Exit.void);
  }),
);

it.effect(
  "memory commits publish exact operations, omit unchanged values, and stop with their watcher",
  () =>
    Effect.gen(function* () {
      const state = yield* quarkState("").memory(List.state, { items: items(50) });
      const window = followed(state);
      const before = yield* state.get;
      yield* state.change((draft) => {
        const item = draft.items[25];
        if (item) item.count++;
      });
      expect(window.sent).toEqual([[["s", ["items", 25, "count"], 26]]]);
      expect(JSON.stringify(window.sent).length).toBeLessThan(100);
      expect(window.replica()).toEqual(yield* state.get);
      expect(before.items[25]?.count).toBe(25);
      yield* state.change((draft) => {
        draft.items.push({ id: "last", count: 50 });
      });
      expect(window.sent[1]).toEqual([["p", ["items"], 50, 0, [{ id: "last", count: 50 }]]]);
      yield* state.set({ items: items(2) });
      yield* state.set({ items: items(2) });
      expect(window.sent.slice(2)).toEqual([[["r", { items: items(2) }]]]);
      expect(structuredClone(window.replica())).toEqual(yield* state.get);
      window.stop();
      yield* state.set({ items: [] });
      expect(window.sent).toHaveLength(3);
    }),
);

/** What one change on a log of `rows` sends. */
const shape = (rows: number[], mutate: (draft: { text: string; rows: number[] }) => void) =>
  Effect.gen(function* () {
    const state = yield* quarkState("").memory(Log.state, { text: "abcdefgh", rows });
    const sent: Op[] = [];
    watchedOf(state)?.watch((ops) => sent.push(...ops));
    yield* state.change(mutate);
    return sent;
  });

it.effect("more than 4,096 operations cross as the whole container they are under", () =>
  Effect.gen(function* () {
    const rows = Array.from({ length: 4_097 }, () => 0);
    const edit = (count: number) => (draft: { rows: number[] }) => {
      for (let index = 0; index < count; index++) draft.rows[index] = 1;
    };
    expect(yield* shape(rows, edit(4_096))).toHaveLength(4_096);
    expect(yield* shape(rows, edit(4_097))).toEqual([["s", ["rows"], rows.map(() => 1)]]);
    const ops = yield* shape(rows, (draft) => {
      edit(4_096)(draft);
      draft.text = "";
    });
    expect(ops).toEqual([["r", { text: "", rows: [...rows.slice(1).map(() => 1), 0] }]]);
  }),
);

it.effect(
  "commits read through the one frame reader, their operations plain, as they were made",
  () =>
    Effect.gen(function* () {
      const state = yield* quarkState("").memory(List.state, { items: items(3) });
      const frames: { seq: number; ops: unknown }[] = [];
      const read = frameReader();
      const watch = watchedOf(state)?.watch((ops) => frames.push({ seq: frames.length + 1, ops }));
      const values = [read(structuredClone({ seq: 0, value: watch?.snapshot }))];
      const committed = [yield* state.get];
      // The same path again and again, beside others.
      for (let change = 1; change <= 4; change++) {
        yield* state.change((draft) => {
          const row = draft.items[1];
          if (row) row.count += change;
          if (change > 2) draft.items.push({ id: "pushed", count: change });
        });
        committed.push(yield* state.get);
      }
      for (const frame of frames) values.push(read(structuredClone(frame)));
      expect(values).toEqual(committed);
      const rows = values.map((value) => (value as { items: unknown[] }).items);
      for (const row of rows) expect(row[0]).toBe(rows[0]?.[0]);
      expect(() => read({ seq: 6, ops: [] })).toThrow();
    }),
);

it.effect("a throwing or asynchronous mutation rolls back without publishing", () =>
  Effect.gen(function* () {
    const state = yield* quarkState("").memory(List.state, { items: items(2) });
    const sent: unknown[] = [];
    watchedOf(state)?.watch((ops) => sent.push(ops));
    for (const mutate of [
      (draft: { items: { id: string; count: number }[] }) => {
        draft.items.pop();
        throw new Error("refused");
      },
      async (draft: { items: { id: string; count: number }[] }) => {
        draft.items.pop();
      },
    ]) {
      expect(Exit.isFailure(yield* Effect.exit(state.change(mutate)))).toBe(true);
      expect(yield* state.get).toEqual({ items: items(2) });
      expect(sent).toEqual([]);
    }
    yield* state.change((draft) => {
      draft.items.pop();
    });
    expect((yield* state.get).items).toEqual(items(1));
  }),
);

it.live(
  "stored changes extend the kept value, replace it completely, and survive reacquisition",
  () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() => tempFolder("state-commits"));
      const path = join(dir, "list.json");
      const text = '{ "version": 1, "data": { "items": [{ "id": "kept", "count": 4 }] } }\n';
      yield* Effect.promise(() => writeFile(path, text));
      yield* Effect.scoped(
        Effect.gen(function* () {
          const state = yield* quarkState(dir).stored(List.state, {
            file: "list.json",
            initial: { items: [] },
          });
          expect(yield* Effect.promise(() => readFile(path, "utf8"))).toBe(text);
          yield* state.change((draft) => {
            draft.items.push({ id: "next", count: 5 });
          });
          expect(yield* saved(dir, "list.json")).toEqual({
            items: [
              { id: "kept", count: 4 },
              { id: "next", count: 5 },
            ],
          });
          yield* state.set({ items: [{ id: "replacement", count: 9 }] });
          expect(yield* state.get).toEqual({ items: [{ id: "replacement", count: 9 }] });
        }),
      );
      const restored = yield* quarkState(dir).stored(List.state, {
        file: "list.json",
        initial: { items: [] },
      });
      expect(yield* restored.get).toEqual({ items: [{ id: "replacement", count: 9 }] });
    }),
);

it.live("a failed disk write publishes nothing and the next write starts from the kept value", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-failed-write"));
    const path = join(dir, "list.json");
    const backup = join(dir, "kept.json");
    const state = yield* quarkState(dir).stored(List.state, {
      file: "list.json",
      initial: { items: items(1) },
    });
    const sent: unknown[] = [];
    watchedOf(state)?.watch((ops) => sent.push(ops));
    yield* Effect.promise(async () => {
      await rename(path, backup);
      await mkdir(path);
    });
    for (const write of [
      state.set({ items: items(3) }),
      state.change((draft) => {
        draft.items.push({ id: "unsaved", count: 5 });
      }),
    ]) {
      const failed = yield* Effect.flip(write);
      expect(failed._tag).toBe("STATE_WRITE_FAILED");
      expect(yield* state.get).toEqual({ items: items(1) });
      expect(sent).toEqual([]);
    }
    expect(yield* saved(dir, "kept.json")).toEqual({ items: items(1) });
    yield* Effect.promise(async () => {
      await rmdir(path);
      await rename(backup, path);
    });
    yield* state.change((draft) => {
      draft.items.push({ id: "saved", count: 7 });
    });
    expect(yield* saved(dir, "list.json")).toEqual({
      items: [...items(1), { id: "saved", count: 7 }],
    });
    expect(sent).toEqual([[["p", ["items"], 1, 0, [{ id: "saved", count: 7 }]]]]);
  }),
);

it.live("accepted stored writes finish in order even when both callers stop waiting", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-drain"));
    const state = yield* quarkState(dir).stored(List.state, {
      file: "list.json",
      initial: { items: [] },
    });
    const writes = [];
    for (const id of ["first", "second"]) {
      writes.push(
        yield* state
          .change((draft) => {
            draft.items.push({ id, count: 1 });
          })
          .pipe(Effect.forkScoped({ startImmediately: true })),
      );
    }
    yield* Fiber.interruptAll(writes);
    const expected = {
      items: [
        { id: "first", count: 1 },
        { id: "second", count: 1 },
      ],
    };
    expect(yield* state.get).toEqual(expected);
    expect(yield* saved(dir, "list.json")).toEqual(expected);
  }),
);

it.live("a nullable state goes from null to a value, changes in place, and back to null", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-nullable"));
    const state = yield* quarkState(dir).stored(Tally.picked, {
      file: "picked.json",
      initial: null,
    });
    const window = followed(state);
    expect(yield* state.get).toBeNull();
    yield* state.set({ id: "a", tags: [] });
    yield* state.change((draft) => {
      draft.tags.push("new");
    });
    expect(window.sent).toEqual([[["r", { id: "a", tags: [] }]], [["p", ["tags"], 0, 0, ["new"]]]]);
    expect(yield* saved(dir, "picked.json")).toEqual({ id: "a", tags: ["new"] });
    yield* state.set(null);
    expect(yield* state.get).toBeNull();
    expect(window.replica()).toBeNull();
    expect(yield* saved(dir, "picked.json")).toBeNull();
    // A value after null starts over: its changes are its own.
    yield* state.set({ id: "b", tags: ["kept"] });
    yield* state.change((draft) => {
      draft.id = "c";
    });
    expect(window.replica()).toEqual({ id: "c", tags: ["kept"] });
    expect(window.replica()).toEqual(yield* state.get);
  }),
);

it.effect(
  "a change where there is no object or array to change is a bug, and changes nothing",
  () =>
    Effect.gen(function* () {
      const state = yield* quarkState("").memory(Tally.picked, null);
      const window = followed(state);
      const exit = yield* Effect.exit(
        state.change((draft) => {
          draft.id = "a";
        }),
      );
      expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
      expect(yield* state.get).toBeNull();
      expect(window.sent).toEqual([]);
    }),
);

it.effect("a memory state holds only what its schema accepts: anything else is a bug", () =>
  Effect.gen(function* () {
    const state = yield* quarkState("").memory(Tally.stock, { left: 1 });
    const window = followed(state);
    for (const write of [
      state.set({ left: -1 }),
      state.change((draft) => {
        draft.left -= 2;
      }),
    ]) {
      const exit = yield* Effect.exit(write);
      expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
      expect(yield* state.get).toEqual({ left: 1 });
      expect(window.sent).toEqual([]);
    }
    const born = yield* Effect.exit(quarkState("").memory(Tally.stock, { left: -1 }));
    expect(Exit.isFailure(born) && Cause.hasDies(born.cause)).toBe(true);
    // A refused write leaves the next one the value it had.
    yield* state.change((draft) => {
      draft.left -= 1;
    });
    expect(window.sent).toEqual([[["s", ["left"], 0]]]);
  }),
);

it.live("a stored state's first value its schema refuses is a bug, and no file is written", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-first"));
    const born = yield* Effect.exit(
      Effect.scoped(quarkState(dir).stored(Tally.count, { file: "count.json", initial: -1 })),
    );
    expect(Exit.isFailure(born) && Cause.hasDies(born.cause)).toBe(true);
    const kept = yield* Effect.promise(() =>
      readFile(join(dir, "count.json"), "utf8").then(
        () => true,
        () => false,
      ),
    );
    expect(kept).toBe(false);
  }),
);
