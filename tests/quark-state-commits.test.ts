import { mkdir, readFile, rename, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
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
const items = (n: number) =>
  Array.from({ length: n }, (_, count) => ({ id: `item-${count}`, count }));

it.effect(
  "memory commits publish exact operations, omit unchanged values, and stop with their watcher",
  () =>
    Effect.gen(function* () {
      const state = yield* quarkState("").memory(List.state, { items: items(10_000) });
      const sent: (readonly Op[])[] = [];
      let replica: unknown;
      const watch = watchedOf(state)?.watch((ops) => {
        sent.push(ops);
        replica = applyImmutable(replica, ops);
      });
      replica = watch?.snapshot;
      const before = yield* state.get;
      yield* state.change((draft) => {
        const item = draft.items[5000];
        if (item) item.count++;
      });
      expect(sent).toEqual([[["s", ["items", 5000, "count"], 5001]]]);
      expect(JSON.stringify(sent).length).toBeLessThan(100);
      expect(replica).toEqual(yield* state.get);
      expect(before.items[5000]?.count).toBe(5000);
      yield* state.change((draft) => {
        draft.items.push({ id: "last", count: 10_000 });
      });
      expect(sent[1]).toEqual([["p", ["items"], 10_000, 0, [{ id: "last", count: 10_000 }]]]);
      yield* state.set({ items: items(2) });
      yield* state.set({ items: items(2) });
      expect(sent.slice(2)).toEqual([[["r", { items: items(2) }]]]);
      expect(structuredClone(replica)).toEqual(yield* state.get);
      watch?.stop();
      yield* state.set({ items: [] });
      expect(sent).toHaveLength(3);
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

it.effect("a change crosses as the smallest shape its edit has", () =>
  Effect.gen(function* () {
    expect(
      yield* shape([], (draft) => {
        draft.text += "ij";
      }),
    ).toEqual([["a", ["text"], "ij"]]);
    expect(
      yield* shape([], (draft) => {
        draft.text = `${draft.text.slice(3)}xyz`;
      }),
    ).toEqual([
      ["t", ["text"], 3],
      ["a", ["text"], "xyz"],
    ]);
    expect(yield* shape([1, 2, 3], (draft) => void draft.rows.reverse())).toEqual([
      ["m", ["rows"], [2, 1, 0]],
    ]);
    const spots = yield* shape([1, 2, 3, 4, 5, 6], (draft) => {
      draft.rows.splice(1, 1);
      draft.rows.splice(4, 0, 7, 8);
    });
    expect(yield* shape([1, 2, 3], (draft) => void draft.rows.splice(1, 1, 9))).toEqual([
      ["p", ["rows"], 1, 1, [9]],
    ]);
    expect(spots).toHaveLength(2);
    expect(spots.map(([verb, , , removed, inserted]) => [verb, removed, inserted])).toEqual(
      expect.arrayContaining([
        ["p", 1, []],
        ["p", 0, [7, 8]],
      ]),
    );
  }),
);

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
          expect(JSON.parse(yield* Effect.promise(() => readFile(path, "utf8"))).data).toEqual({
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
    expect(JSON.parse(yield* Effect.promise(() => readFile(backup, "utf8"))).data).toEqual({
      items: items(1),
    });
    yield* Effect.promise(async () => {
      await rmdir(path);
      await rename(backup, path);
    });
    yield* state.change((draft) => {
      draft.items.push({ id: "saved", count: 7 });
    });
    expect(JSON.parse(yield* Effect.promise(() => readFile(path, "utf8"))).data).toEqual({
      items: [...items(1), { id: "saved", count: 7 }],
    });
    expect(sent).toEqual([[["p", ["items"], 1, 0, [{ id: "saved", count: 7 }]]]]);
  }),
);

it.live("a filesystem read error preserves the file's contents", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-unreadable"));
    const path = join(dir, "list.json");
    yield* Effect.promise(async () => {
      await mkdir(path);
      await writeFile(join(path, "keep"), "untouched");
    });
    const failed = yield* Effect.flip(
      quarkState(dir).stored(List.state, { file: "list.json", initial: { items: [] } }),
    );
    expect(failed._tag).toBe("STATE_UNREADABLE");
    expect(yield* Effect.promise(() => readFile(join(path, "keep"), "utf8"))).toBe("untouched");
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
    expect(
      JSON.parse(yield* Effect.promise(() => readFile(join(dir, "list.json"), "utf8"))).data,
    ).toEqual(expected);
  }),
);
