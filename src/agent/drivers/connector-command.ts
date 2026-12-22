import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { EngineLauncher, EngineRefused } from "./engine.ts";

export interface PluginProgram {
  readonly binary: string;
  readonly env: Readonly<Record<string, string>>;
  readonly folder: string;
}

/** One engine command. Its diagnostics and sign-in messages may contain
 * credentials. Keep stdout inside the driver and let the launcher drain stderr. */
export const command = Effect.fn("Integrations.command")(function* (
  program: PluginProgram,
  args: readonly string[],
) {
  const launcher = yield* EngineLauncher;
  const child = yield* launcher
    .launch({
      command: program.binary,
      args,
      env: program.env,
      cwd: program.folder,
    })
    .pipe(
      Effect.mapError(
        () =>
          new EngineRefused({
            message: "The engine couldn't start. Check it in Settings → Providers.",
          }),
      ),
    );
  const chunks: Uint8Array[] = [];
  let size = 0;
  yield* Stream.runForEach(child.output, (chunk) => {
    size += chunk.length;
    if (size > 16 * 1024 * 1024)
      return Effect.fail(
        new EngineRefused({ message: "The engine’s reply was too large to read." }),
      );
    chunks.push(chunk);
    return Effect.void;
  });
  const { code } = yield* child.exited;
  if (code === null)
    return yield* new EngineRefused({
      message: "The engine stopped before it could finish. Refresh to see what changed.",
    });
  return { code, stdout: Buffer.concat(chunks).toString("utf8") };
});
