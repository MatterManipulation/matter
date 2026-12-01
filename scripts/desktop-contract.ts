import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
// TypeScript 7.0's unstable API, pinned exactly in package.json: 7.1 replaces it, so this is rewritten then.
import { isStringLiteralLikeNode } from "typescript/unstable/ast";
import { API } from "typescript/unstable/sync";

/** The wire table, preload mapping and their local payload definitions. Both
 * builds read this graph independently; renderer implementations aren't in it.
 * It follows the relative imports TypeScript reads in each file, type-only
 * ones among them, so a package such as `@matter/ui` stays out. */
export async function desktopContract(root: string) {
  // Every file under src, each read alone: TypeScript resolves no import. It
  // names a file with `/` on Windows too; `resolve` writes it as `join` did.
  const config = join(root, ".matter-desktop-contract.json");
  const api = new API({
    cwd: root,
    fs: {
      readFile: (file) =>
        resolve(file) === config
          ? JSON.stringify({
              compilerOptions: { noResolve: true, noLib: true, types: [], noEmit: true },
              include: ["src"],
            })
          : undefined,
      fileExists: (file) => (resolve(file) === config ? true : undefined),
    },
  });
  const sources = new Map<string, string>();
  try {
    const program = api.updateSnapshot({ openProjects: [config] }).getProject(config)?.program;
    if (!program) throw new Error("TypeScript opened no project for the desktop contract");
    const read = async (file: string): Promise<void> => {
      if (sources.has(file)) return;
      const parsed = program.getSourceFile(file);
      if (!parsed) throw new Error(`${file} is no TypeScript file under src`);
      sources.set(file, (await readFile(file, "utf8")).replaceAll("\r\n", "\n"));
      for (const literal of parsed.imports)
        if (isStringLiteralLikeNode(literal) && literal.text.startsWith("."))
          await read(resolve(dirname(file), literal.text.replace(/\.js$/, ".ts")));
    };
    for (const entry of ["src/contract/channels.ts", "src/shell/preload.ts", "src/sdk/desktop.ts"])
      await read(resolve(root, entry));
  } finally {
    api.close();
  }
  const entries = [...sources].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  const hash = createHash("sha256");
  for (const [file, source] of entries)
    hash.update(JSON.stringify([relative(root, file).split(sep).join("/"), source]));
  return { identity: hash.digest("hex"), inputs: entries.map(([file]) => file) };
}
