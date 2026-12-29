import * as Effect from "effect/Effect";
import { fileCause, removeTree } from "../src/sdk/files.ts";

/** Removes a file, or a folder and all in it; rejects with the disk's own error. */
export const removePath = (path: string) =>
  Effect.runPromise(
    removeTree(path).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
  );
