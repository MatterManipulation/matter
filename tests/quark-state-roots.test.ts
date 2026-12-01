import { chmod, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { quarkState, watchedOf } from "../src/quark-host/quark-state.ts";
import { defineService } from "../src/sdk/service.ts";
import { applyImmutable, type Op } from "../src/state/delta/index.ts";
import { tempFolder } from "./temp-folder.ts";

const Tally = defineService("tally", {
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  name: Schema.String,
  stock: Schema.Struct({ left: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
  picked: Schema.NullOr(Schema.Struct({ id: Schema.String, tags: Schema.Array(Schema.String) })),
});

/** What a window following `state` holds: its snapshot, then each commit applied. */
const followed = (state: object) => {
  const sent: (readonly Op[])[] = [];
  let replica: unknown;
  const watch = watchedOf(state)?.watch((ops) => {
    sent.push(ops);
    replica = applyImmutable(replica, ops);
  });
  replica = watch?.snapshot;
  return { sent, replica: () => replica };
};

const saved = (dir: string, file: string) =>
  Effect.promise(
    async () => (JSON.parse(await readFile(join(dir, file), "utf8")) as { data: unknown }).data,
  );

it.live("a number is a state: stored as itself, set whole, and read back by the next run", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-number"));
    const count = yield* Effect.scoped(
      Effect.gen(function* () {
        const state = yield* quarkState(dir).stored(Tally.count, {
          file: "count.json",
          initial: 0,
        });
        const window = followed(state);
        expect(window.replica()).toBe(0);
        expect(yield* saved(dir, "count.json")).toBe(0);
        yield* state.set(3);
        // The same value again is no change.
        yield* state.set(3);
        expect(window.sent).toEqual([[["r", 3]]]);
        expect(window.replica()).toBe(3);
        return yield* state.get;
      }),
    );
    expect(count).toBe(3);
    const next = yield* quarkState(dir).stored(Tally.count, { file: "count.json", initial: 0 });
    expect(yield* next.get).toBe(3);
  }),
);

it.effect("a string in memory is set whole", () =>
  Effect.gen(function* () {
    const state = yield* quarkState("").memory(Tally.name, "");
    const window = followed(state);
    yield* state.set("Ada");
    expect(yield* state.get).toBe("Ada");
    expect(window.sent).toEqual([[["r", "Ada"]]]);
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

// A folder nothing can be written in, where permissions say so.
it.live.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a stored state whose first write fails says so as it is acquired",
  () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() => tempFolder("state-first-write"));
      yield* Effect.acquireRelease(
        Effect.promise(() => chmod(dir, 0o500)),
        () => Effect.promise(() => chmod(dir, 0o700)),
      );
      const state = quarkState(dir);
      const ask = state.stored(Tally.count, { file: "count.json", initial: 0 });
      expect((yield* Effect.flip(ask))._tag).toBe("STATE_WRITE_FAILED");
      // The file is given back: writable again, the same run acquires it.
      yield* Effect.promise(() => chmod(dir, 0o700));
      expect(yield* (yield* ask).get).toBe(0);
    }),
);
