import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { expect, test } from "vitest";
import { loadQuark } from "../src/quark-host/quark-loader.ts";
import { tempFolder } from "./temp-folder.ts";

test.each(["scope closes", "load fails"])(
  "the backend resolver hook leaves when its %s",
  async (ending) => {
    const root = await tempFolder("loader-hooks");
    const entry = join(root, "backend.mjs");
    const pkg = join(root, "node_modules/effect");
    await mkdir(pkg, { recursive: true });
    await writeFile(
      join(pkg, "package.json"),
      JSON.stringify({
        name: "effect",
        exports: { "./Effect": "./own.cjs", "./Cause": "./own.cjs" },
      }),
    );
    await writeFile(join(pkg, "own.cjs"), 'module.exports = "the package copy";');
    await writeFile(
      entry,
      ending === "load fails"
        ? "export default {};"
        : 'export default { [Symbol.for("matter.quark")]: true };',
    );
    const require = createRequire(entry);
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scope = yield* Scope.fork(yield* Effect.scope);
          const loaded = yield* loadQuark(entry, root).pipe(Scope.provide(scope), Effect.exit);
          if (ending === "scope closes") {
            expect(Exit.isSuccess(loaded)).toBe(true);
            // While loaded, the host supplies Effect instead of the package copy.
            expect(typeof require("effect/Effect").succeed).toBe("function");
            yield* Scope.close(scope, Exit.void);
          } else expect(Exit.isFailure(loaded)).toBe(true);
          // This different subpath was never resolved while the hook was active.
          // Node alone serves the package's copy; a leaked hook still overrides it.
          expect(require("effect/Cause")).toBe("the package copy");
        }),
      ),
    );
  },
);
