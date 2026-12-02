// The licences the Matter `pnpm build` made ships: `dist/` holds its notices.
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { readAboutLicences, readAboutLicenceText } from "../src/server/about.ts";

test("ships LICENSE and parseable dist/THIRD-PARTY-NOTICES.txt from the build", async () => {
  const root = resolve(".");
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
    build?: { files?: string[] };
  };
  expect(pkg.build?.files).toContain("LICENSE");

  const summary = await Effect.runPromise(readAboutLicences(root));
  expect(summary.matterLicence).toContain("MIT License");
  expect(summary.packages.length).toBeGreaterThan(50);

  const first = summary.packages[0];
  expect(first).toBeDefined();
  if (!first) return;
  const text = await Effect.runPromise(readAboutLicenceText(root, first.id));
  expect(text.length).toBeGreaterThan(20);
});
