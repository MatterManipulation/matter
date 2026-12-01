import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { removeTree } from "../src/sdk/files.ts";
import { tryPromiseToEnd } from "../src/settled-promise.ts";

/** A whole turn of the event loop. */
const turn = () => new Promise<void>((done) => setImmediate(done));

it.live(
  "a copy given up as it runs is waited for: its folder goes only after, and the answer is a cancel",
  () =>
    Effect.gen(function* () {
      const writing = yield* Deferred.make<void>();
      const order: string[] = [];
      let folder = "";
      const copying = yield* Effect.scoped(
        Effect.gen(function* () {
          // As a build's scratch folder, removed as its scope closes.
          folder = yield* Effect.acquireRelease(
            Effect.promise(() => mkdtemp(join(tmpdir(), "matter-settled-"))),
            (made) =>
              Effect.sync(() => {
                order.push("removing");
              }).pipe(Effect.andThen(removeTree(made)), Effect.orDie),
          );
          // As a copy into it, which closes the file under way after it is told to stop.
          yield* tryPromiseToEnd({
            try: async (signal) => {
              Deferred.doneUnsafe(writing, Exit.void);
              await new Promise<void>((stopped) => {
                if (signal.aborted) stopped();
                else signal.addEventListener("abort", () => stopped(), { once: true });
              });
              await turn();
              await mkdir(join(folder, "source"), { recursive: true });
              await writeFile(join(folder, "source", "index.ts"), "the file under way");
              order.push("written");
            },
            catch: (error) => error,
          });
        }),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(writing);
      yield* Fiber.interrupt(copying);
      const exit = yield* Fiber.await(copying);
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
      expect(order).toEqual(["written", "removing"]);
      expect(existsSync(folder)).toBe(false);
    }),
);
