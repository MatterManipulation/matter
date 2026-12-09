import { realpathSync } from "node:fs";
import { isBuiltin, registerHooks } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { QUARK, type QuarkDefinition } from "../sdk/backend/quark.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { isHostPackage } from "../sdk/host-packages.ts";
import { externals } from "./externals.ts";

export class BackendNotDefined extends matterFailure<BackendNotDefined>()("QUARK_START_FAILED", {
  message: "The quark isn't set up to start.",
  agentGuidance: `The backend must default-export defineQuark(…)`,
}) {}

/** A backend is native ESM: imports, top-level await and import.meta retain Node's semantics. */
export const loadQuark = Effect.fn("Quark.load")(function* (
  entry: string,
  directory: string,
  alsoFrom?: string,
) {
  const scope = yield* Scope.fork(yield* Effect.scope);
  return yield* Effect.gen(function* () {
    const resolve = yield* Effect.try(() => externals(directory, alsoFrom));
    const url = yield* Effect.try(() => pathToFileURL(realpathSync(entry)).href);
    let resolving = false;
    yield* Effect.acquireRelease(
      Effect.try(() =>
        registerHooks({
          resolve(specifier, context, next) {
            if (resolving) return next(specifier, context);
            resolving = true;
            try {
              if (
                isBuiltin(specifier) ||
                specifier.startsWith(".") ||
                specifier.startsWith("/") ||
                specifier.startsWith("file:")
              )
                return next(specifier, context);
              const kit = specifier.startsWith("@matter/") || isHostPackage(specifier);
              if (context.parentURL !== url && !kit) return next(specifier, context);
              const found = resolve(specifier, (name, directory) =>
                fileURLToPath(
                  next(name, {
                    ...context,
                    parentURL: pathToFileURL(join(directory, "package.json")).href,
                  }).url,
                ),
              );
              if (found) return { url: pathToFileURL(found).href, shortCircuit: true };
              return next(specifier, context);
            } finally {
              resolving = false;
            }
          },
        }),
      ),
      (hooks) => Effect.sync(() => hooks.deregister()),
    );
    const module = yield* Effect.tryPromise(() => import(url));
    const definition: unknown = module.default;
    if (!definition || typeof definition !== "object" || !(QUARK in definition))
      return yield* new BackendNotDefined();
    return { definition: definition as QuarkDefinition };
  }).pipe(
    Scope.provide(scope),
    Effect.onError(() => Scope.close(scope, Exit.void)),
  );
});
