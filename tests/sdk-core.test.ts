import { execFile } from "node:child_process";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { linkKit } from "../src/sdk/build/links.ts";
import { parseManifest } from "../src/sdk/build/manifest.ts";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import { testHost } from "./host-fixture.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

async function source() {
  const root = await tempFolder("sdk-core");
  const directory = join(root, "source");
  await mkdir(join(directory, "src"), { recursive: true });
  await Effect.runPromise(linkKit(directory, resolve("node_modules")));
  await writeFile(
    join(directory, "quark.json"),
    JSON.stringify({
      id: "esm-probe",
      title: "ESM probe",
      description: "Exercises the backend contract.",
      version: "1.0.0",
      kit: "2026.11.29.21",
    }),
  );
  return { root, directory, output: join(root, "package") };
}

test("the build reads declarations without starting the Effect; native ESM imports run in the installed quark", async () => {
  const { root, directory, output } = await source();
  const started = join(root, "started");
  await writeFile(join(directory, "src/value.ts"), "export const answer = 73;");
  await writeFile(
    join(directory, "src/index.ts"),
    `import { defineQuark, implement } from "@matter/sdk/backend";
import { defineService } from "@matter/sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { writeFileSync } from "node:fs";
const service = defineService("workspace", { read: { input: {}, output: Schema.Struct({ answer: Schema.Finite, file: Schema.String }) } });
const value = await import("./value.js");
const { basename } = await import("node:path");
export default defineQuark({ services: [service], start: Effect.sync(() => {
  writeFileSync(${JSON.stringify(started)}, "started");
  return [implement(service, { read: () => Effect.succeed({ answer: value.answer, file: basename(import.meta.url) }) })];
}) });`,
  );
  const built = await Effect.runPromise(buildQuarkPackage({ directory, output }));
  expect(built.manifest.services?.["esm-probe.workspace"]?.read).toBeDefined();
  await expect(readFile(started, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  const home = join(root, "home");
  await installQuark(home, output, { source: { kind: "folder", path: directory } });
  const host = testHost(await loadInstalledQuarks(home), home);
  try {
    await host.start();
    expect(host.state.quarks[0]?.status, host.state.quarks[0]?.error).toBe("ready");
    await expect(
      callNow(host, "esm-probe", { service: "esm-probe.workspace", member: "read", input: {} }),
    ).resolves.toEqual({ answer: 73, file: "backend.mjs" });
    expect(await readFile(started, "utf8")).toBe("started");
  } finally {
    await host.dispose();
  }
});

test("the build refuses a setting a quark declares that defineQuark doesn't list, and takes one it lists", async () => {
  const { directory, output } = await source();
  const backend = (listed: string) =>
    writeFile(
      join(directory, "src/index.ts"),
      `import { defineQuark } from "@matter/sdk/backend";
import { defineSettings, Setting } from "@matter/sdk";
import * as Effect from "effect/Effect";
const shown = defineSettings({
  currency: Setting.select({ title: "Currency", help: "The amounts' currency.", default: "USD", options: [{ value: "USD", label: "USD" }, { value: "EUR", label: "EUR" }] }),
});
const kept = defineSettings({
  compact: Setting.toggle({ title: "Compact", help: "Fewer lines.", default: false }),
});
export default defineQuark({ services: [], ${listed} start: Effect.succeed([]) });`,
    );
  await backend("settings: kept,");
  await expect(Effect.runPromise(buildQuarkPackage({ directory, output }))).rejects.toMatchObject({
    message: expect.stringContaining(
      `esm-probe: the setting "currency" is declared but not one of defineQuark's settings: add it to defineQuark({ settings })`,
    ),
  });
  await backend("settings: { ...shown, ...kept },");
  const built = await Effect.runPromise(buildQuarkPackage({ directory, output }));
  expect(built.manifest.settingRows?.map((row) => row.key)).toEqual(["currency", "compact"]);
});

test("a quark cannot import a private SDK subpath", async () => {
  const { directory, output } = await source();
  await writeFile(
    join(directory, "src/index.ts"),
    `import type * as privateApi from "@matter/sdk/errors";
import { defineQuark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
export default defineQuark({ services: [], start: Effect.succeed([]) });`,
  );
  await expect(Effect.runPromise(buildQuarkPackage({ directory, output }))).rejects.toMatchObject({
    code: "QUARK_BUILD_FAILED",
    detail: { report: expect.stringContaining("@matter/sdk/errors") },
  });
});

test("a window's Node import failure names the chain through the quark's shared module", async () => {
  const { directory, output } = await source();
  await mkdir(join(directory, "ui"));
  await writeFile(
    join(directory, "ui/index.tsx"),
    'import { read } from "../src/shared.ts"; console.log(read);',
  );
  await writeFile(
    join(directory, "src/shared.ts"),
    'export { readFile as read } from "node:fs/promises";',
  );
  await expect(Effect.runPromise(buildQuarkPackage({ directory, output }))).rejects.toMatchObject({
    code: "QUARK_WINDOW_NODE_IMPORT",
    detail: { chain: ["ui/index.tsx", "src/shared.ts", "node:fs/promises"] },
  });
});

test("a window's CommonJS dependency that requires React gets the React Matter shares", async () => {
  const { root, directory, output } = await source();
  await mkdir(join(directory, "ui"));
  // As use-sync-external-store requires react under zustand: by name, and through
  // the default interop compiled CommonJS uses.
  const library = join(directory, "node_modules", "hooks-library");
  await mkdir(library, { recursive: true });
  await writeFile(join(library, "package.json"), JSON.stringify({ name: "hooks-library" }));
  await writeFile(
    join(library, "index.d.ts"),
    "export const named: unknown;\nexport const byDefault: unknown;",
  );
  await writeFile(
    join(library, "index.js"),
    `const React = require("react");
const interop = (module) => (module && module.__esModule ? module : { default: module });
exports.named = React.useState;
exports.byDefault = interop(require("react")).default.useState;`,
  );
  await writeFile(
    join(directory, "ui/index.tsx"),
    'export { named, byDefault } from "hooks-library";',
  );
  await Effect.runPromise(buildQuarkPackage({ directory, output }));
  // The window's import map serves Matter's React; Node's resolution of it stands in.
  await mkdir(join(root, "node_modules"));
  await symlink(resolve("node_modules/react"), join(root, "node_modules/react"), "junction");
  // The same React the window's own code imports, not a copy of it.
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'const ui=await import(process.argv[1]); const react=await import("react"); console.log(JSON.stringify({named:ui.named===react.useState,byDefault:ui.byDefault===react.useState}));',
      pathToFileURL(join(output, QUARK_PACKAGE.renderer)).href,
    ],
    { cwd: root },
  );
  expect(JSON.parse(stdout)).toEqual({ named: true, byDefault: true });
});

test("a window keeps Effect subpaths and atom-react on the shared modules", async () => {
  const { root, directory, output } = await source();
  await mkdir(join(directory, "ui"));
  await writeFile(
    join(directory, "ui/index.tsx"),
    `
    export { succeed } from "effect/Effect";
    export { make } from "effect/reactivity/Atom";
    export { RegistryContext as rootContext } from "@effect/atom-react";
    export { RegistryContext as subpathContext } from "@effect/atom-react/RegistryContext";
  `,
  );
  await Effect.runPromise(buildQuarkPackage({ directory, output }));
  await symlink(resolve("node_modules"), join(root, "node_modules"), "junction");
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
      const ui = await import(process.argv[1]);
      const Effect = await import("effect/Effect");
      const Atom = await import("effect/reactivity/Atom");
      const { RegistryContext } = await import("@effect/atom-react");
      console.log(JSON.stringify({ effect: ui.succeed === Effect.succeed,
        atom: ui.make === Atom.make, root: ui.rootContext === RegistryContext,
        subpath: ui.subpathContext === RegistryContext }));
    `,
      pathToFileURL(join(output, QUARK_PACKAGE.renderer)).href,
    ],
    { cwd: root },
  );
  expect(JSON.parse(stdout)).toEqual({ effect: true, atom: true, root: true, subpath: true });
});

test("a file a quark lists travels in its package under its own name, and manifestSchema refuses paths outside the quark's folder", async () => {
  const { directory, output } = await source();
  await writeFile(
    join(directory, "quark.json"),
    JSON.stringify({
      id: "esm-probe",
      title: "ESM probe",
      description: "Exercises the backend contract.",
      version: "1.0.0",
      kit: KIT,
      files: ["assets/logo.txt"],
    }),
  );
  await writeFile(
    join(directory, "src/index.ts"),
    `import { defineQuark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
export default defineQuark({ services: [], start: Effect.succeed([]) });`,
  );
  await mkdir(join(directory, "assets"), { recursive: true });
  await writeFile(join(directory, "assets", "logo.txt"), "the logo");
  await Effect.runPromise(buildQuarkPackage({ directory, output, typeCheck: false }));
  expect(await readFile(join(output, "matter", "files", "logo.txt"), "utf8")).toBe("the logo");

  expect(() =>
    parseManifest({
      id: "esm-probe",
      title: "ESM probe",
      version: "1.0.0",
      description: "Exercises the backend contract.",
      backend: { entry: "matter/backend.mjs" },
      icon: "matter/icon.svg",
      operations: [],
      files: ["../outside.txt"],
    }),
  ).toThrow(/inside the quark's folder/);
});
