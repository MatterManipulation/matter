import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { processRecords } from "../src/home/processes.ts";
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

const recorded = async (home: string) =>
  JSON.parse(await readFile(join(home, "processes.json"), "utf8").catch(() => "[]")) as unknown[];

// Windows can't run a shell script as Node.
test.skipIf(process.platform === "win32")(
  "Matter's end during a build ends the build's tool, its folder, and its record",
  async () => {
    const root = await tempFolder("installer-end");
    const home = join(root, "home");
    // The build's folder is made here, where the test can see it go.
    const temporary = join(root, "tmp");
    await cp(resolve("tests/fixtures/greeter"), join(root, "greeter"), {
      recursive: true,
      filter: sourceOnly,
    });
    await mkdir(temporary, { recursive: true });
    vi.stubEnv("TMPDIR", temporary);
    vi.stubEnv("TMP", temporary);
    vi.stubEnv("TEMP", temporary);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    // A Node that hangs as the build runs it.
    const node = join(root, "node");
    await writeFile(node, "#!/bin/sh\nexec sleep 30\n");
    await chmod(node, 0o755);
    const records = processRecords(home);
    const started = Promise.withResolvers<number>();
    const installer = installerOn({
      home,
      packages: buildEnvironment.packages,
      node,
      track: (pid) => {
        const forget = records.track(pid);
        started.resolve(pid);
        return forget;
      },
    });
    const installing = installer
      .installFolder(join(root, "greeter"), { by: "person" })
      .catch(() => "ended");
    const pid = await started.promise;
    expect(await recorded(home)).toHaveLength(1);
    expect(
      (await readdir(temporary)).filter((name) => name.startsWith("matter-build-")),
    ).toHaveLength(1);
    await installer.stop();
    expect(await installing).toBe("ended");
    expect(await recorded(home)).toEqual([]);
    expect((await readdir(temporary)).filter((name) => name.startsWith("matter-build-"))).toEqual(
      [],
    );
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
  },
);
