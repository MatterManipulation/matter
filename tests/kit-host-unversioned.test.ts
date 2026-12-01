// `@matter/ui/host`, Matter's page's own parts, is unversioned: the kit's
// version follows only the declarations a quark can reach.

import { cp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { kitDeclarations } from "./kit-declarations.ts";
import { tempFolder } from "./temp-folder.ts";

test("a field only the host's declarations hold leaves the kit's version where it was", async () => {
  const root = resolve(".");
  const scratch = await tempFolder("matter-kit-host-");
  try {
    await cp(join(root, "src"), join(scratch, "src"), {
      recursive: true,
      filter: (path) => !path.includes("/dist"),
    });
    for (const file of ["tsconfig.json", "effect-diagnostics.json"])
      await cp(join(root, file), join(scratch, file));
    await symlink(join(root, "node_modules"), join(scratch, "node_modules"), "dir");
    // A field of the window's frame and of the quark's scope, both the host's alone.
    const change = async (file: string, from: string, to: string) => {
      const path = join(scratch, file);
      const text = await readFile(path, "utf8");
      expect(text).toContain(from);
      await writeFile(path, text.replace(from, to));
    };
    await change(
      "src/ui/frame.tsx",
      "export interface WindowFrame {\n",
      "export interface WindowFrame {\n  hostOnlyFlag?: boolean;\n",
    );
    await change(
      "src/ui/scope.tsx",
      "  installation: string;\n",
      "  installation: string;\n  hostOnly?: true;\n",
    );
    for (const [file, type] of [
      ["src/ui/location.tsx", "WindowRoute"],
      ["src/ui/conversation/host.ts", "ConversationHost"],
      ["src/ui/gluons/host.ts", "GluonHost"],
      ["src/ui/web-pages.ts", "WebPagesHost"],
    ] as const)
      await change(
        file,
        `export interface ${type} {\n`,
        `export interface ${type} {\n  hostOnly?: true;\n`,
      );
    expect(kitDeclarations(scratch)).toBe(kitDeclarations(root));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
