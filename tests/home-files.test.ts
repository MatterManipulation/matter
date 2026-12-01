import { existsSync, readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { afterEach, vi } from "vitest";
import { Home } from "../src/home/home.ts";
import { HomeFiles, makeLanes } from "../src/home/home-files.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { holdRename, renames } from "./held-rename.ts";

vi.mock("node:fs/promises", async (original) =>
  (await import("./held-rename.ts")).renaming(await original()),
);
afterEach(() => {
  renames.before = undefined;
  renames.removing = undefined;
});

const noteSchema = Schema.Struct({ note: Schema.String });
const FILE = "note.json";

const tempHome = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "matter-home-files-"))),
  (home) => removeTree(home).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
);
/** The home's files, in a scope of their own that the test closes. */
const opened = (home: string) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(
      HomeFiles.layer.pipe(Layer.provide(Home.layerTest(home))),
      scope,
    );
    return { files: yield* Effect.provide(HomeFiles, context), scope };
  });
const noteOf = (home: string) => JSON.parse(readFileSync(join(home, FILE), "utf8")).note;

it.live("writes to one file land in the order asked", () =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    const { files } = yield* opened(home);
    const asked = Array.from({ length: 30 }, (_, index) => `note ${index}`);
    yield* Effect.forEach(asked, (note) => files.write(FILE, noteSchema, { note }), {
      concurrency: "unbounded",
    });
    expect(noteOf(home)).toBe("note 29");
  }),
);

it.effect("work given up before its turn never starts, and the lane goes on", () =>
  Effect.gen(function* () {
    const { inLane } = yield* makeLanes;
    const held = yield* Deferred.make<void>();
    const ran: string[] = [];
    const work = (name: string) => Effect.sync(() => ran.push(name));
    const first = yield* Effect.forkScoped(
      inLane("file", Effect.andThen(Deferred.await(held), work("first"))),
    );
    yield* Effect.yieldNow;
    const second = yield* Effect.forkScoped(inLane("file", work("second")));
    const third = yield* Effect.forkScoped(inLane("file", work("third")));
    yield* Effect.yieldNow;
    yield* Fiber.interrupt(second);
    // Another key's lane was never held up.
    yield* inLane("other", work("other"));
    yield* Deferred.succeed(held, undefined);
    yield* Fiber.joinAll([first, third]);
    expect(ran).toEqual(["other", "first", "third"]);
  }),
);

it.live("a file has one lane, however its path is spelled", () =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    const { files } = yield* opened(home);
    const spelled = Array.from({ length: 30 }, (_, index) =>
      files.write(index % 2 ? `./${FILE}` : FILE, noteSchema, { note: `note ${index}` }),
    );
    yield* Effect.all(spelled, { concurrency: "unbounded" });
    expect(noteOf(home)).toBe("note 29");
  }),
);

it.live("a write given up in its turn finishes: giving up waits for it", () =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    const { files } = yield* opened(home);
    const rename = holdRename((to) => to === join(home, FILE));
    const write = yield* Effect.forkScoped(files.write(FILE, noteSchema, { note: "kept" }));
    yield* Effect.promise(() => rename.entered);
    const givenUp = yield* Effect.forkScoped(Fiber.interrupt(write));
    yield* Effect.yieldNow;
    // Its rename is with the system: neither done nor called back.
    expect(givenUp.pollUnsafe()).toBeUndefined();
    expect(existsSync(join(home, FILE))).toBe(false);
    rename.release();
    yield* Fiber.join(givenUp);
    expect(noteOf(home)).toBe("kept");
  }),
);

it.live("closing the home waits for every write asked", () =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    const { files, scope } = yield* opened(home);
    const rename = holdRename((to) => to === join(home, FILE));
    for (const note of ["first", "second", "last"])
      yield* Effect.forkScoped(files.write(FILE, noteSchema, { note }));
    yield* Effect.forkScoped(files.write("other.json", noteSchema, { note: "other" }));
    yield* Effect.promise(() => rename.entered);
    const closing = yield* Effect.forkScoped(Scope.close(scope, Exit.void));
    yield* Effect.yieldNow;
    expect(closing.pollUnsafe()).toBeUndefined();
    rename.release();
    yield* Fiber.join(closing);
    expect(noteOf(home)).toBe("last");
    expect(existsSync(join(home, "other.json"))).toBe(true);
  }),
);

it.live("a value that doesn't fit its format isn't written", () =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    const { files } = yield* opened(home);
    // @ts-expect-error a note is a string: the format's type refuses this one
    const unfit = files.write(FILE, noteSchema, { note: 7 });
    expect((yield* Effect.flip(unfit)).code).toBe("HOME_RECORD_INVALID");
    expect(existsSync(join(home, FILE))).toBe(false);
  }),
);

it.live("a file that isn't there reads as nothing, and one that doesn't parse fails", () =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    const { files } = yield* opened(home);
    expect(yield* files.read(FILE, noteSchema)).toBeUndefined();
    yield* files.write(FILE, noteSchema, { note: "read" });
    expect(yield* files.read(FILE, noteSchema)).toEqual({ note: "read" });
    const unreadable = yield* Effect.flip(
      files.read(FILE, Schema.Struct({ other: Schema.String })),
    );
    expect(unreadable.code).toBe("HOME_FILE_UNREADABLE");
    expect(unreadable.agentGuidance).toBeDefined();
  }),
);
