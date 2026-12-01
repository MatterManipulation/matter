import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { quarkState, watchedOf } from "../src/quark-host/quark-state.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { defineService } from "../src/sdk/service.ts";

const List = defineService("list", {
  state: Schema.Struct({
    items: Schema.Array(Schema.Struct({ id: Schema.String, count: Schema.Number })),
  }),
});

/** A data folder of the test's own, removed as its scope ends. */
const folder = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "matter-state-"))),
  (path) => removeTree(path).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
);

it.live("a missing file starts as the initial value, saved before the state is", () =>
  Effect.gen(function* () {
    const dir = yield* folder;
    const state = yield* quarkState(dir).stored(List.state, {
      file: "list.json",
      initial: { items: [] },
    });
    expect(yield* state.get).toEqual({ items: [] });
    expect(
      JSON.parse(yield* Effect.promise(() => readFile(join(dir, "list.json"), "utf8"))),
    ).toEqual({ version: 1, data: { items: [] } });
  }),
);

it.live("a file that doesn't hold the state's shape fails the start and is left as it is", () =>
  Effect.gen(function* () {
    const dir = yield* folder;
    const text = JSON.stringify({ version: 1, data: { items: [], extra: true } });
    yield* Effect.promise(() => writeFile(join(dir, "list.json"), text));
    const exit = yield* Effect.exit(
      quarkState(dir).stored(List.state, { file: "list.json", initial: { items: [] } }),
    );
    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("STATE_UNREADABLE");
    expect(yield* Effect.promise(() => readFile(join(dir, "list.json"), "utf8"))).toBe(text);
  }),
);

it.live("a write its caller stops waiting for is saved and shown all the same", () =>
  Effect.gen(function* () {
    const dir = yield* folder;
    const state = yield* quarkState(dir).stored(List.state, {
      file: "list.json",
      initial: { items: [] },
    });
    const heard: unknown[] = [];
    watchedOf(state)?.watch((ops) => heard.push(ops));
    // Begun at once, as a call's handler begins its write.
    const write = yield* state
      .change((draft) => {
        draft.items.push({ id: "a", count: 1 });
      })
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Fiber.interrupt(write);
    expect((yield* state.get).items).toEqual([{ id: "a", count: 1 }]);
    expect(heard).toHaveLength(1);
    const saved = yield* Effect.promise(() => readFile(join(dir, "list.json"), "utf8"));
    expect(JSON.parse(saved).data.items).toEqual([{ id: "a", count: 1 }]);
  }),
);

it.live(
  "a change that doesn't fit the state is the quark's bug, and the state and its file stay as they were",
  () =>
    Effect.gen(function* () {
      const dir = yield* folder;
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
      const saved = yield* Effect.promise(() => readFile(join(dir, "list.json"), "utf8"));
      expect(JSON.parse(saved).data).toEqual({ items: [] });
    }),
);

it.live("of two states asked for one file at once, one owns it and the other is refused", () =>
  Effect.gen(function* () {
    const dir = yield* folder;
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
    const dir = yield* folder;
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

it.live("of two states asked for one file at once, one owns it, wherever the first yields", () =>
  Effect.gen(function* () {
    const dir = yield* folder;
    // The first does some synchronous work before it asks, an amount across
    // the end of a fiber's budget, so in one round it yields wherever an
    // acquisition could, and the second asks there.
    for (let work = 1980; work <= 2080; work++) {
      const state = quarkState(dir);
      const ask = Effect.exit(
        Effect.scoped(
          state
            .stored(List.state, { file: "list.json", initial: { items: [] } })
            .pipe(Effect.andThen(Effect.sleep(1))),
        ),
      );
      const before = Effect.forEach(
        Array.from({ length: work }, () => Effect.sync(() => {})),
        (each) => each,
        { discard: true },
      );
      const exits = yield* Effect.all([before.pipe(Effect.andThen(ask)), ask], {
        concurrency: "unbounded",
      });
      expect([work, exits.filter(Exit.isSuccess).length]).toEqual([work, 1]);
    }
  }),
);

it.live("a state that couldn't own its file gives back nothing as its scope ends", () =>
  Effect.gen(function* () {
    const dir = yield* folder;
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
