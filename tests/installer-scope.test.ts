import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import { buildEnvironment } from "./host-fixture.ts";
import { installerOn } from "./installer-services.ts";
import { writePackage } from "./package-fixture.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";

test("a prepared replacement left by a test releases its scratch copy at test end", async () => {
  let scratch: string | undefined;
  // Registered before the owners: checked after their test-end releases.
  onTestFinished(async () => {
    if (scratch) {
      try {
        expect(existsSync(scratch)).toBe(false);
      } finally {
        // The marker below proves this is this test's copy, even on failure.
        await rm(scratch, { recursive: true, force: true });
      }
    }
  });
  const root = await tempFolder("installer-scope");
  const home = join(root, "home");
  const installed = join(root, "installed");
  await writePackage(installed);
  await installQuark(home, installed, { source: { kind: "folder", path: installed } });
  const folder = join(root, "replacement");
  await mkdir(join(folder, "src"), { recursive: true });
  await writeFile(
    join(folder, "quark.json"),
    JSON.stringify({
      id: "sample",
      title: "Sample",
      description: "Its replacement.",
      version: "2.0.0",
      kit: "2026.11.30.05",
    }),
  );
  await writeFile(join(folder, "src/index.ts"), "");
  const marker = randomUUID();
  await writeFile(join(folder, marker), "This test owns the copy.");
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  const prepared = await installer.prepareFolder(folder, { by: "agent", replace: true });
  expect(prepared.replaces).toBeDefined();
  const copies = (await readdir(tmpdir()))
    .filter((name) => name.startsWith("matter-replace-"))
    .map((name) => join(tmpdir(), name))
    .filter((path) => existsSync(join(path, "quark", marker)));
  expect(copies).toHaveLength(1);
  scratch = copies[0];
  // Neither install nor discard: ending the test still owns this preparation.
});

test("a review's copy is kept in the home, and one a crash left there goes as Matter starts", async () => {
  const root = await tempFolder("review-copies");
  const home = join(root, "home");
  const left = join(home, "cache", "reviews", "matter-source-left");
  await mkdir(join(left, "quark"), { recursive: true });
  await writeFile(join(left, "quark", "quark.json"), "{}");
  const source = join(root, "greeter");
  await cp(resolve("tests/fixtures/greeter"), source, { recursive: true, filter: sourceOnly });
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", source, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      stdio: "pipe",
    });
  git("init", "-q", "-b", "main");
  git("add", "--force", ".");
  git("commit", "-qm", "Greeter");
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  const review = await installer.prepare({ url: source });
  expect(existsSync(left)).toBe(false);
  expect(review.folder.startsWith(join(home, "cache", "reviews") + sep)).toBe(true);
  await installer.close(review.id);
  expect(existsSync(review.folder)).toBe(false);
});
