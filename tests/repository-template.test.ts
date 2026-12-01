import { execFile } from "node:child_process";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { commandLine } from "../src/sdk/commands.ts";
import { tempFolder } from "./temp-folder.ts";

const run = promisify(execFile);

test("a quark repository's own tools are at the versions Matter's are", async () => {
  // What Matter shares with a quark comes with its kit, at Matter's versions;
  // the template names only the tools the kit doesn't carry, and a copied
  // file can't take their versions from Matter's package.json.
  const read = async (file: string) => JSON.parse(await readFile(resolve(file), "utf8"));
  const matter = await read("package.json");
  const repository = await read("templates/quark-repository/package.json");
  const tools = { ...repository.dependencies, ...repository.devDependencies };
  expect(Object.keys(tools).length).toBeGreaterThan(0);
  for (const [name, version] of Object.entries(tools))
    expect({ name, version }).toEqual({
      name,
      version: matter.dependencies[name] ?? matter.devDependencies[name],
    });
});

/** A quark repository as its template lints it: its biome.json, with the
 * kit's lint plugins where an installed kit has them. They are copied, not
 * linked: on Windows, Biome can't read a plugin through pnpm's junctions.
 * Each file Biome names at the start of a line reads with `/`, as on Windows
 * it names `ui\form.tsx`. */
async function linted(files: Record<string, string>) {
  const repository = await tempFolder("template");
  await cp(resolve("templates/quark-repository/biome.json"), join(repository, "biome.json"));
  await cp(resolve("src/sdk/lint"), join(repository, "node_modules/@matter/sdk/lint"), {
    recursive: true,
  });
  await mkdir(join(repository, "ui"));
  for (const [name, text] of Object.entries(files))
    await writeFile(join(repository, "ui", name), text);
  const [file, args, options] = commandLine(resolve("node_modules/.bin/biome"), [
    "lint",
    "--error-on-warnings",
    ...Object.keys(files).map((name) => `ui/${name}`),
  ]);
  return run(file, args, { ...options, cwd: repository }).then(
    () => "clean",
    (error: { stdout?: string; stderr?: string }) =>
      `${error.stdout ?? ""}${error.stderr ?? ""}`.replace(/^[^\s:]+(?=:\d+:\d+ )/gm, (path) =>
        path.replaceAll("\\", "/"),
      ),
  );
}

test("a quark repository's lint takes each of Matter's form controls inside a label, as Matter's own does", async () => {
  const own = JSON.parse(await readFile(resolve("biome.json"), "utf8"));
  const controls: string[] = own.linter.rules.a11y.noLabelWithoutControl.options.inputComponents;
  const labelled = controls.map((control) => `<label>${control}<${control} /></label>`);
  expect(
    await linted({
      "form.tsx": `import { ${controls.join(", ")} } from "@matter/ui";\nexport const Form = () => <>${labelled.join("")}</>;\n`,
    }),
  ).toBe("clean");
});

test("a quark repository's lint checks hooks as Matter's own does: it fails one called conditionally or that leaves out what it reads, and lets an extra input by", async () => {
  const react = async (file: string) => {
    const { linter } = JSON.parse(await readFile(resolve(file), "utf8"));
    return { domains: linter.domains, correctness: linter.rules.correctness };
  };
  expect(await react("templates/quark-repository/biome.json")).toEqual(await react("biome.json"));
  const view = (deps: string) =>
    `import { useEffect } from "react";\nexport function View({ id, revision }: { id: string; revision: number }) {\n  useEffect(() => {\n    document.title = id;\n  }, ${deps});\n  return null;\n}\n`;
  expect(await linted({ "extra.tsx": view("[id, revision]") })).toBe("clean");
  const missing = await linted({ "missing.tsx": view("[]") });
  expect(
    missing.match(/^ui\/missing\.tsx:\d+:\d+ lint\/correctness\/useExhaustiveDependencies/gm),
  ).toHaveLength(1);
  const conditional = await linted({
    "conditional.tsx": `import { useState } from "react";\nexport function View({ open }: { open: boolean }) {\n  if (open) useState(0);\n  return null;\n}\n`,
  });
  expect(conditional).toMatch(
    /^ui\/conditional\.tsx:\d+:\d+ lint\/correctness\/useHookAtTopLevel/m,
  );
});
