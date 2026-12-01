import { execFileSync } from "node:child_process";
import { chmod, cp, mkdir, readFile, realpath, rename, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, expect, test } from "vitest";
import { fillKit } from "../src/sdk/build/fill-kit.ts";
import { KIT_PACKAGES } from "../src/sdk/build/kit-packages.ts";
import { linkKit } from "../src/sdk/build/links.ts";
import { commandLine } from "../src/sdk/commands.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { loadInstalledQuarks } from "./home.ts";
import type { QuarkHost } from "./host-fixture.ts";
import { buildEnvironment, testHost } from "./host-fixture.ts";
import { installerOn } from "./installer-services.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function write(folder: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    const path = join(folder, file);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, text);
  }
}

function lockPackages(folder: string) {
  const [npm, args, options] = commandLine("npm", [
    "install",
    "--package-lock-only",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
  execFileSync(npm, args, { ...options, cwd: folder, stdio: "pipe" });
}

async function fixture() {
  const root = await tempFolder("kit-authority");
  const folder = join(root, "quark");
  await write(folder, {
    "package.json": JSON.stringify({
      type: "module",
      dependencies: {
        ordinary: "file:vendor/ordinary",
        "@ordinary/scoped": "file:vendor/scoped",
        ajv: "file:vendor/ajv",
      },
    }),
    "vendor/ajv/package.json": JSON.stringify({
      name: "ajv",
      version: "6.0.0",
      type: "module",
      main: "index.js",
      types: "index.d.ts",
    }),
    "vendor/ajv/index.js": 'export const ownVersion = "ajv-6";',
    "vendor/ajv/index.d.ts": 'export declare const ownVersion: "ajv-6";',
    "vendor/ordinary/package.json": JSON.stringify({
      name: "ordinary",
      version: "7.0.0",
      type: "module",
      main: "index.js",
      types: "index.d.ts",
    }),
    "vendor/ordinary/index.js": 'export const version = "own-7";',
    // A compiled addon marks it native, so it stays out of the bundle.
    "vendor/ordinary/ordinary.node": "",
    "vendor/ordinary/index.d.ts": 'export declare const version: "own-7";',
    "vendor/scoped/package.json": JSON.stringify({
      name: "@ordinary/scoped",
      version: "7.0.0",
      type: "module",
      main: "index.js",
      types: "index.d.ts",
    }),
    "vendor/scoped/index.js": 'export const value = "current";',
    "vendor/scoped/index.d.ts": 'export declare const value: "current";',
    "quark.json": JSON.stringify({
      id: "kit-check",
      title: "Kit check",
      version: "1.0.0",
      kit: KIT,
      description: "Checks the install kit.",
      window: { width: 400, height: 300 },
    }),
    "src/index.ts": `import { defineQuark, implement } from "@matter/sdk/backend";
import { defineService } from "@matter/sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { read } from "./read.js";
import { version } from "ordinary";
import { ownVersion } from "ajv";
const service = defineService("read", { read: { input: {}, output: Schema.String, tool: { title: "current", description: "Reads." } } });
export default defineQuark({ services: [service], start: Effect.succeed([
  implement(service, { read: () => Effect.succeed("current:" + version + ":" + ownVersion + ":" + read()) }),
]) });`,
    "src/read.ts":
      'import { value } from "@ordinary/scoped"; export function read() { return value; }',
    "ui/views.ts":
      'import { defineViews } from "@matter/sdk/window"; import * as Schema from "effect/Schema"; export const views = defineViews({ main: { title: "current", params: Schema.Struct({}) } });',
    "ui/index.tsx":
      'import { defineUi } from "@matter/sdk/window"; import { ListState } from "@matter/ui"; import { views } from "./views.js"; export default defineUi({ views, components: { main: () => <ListState>current</ListState> } });',
    "node_modules/@matter/sdk/package.json": JSON.stringify({
      name: "@matter/sdk",
      type: "module",
      exports: { ".": "./index.js", "./backend": "./index.js", "./window": "./index.js" },
    }),
    "node_modules/@matter/sdk/index.js": 'throw new Error("STALE_KIT");',
    "node_modules/@matter/sdk/index.d.ts": "export declare const STALE_KIT: unique symbol;",
  });
  lockPackages(folder);
  const home = join(root, "home");
  const installer = installerOn({
    ...buildEnvironment,
    home,
    installed: () => loadInstalledQuarks(home),
  });
  cleanups.push(() => installer.leave());
  return { root, folder, home, installer };
}

test.each(["folder", "linked folder", "linked scope", "git"])(
  "%s installs use Matter's kit in tools, views, backend and UI, preserving ordinary versions",
  async (source) => {
    const w = await fixture();
    if (source === "linked folder") {
      const linked = join(w.root, "linked");
      await symlink(w.folder, linked, process.platform === "win32" ? "junction" : "dir");
      await w.installer.installFolder(linked, { by: "person" });
    } else if (source === "linked scope") {
      await w.installer.installFolder(w.folder, { by: "person" });
      const scope = join(w.folder, "linked-scopes/@ordinary");
      await mkdir(join(scope, ".."), { recursive: true });
      // The same depth preserves npm's relative link inside the moved scope.
      await rename(join(w.folder, "node_modules/@ordinary"), scope);
      await symlink(
        scope,
        join(w.folder, "node_modules/@ordinary"),
        process.platform === "win32" ? "junction" : "dir",
      );
      await w.installer.installFolder(w.folder, { by: "person" });
    } else if (source === "folder") await w.installer.installFolder(w.folder, { by: "person" });
    else {
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          ["-C", w.folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args],
          {
            stdio: "pipe",
          },
        );
      git("init", "-q", "-b", "main");
      git("add", "--force", ".");
      git("commit", "-qm", "Old kit");
      await w.installer.accept((await w.installer.prepare({ url: w.folder })).id);
    }
    const installed = await loadInstalledQuarks(w.home);
    const quark = installed[0];
    expect(quark?.manifest.operations[0]?.title).toBe("current");
    expect(quark?.manifest.views?.main?.title).toBe("current");
    if (!quark) throw new Error("No installed quark");
    expect(await readFile(join(quark.directory, "matter/ui.js"), "utf8")).not.toContain(
      "STALE_KIT",
    );
    const host: QuarkHost = testHost(installed, w.home);
    cleanups.push(() => host.dispose());
    await host.start();
    expect(host.state.quarks[0], host.state.quarks[0]?.error).toMatchObject({ status: "ready" });
    await expect(
      callNow(host, "kit-check", { service: "kit-check.read", member: "read", input: {} }),
    ).resolves.toBe("current:own-7:ajv-6:current");
  },
);

test("an unavailable kit API fails installation, its next step for agents and what failed in its report", async () => {
  const w = await fixture();
  await writeFile(
    join(w.folder, "src/read.ts"),
    'import { removedApi } from "@matter/sdk"; export function read() { return removedApi; }',
  );
  await expect(w.installer.installFolder(w.folder, { by: "person" })).rejects.toMatchObject({
    code: "QUARK_BUILD_FAILED",
    agentGuidance: expect.stringContaining("matter_quark_guide"),
    detail: { report: expect.stringContaining("removedApi") },
  });
  expect(await loadInstalledQuarks(w.home)).toEqual([]);
});

test.each(["package directories", "symlinks"])(
  "folder installs and rebuilds refresh deleted-kit editor links (%s)",
  async (links) => {
    const root = await tempFolder("deleted-kit-links");
    const folder = join(root, "quark");
    const home = join(root, "home");
    const old = join(home, "kit/collected/node_modules");
    const ui = `import { defineUi } from "@matter/sdk/window";
import Markdown from "markdown-components";
import { views } from "./views.js";
export default defineUi({ views, components: { main: () => <Markdown components={{
  p: ({ children }) => <p>{children}</p>,
}} /> } });`;
    await write(folder, {
      "package.json": JSON.stringify({
        type: "module",
        dependencies: { "markdown-components": "1.0.0" },
      }),
      "package-lock.json": JSON.stringify({
        lockfileVersion: 3,
        packages: { "node_modules/markdown-components": { version: "1.0.0" } },
      }),
      "quark.json": JSON.stringify({
        id: "kit-react",
        title: "Kit React",
        version: "1.0.0",
        kit: KIT,
        description: "Checks React component types through ordinary dependencies.",
        window: { width: 400, height: 300 },
      }),
      "ui/index.tsx": ui,
      "ui/views.ts": `import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";
export const views = defineViews({ main: { title: "Main", params: Schema.Struct({}) } });
`,
      "node_modules/markdown-components/package.json": JSON.stringify({
        name: "markdown-components",
        version: "1.0.0",
        type: "module",
        main: "index.js",
        types: "index.d.ts",
      }),
      "node_modules/markdown-components/index.js":
        "export default function Markdown() { return null; }",
      "node_modules/markdown-components/index.d.ts": `import type { ComponentType, ComponentProps, ReactNode } from "react";
export default function Markdown(props: {
  components: { p?: ComponentType<ComponentProps<"p">> };
}): ReactNode;`,
    });
    // Only metadata is needed to make the editor's forwarding directories.
    for (const { name } of KIT_PACKAGES)
      await write(old, {
        [`${name}/package.json`]: await readFile(
          join(buildEnvironment.packages, name, "package.json"),
          "utf8",
        ),
      });
    if (links === "package directories") await Effect.runPromise(linkKit(folder, old));
    else
      for (const { name } of KIT_PACKAGES) {
        const target = join(folder, "node_modules", name);
        await mkdir(dirname(target), { recursive: true });
        await symlink(join(old, name), target, process.platform === "win32" ? "junction" : "dir");
      }
    const retired = join(root, "retired-kit");
    await rename(dirname(old), retired);
    const editorReact = join(
      folder,
      "node_modules/@types/react",
      links === "package directories" ? ".kit" : "",
    );
    await expect(realpath(editorReact)).rejects.toMatchObject({ code: "ENOENT" });
    const installer = installerOn({
      ...buildEnvironment,
      home,
      installed: () => loadInstalledQuarks(home),
    });
    cleanups.push(() => installer.leave());
    expect((await installer.installFolder(folder, { by: "person" })).id).toBe("kit-react");
    const refreshedReact = join(folder, "node_modules/@types/react/.kit");
    const currentReact = await realpath(join(buildEnvironment.packages, "@types/react"));
    expect(await realpath(refreshedReact)).toBe(currentReact);
    // Expire the editor's links again so rebuilding also has to refresh them.
    await rename(retired, dirname(old));
    await Effect.runPromise(linkKit(folder, old));
    await rename(dirname(old), retired);
    await expect(realpath(refreshedReact)).rejects.toMatchObject({ code: "ENOENT" });
    const [installed] = await loadInstalledQuarks(home);
    if (!installed) throw new Error("Nothing installed");
    expect((await installer.rebuild(installed)).id).toBe("kit-react");
    expect(await realpath(refreshedReact)).toBe(currentReact);
    // Contextual props really come from React's types, rather than becoming any.
    await writeFile(
      join(folder, "ui/index.tsx"),
      ui.replace("{ children }", "{ children, absent }"),
    );
    const [rebuilt] = await loadInstalledQuarks(home);
    if (!rebuilt) throw new Error("Nothing rebuilt");
    await expect(installer.rebuild(rebuilt)).rejects.toMatchObject({ code: "QUARK_BUILD_FAILED" });
    expect(await realpath(refreshedReact)).toBe(currentReact);
    await writeFile(join(folder, "package-lock.json"), "{");
    await expect(installer.installFolder(folder, { by: "person" })).rejects.toMatchObject({
      code: "QUARK_BUILD_FAILED",
    });
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "an editor-link refresh that cannot write refuses the build",
  async () => {
    const root = await tempFolder("readonly-kit-links");
    const folder = join(root, "quark");
    const home = join(root, "home");
    await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true });
    await Effect.runPromise(fillKit(folder));
    await Effect.runPromise(linkKit(folder, buildEnvironment.packages));
    const modules = join(folder, "node_modules");
    const sdk = join(modules, "@matter/sdk");
    await Effect.runPromise(
      removeTree(sdk).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
    await symlink(join(root, "collected-kit/sdk"), sdk, "dir");
    const installer = installerOn({
      ...buildEnvironment,
      home,
      installed: () => loadInstalledQuarks(home),
    });
    cleanups.push(() => installer.leave());
    await chmod(modules, 0o555);
    try {
      await expect(installer.installFolder(folder, { by: "person" })).rejects.toMatchObject({
        code: "QUARK_BUILD_FAILED",
        detail: { report: expect.any(String) },
      });
      await expect(
        Effect.runPromise(linkKit(folder, buildEnvironment.packages)),
      ).rejects.toMatchObject({
        code: "KIT_LINK_FAILED",
        detail: { folder },
      });
      await expect(realpath(sdk)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await loadInstalledQuarks(home)).toEqual([]);
    } finally {
      await chmod(modules, 0o755);
    }
  },
);
