// The one copy of Effect a quark's process runs on, which its quark's
// backend shares (`HOST_PACKAGES`, `src/sdk/host-packages.ts`): a module per
// name in `effect/` beside the quark process, built together so they share
// their code in chunks, and a process loads only the modules it imports and
// the chunks they need. Loading Effect as its hundreds of separate files took
// a quark's start from about 110 ms to 310 and its memory up by about 30 MiB;
// one bundle of every module was evaluated whole. A quark's backend may
// import the modules below, each by its subpath, and no other: the build
// refuses one outside them, which would be a second copy.

import { rm } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import type { BuildOptions, Plugin } from "esbuild";

/** The Effect modules a quark's backend shares with its host. */
export const HOST_EFFECT_MODULES = [
  "Array",
  "BigDecimal",
  "BigInt",
  "Boolean",
  "Brand",
  "Cause",
  "Chunk",
  "Clock",
  "Config",
  "Console",
  "Context",
  "Data",
  "DateTime",
  "Deferred",
  "Duration",
  "Effect",
  "Equal",
  "Exit",
  "Fiber",
  "FiberHandle",
  "FiberMap",
  "FiberSet",
  "Function",
  "Hash",
  "HashMap",
  "HashSet",
  "Iterable",
  "JsonSchema",
  "Layer",
  "Logger",
  "LogLevel",
  "Match",
  "Number",
  "Option",
  "Order",
  "Predicate",
  "PubSub",
  "Queue",
  "Random",
  "RcMap",
  "Record",
  "Redacted",
  "Ref",
  "Result",
  "Schedule",
  "Schema",
  "SchemaAST",
  "SchemaGetter",
  "SchemaIssue",
  "SchemaTransformation",
  "Scope",
  "Semaphore",
  "Sink",
  "Stream",
  "String",
  "Struct",
  "SubscriptionRef",
  "Tuple",
] as const;

/** The channel alone uses RPC, and the run's layer one reference of Metric,
 * which hears each fiber's end (`quark-run.ts`). Exporting whole modules would
 * also retain RPC's HTTP, socket and worker transports, and every metric, in
 * every quark's process. They are external to the process's bundle, so a use
 * missing here still builds: it is undefined in the quark's process, no quark
 * starts, and every test that starts one fails. */
const PROCESS_EFFECT_EXPORTS = {
  Metric: ["FiberRuntimeMetrics"],
  "rpc/Rpc": ["make", "ParseOptions"],
  "rpc/RpcClient": ["make", "Protocol"],
  "rpc/RpcClientError": ["RpcClientError", "RpcClientDefect"],
  "rpc/RpcGroup": ["make"],
  "rpc/RpcServer": ["make", "Protocol"],
} as const;
const PROCESS_EFFECT_MODULES = [...HOST_EFFECT_MODULES, ...Object.keys(PROCESS_EFFECT_EXPORTS)];
const shared = new Set<string>(HOST_EFFECT_MODULES);
const processOwn = new Set<string>(PROCESS_EFFECT_MODULES);

/** Where a shared module's own file is, beside the quark process. */
export const hostEffectFile = (module: string) => `effect/${module}.mjs`;

const moduleIn = (modules: ReadonlySet<string>, specifier: string) => {
  const module = specifier.slice("effect/".length);
  return specifier.startsWith("effect/") && modules.has(module) ? module : undefined;
};

/** Whether `specifier` (`effect/Schema`) names a module a backend shares. */
export const sharedEffect = (specifier: string): string | undefined => moduleIn(shared, specifier);

/** What the quark process's own bundle imports of Effect: each of its
 * modules from the copy beside it, at `from` (the folder its output is in,
 * relative to the quark process's), and any other refused, naming it. */
export const hostEffectImports = (from = "."): Plugin => ({
  name: "host-effect",
  setup(build) {
    build.onResolve({ filter: /^effect(\/.*)?$/ }, ({ path }) => {
      const module = moduleIn(processOwn, path);
      return module
        ? { path: `${from}/${hostEffectFile(module)}`, external: true }
        : {
            errors: [
              {
                text: `${path} isn't one of the Effect modules a quark's process shares: import one of ${PROCESS_EFFECT_MODULES.join(", ")}, each by its subpath`,
              },
            ],
          };
    });
  },
});

/**
 * Builds the shared Effect into `outdir/effect/`: a module per name, which
 * the quark process and its quark's backend import alike, and the chunks
 * they share, minified.
 */
export const buildHostEffect = Effect.fn("Host.buildEffect")(function* <T>(
  build: (options: BuildOptions & { metafile: true }) => Promise<T>,
  outdir: string,
  resolveDir: string,
) {
  // What an earlier build left (its chunks are named by their content).
  yield* Effect.promise(() => rm(join(outdir, "effect"), { recursive: true, force: true }));
  return yield* Effect.promise(() =>
    build({
      entryPoints: Object.fromEntries(
        PROCESS_EFFECT_MODULES.map((module) => [module, `matter-effect:${module}`]),
      ),
      plugins: [
        {
          name: "effect-entries",
          setup(entries) {
            entries.onResolve({ filter: /^matter-effect:/ }, ({ path }) => ({
              path: path.slice("matter-effect:".length),
              namespace: "effect-entry",
            }));
            entries.onLoad({ filter: /.*/, namespace: "effect-entry" }, ({ path }) => {
              const names = PROCESS_EFFECT_EXPORTS[path as keyof typeof PROCESS_EFFECT_EXPORTS];
              return {
                contents: `export ${names ? `{ ${names.join(", ")} }` : "*"} from "effect/${path}";`,
                resolveDir,
                loader: "js",
              };
            });
          },
        },
      ],
      outdir: join(outdir, "effect"),
      outExtension: { ".js": ".mjs" },
      chunkNames: "chunks/[hash]",
      bundle: true,
      splitting: true,
      minify: true,
      format: "esm",
      platform: "node",
      metafile: true,
      logLevel: "silent",
    }),
  );
});
