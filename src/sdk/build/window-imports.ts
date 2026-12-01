import { builtinModules, isBuiltin } from "node:module";
import { isAbsolute, relative, resolve } from "node:path";
import * as Schema from "effect/Schema";
import type { Metafile, Plugin } from "esbuild";
import { matterFailure } from "../coded-error.ts";
import { portable } from "../files.ts";
import { isShared, sharedFilter } from "../react-modules.ts";

/** `chain`: the imports that reached it, from the entry's input. */
class WindowHostImport extends matterFailure<WindowHostImport>()("QUARK_WINDOW_HOST_IMPORT", {
  fields: { chain: Schema.Array(Schema.String) },
  message: "The quark's window uses parts reserved for Matter.",
  guidance: "Ask your agent to fix the quark, then try again.",
  agentGuidance: ({ chain }) =>
    `Import from @matter/ui: useSidebar() says whether each side is put away and lets the sidebar say it picked, and useAgentConversation(key) reads one of the quark's agents' conversations. @matter/ui/host is for a quark's tests, to give a view what Matter's window gives it.\nA window imports Matter's page's parts: ${chain.join(" → ")}`,
}) {}
class WindowNodeImport extends matterFailure<WindowNodeImport>()("QUARK_WINDOW_NODE_IMPORT", {
  fields: { chain: Schema.Array(Schema.String) },
  message: "The quark's window uses code that runs only in the background.",
  guidance: "Ask your agent to fix the quark, then try again.",
  agentGuidance: ({ chain }) =>
    `Keep Node work in the backend; shared window modules import @matter/sdk.\nA window imports Node code: ${chain.join(" → ")}`,
}) {}
type WindowImportRefusal = WindowHostImport | WindowNodeImport;

const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
/** What may name one of Node's own modules, for isBuiltin to decide. */
const NODE_NAME = new RegExp(`^(?:node:|(?:${builtinModules.map(escaped).join("|")})(?:/|$))`);

/** The namespace of the modules `sharedRequires` makes, one per shared module required. */
const SHARED_NAMESPACE = "matter-shared";

/** A window's CommonJS dependency that requires a module Matter shares, as
 * use-sync-external-store requires react under zustand, gets the one the
 * window's import map serves: the require reaches a module that re-exports it
 * and imports it like any other, where the bundle's own require would throw in
 * the browser. Its default is undefined where the shared module has none. */
export const sharedRequires: Plugin = {
  name: "shared-requires",
  setup(builder) {
    builder.onResolve({ filter: sharedFilter }, (args) =>
      isShared(args.path) && args.kind === "require-call"
        ? { path: args.path, namespace: SHARED_NAMESPACE }
        : undefined,
    );
    builder.onLoad({ filter: /.*/, namespace: SHARED_NAMESPACE }, (args) => {
      const name = JSON.stringify(args.path);
      return {
        contents: `import * as shared from ${name}; export * from ${name}; export default shared.default;`,
      };
    });
  },
};

/**
 * Keeps out of a window's bundle each import of Node's own modules that
 * esbuild's browser rules can't serve (no package or `browser` field does),
 * for `refusal` to name once the bundle is made, from its metafile: those are
 * the only Node modules the bundle keeps out. Only imports named as Node's
 * modules are resolved here: resolving every import from a plugin reads the
 * disk again for each one.
 */
/** Matter's page's parts (`src/ui/host.tsx`), unversioned. */
const HOST_ENTRY = "@matter/ui/host";
/** A file of the quark's own, as `name` gives it: in its folder, not a package's. */
const ownFile = (named: string) =>
  !isAbsolute(named) && !/^[\w-]+:/.test(named) && !named.split("/").includes("node_modules");

export function nodeImports(directory: string) {
  const resolving = {};
  const plugin: Plugin = {
    name: "node-imports",
    setup(builder) {
      builder.onResolve({ filter: NODE_NAME }, async (args) => {
        if (args.pluginData === resolving || !isBuiltin(args.path)) return;
        const { errors } = await builder.resolve(args.path, {
          importer: args.importer,
          resolveDir: args.resolveDir,
          namespace: args.namespace,
          kind: args.kind,
          pluginData: resolving,
        });
        return errors.length ? { path: args.path, external: true } : undefined;
      });
    },
  };
  /** How a chain names a module: a file by its path in the quark's folder (or
   * whole, outside it); a module of another namespace (`<namespace>:<path>`)
   * as esbuild names it. `cwd` is what the metafile's paths are relative to. */
  const name = (key: string, cwd: string) => {
    if (/^[\w-]+:/.test(key) && !isAbsolute(key)) return key;
    const file = resolve(cwd, key);
    const path = relative(directory, file);
    return portable(path.startsWith("..") || isAbsolute(path) ? file : path);
  };
  /** The Node import kept out nearest the entry, named by the chain of imports
   * that reached it, from the entry's input. */
  const refusal = (metafile: Metafile, cwd: string): WindowImportRefusal | undefined => {
    const entries = Object.values(metafile.outputs).flatMap(({ entryPoint }) =>
      entryPoint === undefined ? [] : [entryPoint],
    );
    // Each input's importer nearest an entry, breadth first; an entry has none.
    const importers = new Map<string, string | undefined>(entries.map((key) => [key, undefined]));
    const queue = [...entries];
    const chainTo = (key: string, path: string) => {
      const chain = [path];
      for (let at: string | undefined = key; at !== undefined; at = importers.get(at))
        chain.unshift(name(at, cwd));
      return chain;
    };
    for (const key of queue)
      for (const imported of metafile.inputs[key]?.imports ?? []) {
        // Matter's page's parts, which only the kit's own window code and a
        // quark's tests reach: a quark's window reads them through the kit.
        // A require reaches it through the shared modules' shim, one for every
        // file that requires it: the quark's own, if any of them is.
        const from = key.startsWith(`${SHARED_NAMESPACE}:`)
          ? Object.keys(metafile.inputs).find(
              (input) =>
                ownFile(name(input, cwd)) &&
                metafile.inputs[input]?.imports.some((each) => each.path === key),
            )
          : key;
        if (
          imported.external &&
          imported.path === HOST_ENTRY &&
          from !== undefined &&
          ownFile(name(from, cwd))
        ) {
          const chain = chainTo(from, imported.path);
          return new WindowHostImport({ chain });
        }
        if (imported.external) {
          if (!isBuiltin(imported.path)) continue;
          const chain = chainTo(key, imported.path);
          return new WindowNodeImport({ chain });
        }
        if (!importers.has(imported.path)) {
          importers.set(imported.path, key);
          queue.push(imported.path);
        }
      }
    return undefined;
  };
  return { plugin, refusal };
}
