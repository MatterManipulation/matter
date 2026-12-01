import { mkdir, mkdtemp, readdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { trimCompileCache } from "../src/home/compile-cache.ts";
import { compileCacheOf } from "../src/home/home-path.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { runQuark } from "../src/testing/index.ts";
import { Greeter } from "./fixtures/greeter/src/service.ts";

it.effect("a quark's process keeps what it compiled in its home's cache, for the next start", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: "tests/fixtures/greeter" });
    yield* quark.call(Greeter.greet, { name: "Ada" });
    // The data folder is `<home>/quarks/<id>`.
    const cache = compileCacheOf(dirname(dirname(quark.dataDir)));
    yield* quark.restart;
    const entries = yield* Effect.promise(() =>
      readdir(cache, { recursive: true, withFileTypes: true }),
    );
    expect(entries.some((entry) => entry.isFile())).toBe(true);
  }),
);

it.live(
  "a cache past its limit loses the entries read longest ago, down to half the limit, and one within it loses none",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "matter-cache-"))),
        (path) => removeTree(path).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
      );
      const cache = join(compileCacheOf(home), "v24");
      // Read on days 1 to 4, each compiled on day 1: the order they were
      // written in is the reverse.
      const day = (n: number) => new Date(Date.UTC(2026, 0, n));
      yield* Effect.promise(async () => {
        await mkdir(cache, { recursive: true });
        for (const [name, read] of [
          ["newest", 4],
          ["new", 3],
          ["old", 2],
          ["oldest", 1],
        ] as const) {
          await writeFile(join(cache, name), Buffer.alloc(1024));
          await utimes(join(cache, name), day(read), day(1));
        }
      });
      const kept = Effect.promise(async () => (await readdir(cache)).sort());
      yield* trimCompileCache(home, 4096);
      expect(yield* kept).toEqual(["new", "newest", "old", "oldest"]);
      // A byte over: what stays fits half the limit, the one read last.
      yield* trimCompileCache(home, 4095);
      expect(yield* kept).toEqual(["newest"]);
      // A home with no cache yet has nothing to trim.
      yield* removeTree(compileCacheOf(home)).pipe(
        Effect.catch((failure) => Effect.die(fileCause(failure))),
      );
      yield* trimCompileCache(home, 512);
    }),
);

it.live("only an absent cache is empty; another read refusal keeps its native defect", () =>
  Effect.gen(function* () {
    const home = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "matter-cache-refusal-"))),
      (path) => removeTree(path).pipe(Effect.orDie),
    );
    yield* trimCompileCache(home);
    const cache = compileCacheOf(home);
    yield* Effect.promise(() => mkdir(dirname(cache), { recursive: true }));
    yield* Effect.promise(() => writeFile(cache, "a file where the cache folder was expected"));
    const exit = yield* Effect.exit(trimCompileCache(home));
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const defects = exit.cause.reasons.filter(Cause.isDieReason).map((reason) => reason.defect);
      expect(defects).toEqual([expect.objectContaining({ code: "ENOTDIR" })]);
    }
  }),
);
