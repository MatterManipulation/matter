import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import { expect, onTestFinished, test } from "vitest";
import { linkKit } from "../src/sdk/build/links.ts";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import { testHost } from "./host-fixture.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

test("an installed backend resolves its carried packages from its own file URL, with its source gone", async () => {
  const root = await tempFolder("import-meta");
  const source = join(root, "source");
  await mkdir(join(source, "src"), { recursive: true });
  await Effect.runPromise(linkKit(source, resolve("node_modules")));
  await writeFile(
    join(source, "quark.json"),
    JSON.stringify({
      id: "meta",
      title: "Meta",
      version: "1.0.0",
      kit: "2026.11.29.21",
      description: "URL fixture",
    }),
  );
  await writeFile(
    join(source, "src/index.ts"),
    `import { createRequire } from "node:module";
import { defineService } from "@matter/sdk";
import { defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
const service = defineService("workspace", { read: { input: {}, output: Schema.Struct({ url: Schema.String, answer: Schema.Finite }) } });
export default defineQuark({
  services: [service],
  start: Effect.succeed([
    implement(service, {
      read: () => Effect.sync(() => ({
        url: import.meta.url,
        answer: createRequire(import.meta.url)("url-probe"),
      })),
    }),
  ]),
});
`,
  );
  // A carried package resolves beside the backend, wherever it is installed.
  const built = join(root, "package");
  await mkdir(join(built, "node_modules/url-probe"), { recursive: true });
  await writeFile(join(built, "node_modules/url-probe/index.js"), "module.exports = 73;");
  await Effect.runPromise(buildQuarkPackage({ directory: source, output: built }));
  const home = join(root, "home #é");
  await installQuark(home, built, { source: { kind: "folder", path: source } });
  await rm(source, { recursive: true });
  await rm(built, { recursive: true });
  const installed = await loadInstalledQuarks(home);
  const [quark] = installed;
  if (!quark) throw new Error("No installed quark");
  const host = testHost(installed, home);
  onTestFinished(() => host.dispose());
  await host.start();
  expect(host.state.quarks[0], host.state.quarks[0]?.error).toMatchObject({ status: "ready" });
  await expect(
    callNow(host, "meta", { service: "meta.workspace", member: "read", input: {} }),
  ).resolves.toEqual({
    url: pathToFileURL(await realpath(join(quark.directory, QUARK_PACKAGE.backend.entry))).href,
    answer: 73,
  });
});
