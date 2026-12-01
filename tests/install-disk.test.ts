import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { InstalledQuarks } from "../src/home/registry.ts";
import { installQuark, loadInstalledQuarks, runOnHome } from "./home.ts";
import { buildEnvironment } from "./host-fixture.ts";
import { installerOn } from "./installer-services.ts";
import { writePackage } from "./package-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** How the disk refuses a call on a path holding `into`, while a test says so. */
const refusing: {
  call?: "mkdtemp" | "readdir";
  into?: string;
  error?: NodeJS.ErrnoException;
} = {};
afterEach(() => {
  delete refusing.call;
  delete refusing.into;
  delete refusing.error;
});

// A filesystem call Matter makes as it installs fails as the test says.
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    cp: (from: string, to: string, options?: object) =>
      !refusing.call && refusing.error && refusing.into && to.includes(refusing.into)
        ? Promise.reject(refusing.error)
        : fs.cp(from, to, options),
    mkdtemp: (prefix: string) =>
      refusing.call === "mkdtemp" &&
      refusing.error &&
      refusing.into &&
      prefix.includes(refusing.into)
        ? Promise.reject(refusing.error)
        : fs.mkdtemp(prefix),
    readdir: (...args: Parameters<typeof fs.readdir>) =>
      refusing.call === "readdir" &&
      refusing.error &&
      refusing.into &&
      String(args[0]).includes(refusing.into)
        ? Promise.reject(refusing.error)
        : fs.readdir(...args),
  };
});

const failure = (code: string, words: string) =>
  Object.assign(new Error(`${code}: ${words}, copyfile`), { code });
const caught = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );

/** A home, and a package to install into it, with its copy into the packages' folder refused as `error`. */
async function packageRefused(error: NodeJS.ErrnoException) {
  const root = await tempFolder("install-disk");
  const home = join(root, "home");
  const directory = join(root, "sample");
  await writePackage(directory);
  Object.assign(refusing, { into: ".install-", error });
  return { home, failed: await caught(installQuark(home, directory)) };
}

test("a full disk as an install copies its package answers the disk is full, and installs nothing", async () => {
  const { home, failed } = await packageRefused(failure("ENOSPC", "no space left on device"));
  expect(failed).toMatchObject({
    code: "QUARK_DISK_FULL",
    message: "The disk is full",
    detail: { report: expect.stringContaining("no space left") },
  });
  expect(await loadInstalledQuarks(home)).toEqual([]);
  expect(await readdir(join(home, "packages"))).toEqual([]);
});

test("a package's copy the disk refuses otherwise answers that Matter couldn't save it, and installs nothing", async () => {
  const { home, failed } = await packageRefused(failure("EACCES", "permission denied"));
  expect(failed).toMatchObject({
    code: "HOME_FILE_WRITE_FAILED",
    report: expect.stringContaining("permission denied"),
  });
  expect(await loadInstalledQuarks(home)).toEqual([]);
});

/** A home holding `sample` from one folder, and another folder holding a
 * quark of that ID, which an agent asks to replace it with. */
async function replacing() {
  const root = await tempFolder("install-disk");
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
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  return { folder, installer };
}

test("a full disk as a folder that replaces a quark is copied to be shown answers the disk is full", async () => {
  const { folder, installer } = await replacing();
  try {
    Object.assign(refusing, {
      into: "matter-replace-",
      error: failure("ENOSPC", "no space left on device"),
    });
    expect(
      await caught(installer.prepareFolder(folder, { by: "agent", replace: true })),
    ).toMatchObject({ code: "QUARK_DISK_FULL", message: "The disk is full" });
  } finally {
    await installer.stop();
  }
});

test("a folder that replaces a quark and can't be copied otherwise answers that its files can't be read", async () => {
  const { folder, installer } = await replacing();
  try {
    Object.assign(refusing, {
      into: "matter-replace-",
      error: failure("EACCES", "permission denied"),
    });
    expect(
      await caught(installer.prepareFolder(folder, { by: "agent", replace: true })),
    ).toMatchObject({
      code: "QUARK_FILES_UNREADABLE",
      detail: { report: expect.stringContaining("permission denied") },
    });
  } finally {
    await installer.stop();
  }
});

test.each([
  ["ENOSPC", "no space left on device", "QUARK_DISK_FULL"],
  ["EACCES", "permission denied", "QUARK_FILES_UNREADABLE"],
])(
  "a replacement's temporary folder refused with %s answers a coded failure",
  async (code, words, answer) => {
    const { folder, installer } = await replacing();
    try {
      Object.assign(refusing, {
        call: "mkdtemp",
        into: "matter-replace-",
        error: failure(code, words),
      });
      expect(
        await caught(installer.prepareFolder(folder, { by: "agent", replace: true })),
      ).toMatchObject({ code: answer, detail: { report: expect.stringContaining(words) } });
    } finally {
      await installer.stop();
    }
  },
);

test.each([
  ["ENOSPC", "no space left on device", "QUARK_DISK_FULL"],
  ["EACCES", "permission denied", "QUARK_FILES_UNREADABLE"],
])(
  "reading a replacement's copy refused with %s answers a coded failure",
  async (code, words, answer) => {
    const { folder, installer } = await replacing();
    try {
      Object.assign(refusing, {
        call: "readdir",
        into: "matter-replace-",
        error: failure(code, words),
      });
      expect(
        await caught(installer.prepareFolder(folder, { by: "agent", replace: true })),
      ).toMatchObject({ code: answer, detail: { report: expect.stringContaining(words) } });
    } finally {
      await installer.stop();
    }
  },
);

test.each([
  ["ENOSPC", "no space left on device"],
  ["EACCES", "permission denied"],
])(
  "listing stored packages refused with %s answers that the home can't be read",
  async (code, words) => {
    const home = await tempFolder("install-disk");
    const packages = join(home, "packages");
    const run = runOnHome(home, InstalledQuarks.layer);
    Object.assign(refusing, {
      call: "readdir",
      into: packages,
      error: failure(code, words),
    });
    expect(
      await caught(run(InstalledQuarks.use((installed) => installed.collectPackages([])))),
    ).toMatchObject({
      code: "HOME_FILE_UNREADABLE",
      report: expect.stringContaining(words),
    });
  },
);
