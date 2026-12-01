import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { CLAUDE_SDK } from "../src/agent/claude-sdk-fetch.ts";
import { packageHash } from "../src/home/registry.ts";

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

test("the pinned hash of the SDK's files is the dev dependency's, unpacked as Matter unpacks it", async () => {
  // Its own files, not what pnpm linked beside them, each written 0644.
  const copy = mkdtempSync(join(tmpdir(), "matter-sdk-pin-"));
  try {
    for (const entry of readdirSync(installed, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name).slice(installed.length + 1);
      if (path.startsWith("node_modules")) continue;
      mkdirSync(dirname(join(copy, path)), { recursive: true });
      copyFileSync(join(installed, path), join(copy, path));
    }
    expect(await Effect.runPromise(packageHash(copy))).toBe(CLAUDE_SDK.files);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});
