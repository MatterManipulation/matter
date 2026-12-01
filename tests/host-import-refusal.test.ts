// Private `@matter/ui/host` imports (including barrels outside `test/`, direct
// paths into `@matter/ui`'s private files, and `import = require`) reached from
// a quark's tests are refused (`TS90009`), naming the `@matter/testing` helper.
import { spawnSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { typeCheck } from "../src/sdk/build/type-check.ts";
import { KIT_COMMAND } from "./host-fixture.ts";

const roots: string[] = [];
afterEach(() =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

/** The check's refusal, one line per error, or none when it passes. */
function refused(directory: string): string[] {
  try {
    typeCheck(directory, "project");
    return [];
  } catch (error) {
    return String((error as { report?: string }).report)
      .split("\n")
      .filter((line) => line.includes(" TS"));
  }
}

async function starterCopy(tag: string) {
  const root = join(resolve("artifacts"), `host-warn-${tag}-${Date.now()}`);
  const directory = join(root, "starter");
  roots.push(root);
  await cp(resolve("templates/quark"), directory, { recursive: true });
  return directory;
}

test("typeCheck refuses @matter/ui/host imports in test/ naming each helper, and passes public @matter/ui", async () => {
  const directory = await starterCopy("clean");
  expect(refused(directory)).toEqual([]);

  const bad = join(directory, "test", "legacy.test.tsx");
  await mkdir(join(directory, "test"), { recursive: true });
  await writeFile(
    bad,
    `import { Button } from "@matter/ui";
import {
  QuarkWindowContext,
  WindowFrameContext,
  dismissTop,
  QuarkPeersContext,
  GluonHostContext,
  WebPagesContext,
  LoopbackContext,
} from "@matter/ui/host";
export const used = [
  Button,
  QuarkWindowContext,
  WindowFrameContext,
  dismissTop,
  QuarkPeersContext,
  GluonHostContext,
  WebPagesContext,
  LoopbackContext,
];
`,
  );
  const errors = refused(directory);
  expect(errors).toHaveLength(1);
  const [line] = errors;
  expect(line).toContain("test/legacy.test.tsx");
  expect(line).toContain("error TS90009:");
  expect(line).toContain("QuarkWindowContext → testWindowPort().window(…)");
  expect(line).toContain("WindowFrameContext → testFrame");
  expect(line).toContain("dismissTop → testFrame().back()");
  expect(line).toContain("QuarkPeersContext → testPeers");
  expect(line).toContain("GluonHostContext → testGluons");
  expect(line).toContain("WebPagesContext → testWebPages");
  expect(line).toContain("LoopbackContext → testLoopback");
});

test("typeCheck catches barrels outside test/, direct paths into installed host files, and import = require", async () => {
  const directory = await starterCopy("resolved");
  const barrelDir = join(directory, "support");
  await mkdir(barrelDir, { recursive: true });
  // A barrel outside `test/` re-exporting from `@matter/ui/host`.
  await writeFile(
    join(barrelDir, "host-barrel.ts"),
    'export { QuarkScopeContext } from "@matter/ui/host";\n',
  );
  // A direct relative path into `@matter/ui`'s private host file.
  const directHost = relative(join(directory, "test"), resolve("src/ui/host.tsx")).replaceAll(
    "\\",
    "/",
  );
  await writeFile(
    join(directory, "test", "indirect.test.tsx"),
    `import { QuarkScopeContext } from "../support/host-barrel.ts";
import { WindowFrameContext } from "${directHost}";
export const used = [QuarkScopeContext, WindowFrameContext];
`,
  );
  const errors = refused(directory);
  expect(
    errors.some(
      (line) =>
        line.includes("support/host-barrel.ts") &&
        line.includes("QuarkScopeContext → testWindowPort().window(…, { quark })"),
    ),
  ).toBe(true);
  expect(
    errors.some(
      (line) =>
        line.includes("test/indirect.test.tsx") && line.includes("WindowFrameContext → testFrame"),
    ),
  ).toBe(true);

  // `import = require(...)` in a `.cts` test file under `Preserve` module mode.
  const cjsDir = await starterCopy("cjs");
  const tsconfigPath = join(cjsDir, "tsconfig.json");
  const tsconfig = JSON.parse(await readFile(tsconfigPath, "utf8")) as {
    compilerOptions: Record<string, unknown>;
  };
  tsconfig.compilerOptions.module = "Preserve";
  await writeFile(tsconfigPath, `${JSON.stringify(tsconfig, null, 2)}\n`);
  await writeFile(
    join(cjsDir, "test", "cjs.test.cts"),
    'import host = require("@matter/ui/host");\nexport const ok = Boolean(host);\n',
  );
  const cjsErrors = refused(cjsDir);
  expect(
    cjsErrors.some((line) => line.includes("test/cjs.test.cts") && line.includes("error TS90009:")),
  ).toBe(true);
});

test("typeCheck refuses namespace and type-only @matter/ui/host imports, and matter-quark check fails on them", async () => {
  const directory = await starterCopy("cli");
  await writeFile(
    join(directory, "test", "ns.test.ts"),
    `import * as host from "@matter/ui/host";
export type Route = import("@matter/ui/host").WindowRoute;
export const check = Boolean(host);
`,
  );
  const errors = refused(directory);
  expect(errors).toHaveLength(2);
  expect(errors[0]).toContain("testWindowPort, testFrame, testPeers");
  expect(errors[1]).toContain("WindowRoute → testWindowPort().window(…, { at })");

  // The CLI fails, naming them.
  const result = spawnSync(process.execPath, [KIT_COMMAND, "check", directory], {
    encoding: "utf8",
  });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("error TS90009:");
  expect(result.stderr).toContain("test/ns.test.ts");
});
