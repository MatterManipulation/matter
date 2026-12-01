import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { QUARK_FILE } from "../sdk/build/source-manifest.ts";
import { diskFailed } from "./failures.ts";

/**
 * The package compatibility epoch. Bump it in the commit that makes a quark
 * package built before insufficient: one that no longer runs correctly on
 * this Matter, or that lacks output Matter or an agent now needs. Every
 * installed quark is then built again after the update. A change old packages
 * do fine without leaves it alone; a quark gets that at its next install.
 */
// 14: Antigravity is a fifth engine. A package built before bundles the
// kit's list of four and refuses the fifth in its own answers: Code's and
// Projects' engine choices fail.
export const PACKAGE_EPOCH = 14;

/** What a package this Matter builds records as `runtime`, and what Matter
 * builds again when it differs: the epoch, and what packages share with
 * Matter at run time as its build resolved them (`scripts/package-runtime.ts`). */
export const packageRuntime = () => `${PACKAGE_EPOCH} ${__MATTER_RUNTIME__}`;

/** Records `runtime` in the quark.json of the built package in `directory`. */
export const recordRuntime = Effect.fn("recordRuntime")(function* (
  directory: string,
  runtime = packageRuntime(),
) {
  const file = join(directory, QUARK_FILE);
  const text = yield* Effect.tryPromise({ try: () => readFile(file, "utf8"), catch: diskFailed });
  // Keep the native JSON report and the existing serialized bytes.
  // @effect-diagnostics-next-line globalJsonInEffect:off
  const manifest = yield* Effect.try({ try: () => JSON.parse(text), catch: diskFailed });
  // Keep the native JSON report and the existing serialized bytes.
  yield* Effect.tryPromise({
    // @effect-diagnostics-next-line globalJsonInEffect:off
    try: () => writeFile(file, `${JSON.stringify({ ...manifest, runtime }, null, 2)}\n`),
    catch: diskFailed,
  });
});
