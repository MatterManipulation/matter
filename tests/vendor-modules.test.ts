import { execFile } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";
import { expect, test } from "vitest";
import { buildVendor } from "../scripts/build-steps.mjs";
import { vendorSource } from "../src/sdk/react-modules.ts";
import { tempFolder } from "./temp-folder.ts";

/** The vendor module for `name` as the shell's build makes it, loaded. */
async function vendored(name: string): Promise<Record<string, unknown>> {
  const folder = await tempFolder(`vendor-${name}`);
  await symlink(resolve("node_modules"), join(folder, "node_modules"), "junction");
  await mkdir(folder, { recursive: true });
  const entry = join(folder, "entry.js");
  await writeFile(entry, vendorSource(name, await import(name)));
  const outfile = join(folder, "out.mjs");
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: "esm",
    logLevel: "silent",
    nodePaths: [resolve("node_modules")],
  });
  return import(pathToFileURL(outfile).href);
}

test("a CommonJS module's names, which only its default holds, still reach a window", async () => {
  const react = await vendored("react");
  expect(typeof react.useState).toBe("function");
  expect(react.default).toHaveProperty("useState", react.useState);
});

test("the vendor modules load with nothing beside them, Effect's entries sharing instructions and atom-react's their registry context", async () => {
  // No node_modules beside them: a page has only what the import map serves,
  // so a module left to be required at run time fails here as it would there.
  const root = await tempFolder("shared-vendor");
  const vendor = join(root, "vendor");
  // What the script below loads, merged as the page's startup chunk is.
  await buildVendor(vendor, [
    "effect/Effect",
    "effect/reactivity/Atom",
    "effect/reactivity/AtomRegistry",
    "@effect/atom-react",
    "@effect/atom-react/RegistryContext",
  ]);
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import * as Effect from ${JSON.stringify(pathToFileURL(join(vendor, "effect/Effect.js")).href)};
    import * as Atom from ${JSON.stringify(pathToFileURL(join(vendor, "effect/reactivity/Atom.js")).href)};
    import * as Registry from ${JSON.stringify(pathToFileURL(join(vendor, "effect/reactivity/AtomRegistry.js")).href)};
    import * as ReactAtoms from ${JSON.stringify(pathToFileURL(join(vendor, "effect-atom-react.js")).href)};
    import { RegistryContext } from ${JSON.stringify(pathToFileURL(join(vendor, "@effect/atom-react/RegistryContext.js")).href)};
    import { createRoot } from ${JSON.stringify(pathToFileURL(join(vendor, "react-dom-client.js")).href)};
    const atom = Atom.make(41);
    const registry = Registry.make();
    try {
      const write = Atom.set(atom, 73);
      const instruction = Effect.map(Effect.succeed(0), x => x);
      Effect.runSync(Effect.provideService(write, Registry.AtomRegistry, registry));
      console.log(JSON.stringify({
        sameInstructions: Object.getPrototypeOf(write) === Object.getPrototypeOf(instruction),
        value: registry.get(atom),
        sameContext: ReactAtoms.RegistryContext === RegistryContext,
        reactDom: typeof createRoot
      }));
    } finally { registry.dispose(); }
  `,
    ],
    { cwd: root },
  );
  expect(JSON.parse(stdout)).toEqual({
    sameInstructions: true,
    value: 73,
    sameContext: true,
    reactDom: "function",
  });
});
