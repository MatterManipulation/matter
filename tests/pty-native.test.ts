import { existsSync, watch } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as NodePty from "node-pty";
import { fileCause, removeTree } from "../src/sdk/files.ts";

const fileIn = (folder: string, name: string) =>
  Effect.callback<void>((resume) => {
    const watcher = watch(folder, () => {
      if (existsSync(join(folder, name))) resume(Effect.void);
    });
    if (existsSync(join(folder, name))) resume(Effect.void);
    return Effect.sync(() => watcher.close());
  });
for (const again of [false, true])
  it.live.skipIf(process.platform === "win32")(
    `a paused PTY retains final output${again ? " across a second pause" : ""}`,
    () =>
      Effect.gen(function* () {
        const root = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "matter-pty-"))),
          (root) =>
            removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
        );
        const pty = createRequire(import.meta.url)("node-pty") as typeof NodePty;
        const program = yield* Effect.acquireRelease(
          Effect.sync(() =>
            pty.spawn(
              process.execPath,
              [
                "-e",
                `const fs=require('node:fs');const w=fs.watch(${JSON.stringify(root)},()=>{if(fs.existsSync(${JSON.stringify(join(root, "go"))})){w.close();process.stdout.write('z'.repeat(1000)+'end');fs.writeFileSync(${JSON.stringify(join(root, "printed"))},'');process.exit(0)}});fs.writeFileSync(${JSON.stringify(join(root, "ready"))},'')`,
              ],
              { cwd: root, encoding: null },
            ),
          ),
          (program) =>
            Effect.sync(() => {
              try {
                program.kill();
              } catch {
                /* Already ended. */
              }
            }),
        );
        program.pause();
        let printed = "";
        program.onData((data) => {
          printed += data.toString();
        });
        const exited = Effect.callback<void>((resume) => {
          const listener = program.onExit(() => resume(Effect.void));
          return Effect.sync(() => listener.dispose());
        });
        yield* fileIn(root, "ready");
        yield* Effect.promise(() => writeFile(join(root, "go"), ""));
        yield* fileIn(root, "printed");
        if (again) {
          program.resume();
          program.pause();
        }
        program.resume();
        yield* exited;
        expect(printed).toBe(`${"z".repeat(1000)}end`);
      }),
  );
