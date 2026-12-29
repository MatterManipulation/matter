import { execFile } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { buildVendor } from "../scripts/build-steps.mjs";
import { tempFolder } from "./temp-folder.ts";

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
    import React, { useState } from ${JSON.stringify(pathToFileURL(join(vendor, "react.js")).href)};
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
        reactDom: typeof createRoot,
        // The default a window imports as React holds the names it exports.
        sameReact: typeof useState === "function" && React.useState === useState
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
    sameReact: true,
    reactDom: "function",
  });
});
