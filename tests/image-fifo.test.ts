import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { expect } from "vitest";
import { ledgerOf, ownProcess, ProcessLedger } from "../src/owned-process.ts";

// A blocked native open cannot be interrupted. Isolate the read so a failing
// regression still closes its own process and removes its FIFO at test end.
for (const kind of ["answer", "tool"] as const)
  it.live.skipIf(process.platform === "win32")(
    `a ${kind} picture that names a FIFO without a writer is refused without waiting`,
    () =>
      Effect.gen(function* () {
        const folder = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "matter-image-fifo-"))),
          (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
        );
        const pipe = join(folder, "picture.png");
        execFileSync("mkfifo", [pipe]);
        const entry = pathToFileURL(
          resolve(kind === "answer" ? "src/server/answer-images.ts" : "src/home/tool-images.ts"),
        ).href;
        const program = `
      import * as Effect from "effect/Effect";
      import * as images from ${JSON.stringify(entry)};
      const said = [];
      const effect = ${
        kind === "answer"
          ? "images.readImageFile(process.argv[1])"
          : "images.keepToolImages(process.argv[2], [{ path: process.argv[1] }], (line) => said.push(line))"
      };
      const picture = await Effect.runPromise(effect);
      process.stdout.write(JSON.stringify({ picture: picture ?? null, said }));
    `;
        const owned = yield* ownProcess((leader) =>
          spawn(process.execPath, ["--input-type=module", "-e", program, pipe, folder], {
            ...leader,
            stdio: ["ignore", "pipe", "pipe"],
          }),
        );
        const output = yield* Stream.fromAsyncIterable(owned.child.stdout, (error) => error).pipe(
          Stream.runCollect,
          Effect.forkScoped,
        );
        const errors = yield* Stream.fromAsyncIterable(owned.child.stderr, (error) => error).pipe(
          Stream.runCollect,
          Effect.forkScoped,
        );
        const ended = yield* owned.closed;
        const stderr = Buffer.concat(yield* Fiber.join(errors)).toString();
        expect(ended.code, stderr).toBe(0);
        yield* owned.release;
        const result = JSON.parse(Buffer.concat(yield* Fiber.join(output)).toString());
        expect(result.picture).toEqual(kind === "answer" ? null : []);
        if (kind === "tool") expect(result.said).toEqual([expect.stringContaining("isn't a file")]);
      }).pipe(
        Effect.provideService(
          ProcessLedger,
          ledgerOf(() => () => {}),
        ),
      ),
  );
