import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import * as Effect from "effect/Effect";

/** Whether `path` is `folder` or inside it, as the disk resolves both: through
 * links, and in any case where the disk ignores it (macOS, Windows). */
export const within = Effect.fn("within")(function* (folder: string, path: string) {
  const real = (each: string) =>
    Effect.tryPromise(() => realpath(each)).pipe(Effect.catch(() => Effect.succeed(resolve(each))));
  const fold = (each: string) =>
    process.platform === "darwin" || process.platform === "win32" ? each.toLowerCase() : each;
  const inside = relative(fold(yield* real(folder)), fold(yield* real(path)));
  return (
    inside === "" || (inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))
  );
});
