import { readdir, readFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { build, type Plugin } from "esbuild";
import { expect, test } from "vitest";

/** The TypeScript files directly in `folder`, by the `/` paths esbuild's metafile names them. */
const filesIn = async (folder: string) =>
  (await readdir(folder)).filter((file) => file.endsWith(".ts")).map((file) => `${folder}/${file}`);

/** The TypeScript files in `folder` and every folder in it. */
const filesUnder = async (folder: string) =>
  (await readdir(folder, { recursive: true, encoding: "utf8" }))
    .filter((file) => file.endsWith(".ts"))
    .map((file) => join(folder, file).split("\\").join("/"));

/** Type-only imports kept as edges. esbuild drops them, so each `import
 * type … from` and `export type … from` becomes a bare import of its module,
 * an import whose names are all `type` is kept bare as TypeScript's
 * `verbatimModuleSyntax` keeps it, and inline type queries (`import("…").T`
 * or `typeof import("…")`) become bare imports as well. */
const typeImports: Plugin = {
  name: "type-imports",
  setup(probe) {
    probe.onLoad({ filter: /\.tsx?$/ }, async ({ path }) => {
      const source = await readFile(path, "utf8");
      const inline = [...source.matchAll(/\bimport\(\s*(["'][^"']+["'])\s*\)/g)].map(
        (match) => `import ${match[1]};`,
      );
      const contents =
        source.replace(
          /^(?:import|export) type\b[^;]*?\bfrom\s+(["'][^"']+["']);?/gms,
          "import $1;",
        ) + (inline.length ? `\n${inline.join("\n")}\n` : "");
      return { contents, loader: path.endsWith(".tsx") ? "tsx" : "ts" };
    });
  },
};

/** Every file `entryPoints` reach through their imports, type-only ones
 * aside unless `types`, and each file that imports Electron, by whatever path. */
async function electronIn(entryPoints: string[], { types = false } = {}) {
  const { metafile } = await build({
    entryPoints,
    outdir: "probe",
    format: "esm",
    platform: "node",
    bundle: true,
    packages: "external",
    write: false,
    metafile: true,
    logLevel: "silent",
    ...(types && {
      plugins: [typeImports],
      tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
    }),
  });
  const reached = Object.keys(metafile.inputs);
  const importing: string[] = [];
  for (const file of reached) {
    const { imports } = metafile.inputs[file] ?? { imports: [] };
    // A type-only import of Electron's types reaches no code, but ties the file to Electron all the same.
    const source = await readFile(file, "utf8");
    if (
      imports.some(({ path }) => path === "electron" || path.startsWith("electron/")) ||
      /from\s+["']electron(\/[^"']*)?["']/.test(source)
    )
      importing.push(file);
  }
  return { entryPoints, reached, importing };
}

test("the wire's contract and the door import no Electron, nor does anything they import", async () => {
  const { entryPoints, reached, importing } = await electronIn([
    ...(await filesIn("src/contract")),
    ...(await filesIn("src/door")),
  ]);
  // The probe reads what it means to: the table, the frames, the door and its socket.
  expect(entryPoints).toEqual(
    expect.arrayContaining([
      "src/contract/channels.ts",
      "src/door/dispatch.ts",
      "src/door/socket.ts",
    ]),
  );
  expect(reached.length).toBeGreaterThan(entryPoints.length);
  expect(importing).toEqual([]);
});

test("the wire's contract reaches nothing of the server's or the shell's, type imports included", async () => {
  const { reached } = await electronIn(await filesIn("src/contract"), { types: true });
  expect(reached).toContain("src/contract/desk.ts");
  expect(
    reached.filter((file) => file.startsWith("src/server/") || file.startsWith("src/shell/")),
  ).toEqual([]);
});

/** What the shell reads beside its own folder, the contract and the SDK,
 * which hold no service and no state of the server's: the loader and
 * Matter's update as boot takes it, the home's path and format, which boot
 * checks before any graph, where the recordings of windows go, and generic
 * parts, the process groups the server's process leads among them, and the
 * command key tapped twice, which main hears in a web page (`web-guest.ts`). */
const SHELL_READS = [
  "src/updates/loader.ts",
  "src/updates/choose.ts",
  "src/updates/eligible.ts",
  "src/updates/start-watch.ts",
  "src/updates/manifest.ts",
  "src/updates/release-keys.ts",
  "src/signatures.ts",
  "src/updates/installer.ts",
  "src/updates/app-files.ts",
  "src/updates/app-folder.ts",
  "src/updates/disk.ts",
  "src/updates/pick.ts",
  "src/updates/site.ts",
  "src/home/home-path.ts",
  "src/home/home-format.ts",
  "src/home/migrating.ts",
  "src/home/file.ts",
  "src/home/matter-log-line.ts",
  "src/home/window-recordings.ts",
  "src/renderer/title-row.ts",
  "src/renderer/window-layout.ts",
  "src/renderer/window-styles.ts",
  "src/renderer/command-key.ts",
  "src/renderer/double-tap.ts",
  "src/job-objects.ts",
  "src/process-group.ts",
  "src/proc-stat.ts",
  "src/rosetta.ts",
  "src/process-exit.ts",
  "src/platforms.ts",
  "src/listeners.ts",
  "src/file-step.ts",
  "src/without-key.ts",
];
/** Every file the shell's roots reach, type imports included, past the
 * contract and the SDK (theirs to keep), each edge that reaches a file the
 * shell may not, as `importer -> imported`. */
async function shellReach(roots: string[]) {
  const { metafile } = await build({
    entryPoints: roots,
    outdir: "probe",
    format: "esm",
    platform: "node",
    bundle: true,
    packages: "external",
    write: false,
    metafile: true,
    logLevel: "silent",
    plugins: [typeImports],
    tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
  });
  const outside = (path: string) => path.startsWith("src/contract/") || path.startsWith("src/sdk/");
  const allowed = (path: string) =>
    outside(path) || path.startsWith("src/shell/") || SHELL_READS.includes(path);
  const reached = new Set<string>();
  const refused: string[] = [];
  const queue = [...roots];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (reached.has(file)) continue;
    reached.add(file);
    if (outside(file)) continue;
    for (const { path } of metafile.inputs[file]?.imports ?? []) {
      if (!metafile.inputs[path]) continue;
      if (!allowed(path)) refused.push(`${file} -> ${path}`);
      queue.push(path);
    }
  }
  return { reached, refused };
}

test("the shell reaches nothing of the server's but the contract and what it reads, type imports included", async () => {
  const shell = await filesUnder("src/shell");
  const { reached, refused } = await shellReach(shell);
  expect(shell).toEqual(expect.arrayContaining(["src/shell/main.ts", "src/shell/boot.ts"]));
  expect(reached).toContain("src/contract/page-files.ts");
  expect(refused).toEqual([]);
  // A server file the shell reached fails it, though it holds no service.
  for (const server of ["src/server/door-handlers.ts", "src/server/served-routes.ts"])
    expect((await shellReach([...shell, server])).refused.join("\n")).toContain(server);
});

test("the server reaches no Electron and no file of the shell's, type imports included", async () => {
  const server = await filesUnder("src/server");
  const { reached, importing } = await electronIn(server, { types: true });
  expect(server).toEqual(
    expect.arrayContaining(["src/server/server-process.ts", "src/server/agent/process.ts"]),
  );
  expect(reached.length).toBeGreaterThan(server.length);
  expect(importing).toEqual([]);
  expect(reached.filter((file) => file.startsWith("src/shell/"))).toEqual([]);
  // The probe follows a type-only import: the window's requests name the server's half only as a type.
  const typed = await electronIn(["src/server/dictation-handlers.ts"], { types: true });
  expect(typed.reached).toContain("src/server/dictation.ts");
});

/** What `src/home/` may reach beside its own folder and `src/sdk/`: the
 * contract files it shares with layers above it, the kit's one type of a
 * window's place (a file of types alone), and the root-level process,
 * listener and file helpers it already uses. */
const HOME_READS = [
  "src/contract/computer-agents.ts",
  "src/contract/computer-agents-schema.ts",
  "src/contract/computers.ts",
  "src/contract/look.ts",
  "src/contract/quark-identity.ts",
  "src/contract/queued-entries.ts",
  "src/contract/secrets.ts",
  "src/contract/synced-items.ts",
  "src/contract/window-area.ts",
  "src/file-step.ts",
  "src/job-objects.ts",
  "src/listeners.ts",
  "src/owned-process.ts",
  "src/proc-stat.ts",
  "src/process-exit.ts",
  "src/process-group.ts",
  "src/rosetta.ts",
  "src/ui/window-location.ts",
];

/** Every file `roots` reach transitively, type imports and inline type queries
 * included, and each edge reaching outside `src/home/`, `src/sdk/` and
 * `HOME_READS`, as `importer -> imported`. */
async function homeReach(roots: string[]) {
  const { metafile } = await build({
    entryPoints: roots,
    outdir: "probe",
    format: "esm",
    platform: "node",
    bundle: true,
    packages: "external",
    write: false,
    metafile: true,
    logLevel: "silent",
    plugins: [typeImports],
    tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
  });
  const allowed = (path: string) =>
    path.startsWith("src/home/") || path.startsWith("src/sdk/") || HOME_READS.includes(path);
  const reached = new Set<string>();
  const refused: string[] = [];
  const queue = [...roots];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (reached.has(file)) continue;
    reached.add(file);
    for (const { path } of metafile.inputs[file]?.imports ?? []) {
      if (!metafile.inputs[path]) continue;
      if (!allowed(path)) {
        refused.push(`${file} -> ${path}`);
        continue;
      }
      queue.push(path);
    }
  }
  return { reached, refused };
}

test("src/home/ reaches only itself, src/sdk/, and HOME_READS, type imports and inline type queries included", async () => {
  const home = await filesUnder("src/home");
  expect(home).toEqual(expect.arrayContaining(["src/home/home-format.ts", "src/home/services.ts"]));
  const { reached, refused } = await homeReach(home);
  // Proves inline type queries are followed (`src/home/transcript-schema.ts` queries `../sdk/gluons.ts`).
  expect(reached).toContain("src/sdk/gluons.ts");
  expect(refused).toEqual([]);
});

/** Each import of a Node module in what `roots` reach by code a browser runs
 * (type-only imports reach none), as `importer -> module`. Styles, pictures,
 * sounds and Vite's `?` imports are the page bundler's and are left outside. */
async function nodeInBrowser(roots: string[]) {
  const assets: Plugin = {
    name: "assets",
    setup(probe) {
      probe.onResolve({ filter: /\?|\.(css|svg|png|wav|woff2?|md)$/ }, ({ path }) => ({
        path,
        external: true,
      }));
    },
  };
  const { metafile } = await build({
    entryPoints: roots,
    outdir: "probe",
    format: "esm",
    platform: "browser",
    bundle: true,
    packages: "external",
    write: false,
    metafile: true,
    logLevel: "silent",
    plugins: [assets],
  });
  const ofNode = (path: string) =>
    path.startsWith("node:") || builtinModules.includes(path.split("/")[0] ?? "");
  const reached = Object.keys(metafile.inputs);
  const importing = reached.flatMap((file) =>
    (metafile.inputs[file]?.imports ?? [])
      .filter(({ path }) => ofNode(path))
      .map(({ path }) => `${file} -> ${path}`),
  );
  return { reached, importing };
}

test("nothing a browser runs imports a Node module: Matter's page, the kit's window entries, the preload, and the conversation's view the test pages draw from", async () => {
  const { reached, importing } = await nodeInBrowser([
    "src/renderer/main.tsx",
    "src/ui/index.tsx",
    "src/ui/host.tsx",
    "src/sdk/window.ts",
    "src/shell/preload.ts",
    // No page of Matter's takes its code, but every page a layout test builds does (`tests/bridge-fixture.ts`).
    "src/agent/view.ts",
  ]);
  // The probe reads what it means to: the page's own files and what the view imports by value.
  expect(reached).toEqual(
    expect.arrayContaining(["src/renderer/connect.ts", "src/contract/queued-entries.ts"]),
  );
  expect(importing).toEqual([]);
  // A file of the home's that reads the disk fails it, reached by a value import.
  expect((await nodeInBrowser(["src/home/transcript.ts"])).importing.join("\n")).toContain("node:");
});
