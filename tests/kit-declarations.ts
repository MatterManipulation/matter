import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

/** The kit's public entries: what a quark's source imports and its quark.json is read by. */
const ENTRIES = [
  "src/sdk/index.ts",
  "src/sdk/backend.ts",
  "src/sdk/window.ts",
  "src/ui/index.tsx",
  "src/testing/index.ts",
  "src/sdk/build/source-manifest.ts",
];

/**
 * One digest of the kit's public declarations, the same on every platform:
 * the declarations TypeScript emits, comments removed, for the entries and
 * every file their declarations import, by path, and the versions of the
 * packages they name. A change to how the kit is built, its docs or code
 * behind those declarations leaves it as it was.
 */
export function kitDeclarations(root: string): string {
  // Inside the checkout, where the types its tsconfig.json names resolve.
  const artifacts = join(root, "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const out = mkdtempSync(join(artifacts, "kit-declarations-"));
  /** Each emitted declaration by the source it came from, relative to `root`. */
  const emitted = new Map<string, string>();
  try {
    const config = join(out, "tsconfig.json");
    writeFileSync(
      config,
      JSON.stringify({
        extends: join(root, "tsconfig.json"),
        compilerOptions: {
          noEmit: false,
          declaration: true,
          emitDeclarationOnly: true,
          removeComments: true,
          declarationMap: false,
          sourceMap: false,
          incremental: false,
          outDir: join(out, "types"),
          rootDir: root,
        },
        files: ENTRIES.map((entry) => join(root, entry)),
        include: [],
      }),
    );
    const typescript = join(root, "node_modules", "typescript");
    const { bin } = JSON.parse(readFileSync(join(typescript, "package.json"), "utf8"));
    execFileSync(process.execPath, [join(typescript, bin.tsc), "-p", config], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    const types = join(out, "types");
    for (const file of readdirSync(types, { recursive: true, encoding: "utf8" }))
      if (file.endsWith(".d.ts"))
        emitted.set(
          file
            .replace(/\.d\.ts$/, "")
            .split(sep)
            .join("/"),
          readFileSync(join(types, file), "utf8").replaceAll("\r\n", "\n"),
        );
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
  const key = (path: string) =>
    relative(root, path)
      .replace(/\.tsx?$/, "")
      .split(sep)
      .join("/");
  const reached = new Set<string>();
  const visit = (source: string) => {
    if (reached.has(source)) return;
    const text = emitted.get(source);
    if (text === undefined) throw new Error(`No declarations were emitted for ${source}`);
    reached.add(source);
    for (const [, specifier] of text.matchAll(/(?:from |import\()"(\.[^"]+)"/g)) {
      const base = resolve(root, dirname(source), specifier as string).replace(/\.js$/, "");
      const file = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find(
        (candidate) => /\.tsx?$/.test(candidate) && existsSync(candidate),
      );
      if (file) visit(key(file));
    }
  };
  for (const entry of ENTRIES) visit(key(join(root, entry)));
  const hash = createHash("sha256");
  for (const source of [...reached].sort()) hash.update(`${source}\0${emitted.get(source)}\0`);
  // The packages those declarations name, by version, with their types
  // package where they have one: their types are part of the kit's. Node's
  // types are named by no import, and public types such as `Command` expose
  // its streams. What those packages' own types reach in turn (csstype under
  // React's) isn't followed: an upgrade there that changes the kit's types
  // goes unseen.
  const named = new Set<string>(["@types/node"]);
  for (const source of reached)
    for (const [, specifier] of (emitted.get(source) ?? "").matchAll(
      /(?:from |import\()"([^".][^"]*)"/g,
    )) {
      const parts = (specifier as string).split("/");
      const name = parts.slice(0, parts[0]?.startsWith("@") ? 2 : 1).join("/");
      if (name.startsWith("@matter/") || name.startsWith("node:")) continue;
      named.add(name);
      const types = `@types/${name.replace(/^@/, "").replace("/", "__")}`;
      if (existsSync(join(root, "node_modules", types, "package.json"))) named.add(types);
    }
  for (const name of [...named].sort())
    hash.update(
      `${name}@${JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8")).version}\0`,
    );
  return hash.digest("hex");
}
