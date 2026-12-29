import { readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { CLAUDE_SDK } from "../src/agent/claude-sdk-fetch.ts";

const root = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const installed = realpathSync(join(root, "node_modules", CLAUDE_SDK.name));

test("the SDK Matter fetches is the dev dependency its types and tests use, by version and integrity", () => {
  const manifest = JSON.parse(read("package.json"));
  expect(manifest.devDependencies[CLAUDE_SDK.name]).toBe(CLAUDE_SDK.version);
  expect(manifest.dependencies[CLAUDE_SDK.name]).toBeUndefined();
  const own = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
  expect(own.version).toBe(CLAUDE_SDK.version);
  // A version that names a package to run with would load it from wherever
  // Node finds one, pinned by nothing: Matter fetches the SDK's tarball alone.
  expect(own.dependencies ?? {}).toEqual({});
  // The lockfile keeps npm's integrity of the tarball pnpm installed.
  expect(read("pnpm-lock.yaml")).toContain(
    `'${CLAUDE_SDK.name}@${CLAUDE_SDK.version}':\n    resolution: {integrity: ${CLAUDE_SDK.integrity}}`,
  );
});
