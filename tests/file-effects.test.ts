import { mkdtemp, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { afterEach, vi } from "vitest";
import { removeTree, replace, writeWhole } from "../src/sdk/files.ts";

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename), writeFile: vi.fn(actual.writeFile) };
});
const platform = process.platform;
afterEach(() => {
  vi.mocked(rename).mockReset();
  vi.mocked(writeFile).mockReset();
  Object.defineProperty(process, "platform", { value: platform });
});

it.effect(
  "a rename Windows refuses as held is tried again on the machine's clock, readiness rechecked each time, until it lands",
  () =>
    Effect.gen(function* () {
      Object.defineProperty(process, "platform", { value: "win32" });
      const held = Object.assign(new Error("held open"), { code: "EPERM" });
      const tries: string[] = [];
      const ready = Effect.sync(() => tries.push("ready"));
      vi.mocked(rename).mockImplementation(async () => {
        tries.push("rename");
        if (tries.filter((each) => each === "rename").length <= 2) throw held;
      });
      // The test clock never moves: the waits between tries are the machine's.
      yield* replace("from", "to", ready);
      expect(tries).toEqual(["ready", "rename", "ready", "rename", "ready", "rename"]);
    }),
);

it.effect("a readiness refusal stops rename and retains the failure", () =>
  Effect.gen(function* () {
    const writing = replace("from", "to", Effect.fail("changed"));
    expect(yield* Effect.flip(writing)).toBe("changed");
    expect(rename).not.toHaveBeenCalled();
  }),
);

it.live(
  "an interrupted atomic write keeps the old file until rename finishes and leaves no copy",
  () =>
    Effect.gen(function* () {
      const actual = yield* Effect.promise(() =>
        vi.importActual<typeof import("node:fs/promises")>("node:fs/promises"),
      );
      vi.mocked(rename).mockImplementation(actual.rename);
      vi.mocked(writeFile).mockImplementation(actual.writeFile);
      const folder = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "file-effects-"))),
        (path) => removeTree(path).pipe(Effect.orDie),
      );
      const file = join(folder, "note");
      yield* writeWhole(file, "old");
      const entered = yield* Deferred.make<void>();
      let release!: () => void;
      const released = new Promise<void>((done) => {
        release = done;
      });
      let copy: Parameters<typeof writeFile>[0] | undefined;
      vi.mocked(writeFile).mockImplementationOnce(async (path, data, options) => {
        copy = path;
        await actual.writeFile(path, "partial", options);
        Deferred.doneUnsafe(entered, Effect.void);
        await released;
        await actual.writeFile(path, data, options);
      });
      const writing = yield* writeWhole(file, "whole new text", { over: "old" }).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* Effect.addFinalizer(() => Effect.sync(release));
      yield* Deferred.await(entered);
      const cancelling = yield* Fiber.interrupt(writing).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      expect(cancelling.pollUnsafe()).toBeUndefined();
      expect(yield* Effect.promise(() => readFile(copy as string, "utf8"))).toBe("partial");
      expect(yield* Effect.promise(() => readFile(file, "utf8"))).toBe("old");
      release();
      yield* Fiber.join(cancelling);
      expect(yield* Effect.promise(() => readFile(file, "utf8"))).toBe("whole new text");
      expect(yield* Effect.promise(() => readdir(folder))).toEqual(["note"]);
    }),
);
