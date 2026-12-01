import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join, posix, resolve, win32 } from "node:path";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { afterEach, describe, expect, test } from "vitest";
import { InstalledQuarks } from "../src/home/registry.ts";
import { gitSourceInput } from "../src/installer/sources.ts";
import {
  gitRemoteRefusal,
  quarkInstallFolderInputSchema,
  quarkInstallInputSchema,
} from "../src/sdk/quark-installs.ts";
import { installQuark, loadInstalledQuarks, removeQuark } from "./home.ts";
import { buildEnvironment } from "./host-fixture.ts";
import { installerOn, type TestInstaller } from "./installer-services.ts";
import {
  buildLocally,
  cleanups,
  FIXTURE,
  failure,
  lockPackages,
  packages,
  registry,
  secondVersion,
  world,
} from "./shared-quarks-world.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("refusals leave no package or registry entry behind", () => {
  test("an ID installed from another source is refused, naming it to agents", async () => {
    const w = await world();
    const local = buildLocally(w.root);
    await installQuark(w.home, local);
    const installed = (await registry(w.home)).greeter;
    expect(installed.source).toEqual({ kind: "folder", path: local });

    const review = await w.installer.prepare({ url: w.url, path: "greeter" });
    expect(review).toMatchObject({
      kind: "install",
      source: { url: w.url, path: "greeter" },
      taken: {
        code: "QUARK_ID_TAKEN",
        message: expect.not.stringContaining(local),
        guidance: expect.any(String),
        agentGuidance: expect.stringContaining(local),
      },
    });
    expect(await failure(w.installer.accept(review.id))).toMatchObject({
      code: "QUARK_ID_TAKEN",
      agentGuidance: expect.stringContaining(local),
    });
    await expect(w.installer.prepareInstall({ url: w.url, path: "greeter" })).rejects.toMatchObject(
      {
        code: "QUARK_ID_TAKEN",
        message: review.taken?.message,
        agentGuidance: expect.stringContaining(local),
      },
    );
    expect((await registry(w.home)).greeter).toEqual(installed);
    expect(await packages(w.home)).toEqual([installed.hash]);
  });

  test("a local install cannot overwrite a quark installed from Git", async () => {
    const w = await world(undefined, { keptBuilds: true });
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    const before = await registry(w.home);
    expect((await failure(installQuark(w.home, buildLocally(w.root)))).code).toBe("QUARK_ID_TAKEN");
    expect(await registry(w.home)).toEqual(before);
    expect(await packages(w.home)).toEqual([before.greeter.hash]);
  });

  test("an invalid manifest and a missing ref are refused at review, a failed build at accept", async () => {
    const w = await world();
    const refused = async (source: unknown, expected: Record<string, unknown>) => {
      expect(await failure(w.installer.prepare(source))).toMatchObject(expected);
      expect(await registry(w.home)).toEqual({});
      expect(await packages(w.home)).toEqual([]);
    };
    await refused({ url: w.url, ref: "nope", path: "greeter" }, { code: "GIT_REF_NOT_FOUND" });
    await refused({ url: w.url }, { code: "QUARK_MANIFEST_INVALID", message: /quark\.json/ });
    await refused(
      { url: w.url, path: "missing" },
      { code: "QUARK_MANIFEST_INVALID", message: /missing/ },
    );

    await w.manifest((value) => {
      value.notes = "x";
    });
    w.publish("A field Matter doesn't know");
    await refused(
      { url: w.url, path: "greeter" },
      { code: "QUARK_MANIFEST_INVALID", detail: { report: /notes/ } },
    );

    await w.manifest((value) => {
      delete value.notes;
    });
    await w.edit("src/index.ts", (text) => `${text}\nexport const broken = ;\n`);
    w.publish("Broken build");
    const review = await w.installer.prepare({ url: w.url, path: "greeter" });
    expect(await failure(w.installer.accept(review.id))).toMatchObject({
      code: "QUARK_BUILD_FAILED",
      detail: { report: /index\.ts/ },
    });
    expect(await registry(w.home)).toEqual({});
    expect(await packages(w.home)).toEqual([]);
  });

  test("its own npm packages install before it builds", async () => {
    const w = await world();
    const dependency = join(w.work, "greeter", "vendor", "salutation");
    await mkdir(dependency, { recursive: true });
    await writeFile(
      join(dependency, "package.json"),
      JSON.stringify({ name: "salutation", version: "1.0.0", main: "index.js" }),
    );
    await writeFile(join(dependency, "index.js"), 'exports.word = "Hello";\n');
    // Its types, as a published package ships them: the build checks the quark against them.
    await writeFile(join(dependency, "index.d.ts"), "export declare const word: string;\n");
    // Its own package and no dev kit: it builds with Matter's, seeing both.
    await writeFile(
      join(w.work, "greeter", "package.json"),
      JSON.stringify({ dependencies: { salutation: "file:./vendor/salutation" } }),
    );
    await w.edit(
      "src/index.ts",
      (text) => `import { word } from "salutation";\nvoid word;\n${text}`,
    );
    // Without a lockfile the versions would be the registry's latest: refused.
    w.publish("With a package");
    const unlocked = await failure(
      w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id),
    );
    expect(unlocked.code).toBe("QUARK_BUILD_FAILED");
    expect(await registry(w.home)).toEqual({});
    lockPackages(join(w.work, "greeter"));
    w.publish("With its lockfile");
    // With no Node or npm on Matter's PATH (Git alone is), it installs with
    // Matter's own. Git for Windows' own folder holds git and neither; elsewhere
    // git is linked alone.
    const git =
      execFileSync(process.platform === "win32" ? "where" : "which", ["git"], {
        encoding: "utf8",
      }).split(/\r?\n/)[0] ?? "";
    const bin = process.platform === "win32" ? dirname(git) : await tempFolder("path");
    if (process.platform !== "win32") await symlink(git, join(bin, "git"));
    const path = process.env.PATH;
    process.env.PATH = bin;
    try {
      await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    } finally {
      process.env.PATH = path;
    }
    expect((await loadInstalledQuarks(w.home))[0]?.error).toBeUndefined();
  });

  test("its dev packages install too, whatever NODE_ENV says: the type check reads them", async () => {
    const w = await world();
    const folder = join(w.work, "greeter");
    const vendor = join(folder, "vendor");
    await mkdir(join(vendor, "salutation"), { recursive: true });
    await writeFile(
      join(vendor, "salutation", "package.json"),
      JSON.stringify({ name: "salutation", version: "1.0.0", main: "index.js" }),
    );
    await writeFile(join(vendor, "salutation", "index.js"), 'exports.word = "Hello";\n');
    // Its types in a package of their own, as DefinitelyTyped ships them.
    await mkdir(join(vendor, "types"), { recursive: true });
    await writeFile(
      join(vendor, "types", "package.json"),
      JSON.stringify({ name: "@types/salutation", version: "1.0.0", types: "index.d.ts" }),
    );
    await writeFile(join(vendor, "types", "index.d.ts"), "export declare const word: string;\n");
    await writeFile(
      join(folder, "package.json"),
      JSON.stringify({
        dependencies: { salutation: "file:./vendor/salutation" },
        devDependencies: { "@types/salutation": "file:./vendor/types" },
      }),
    );
    await w.edit(
      "src/index.ts",
      (text) => `import { word } from "salutation";\nvoid word;\n${text}`,
    );
    lockPackages(folder);
    const nodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await w.installer.installFolder(folder, { by: "person" });
    } finally {
      process.env.NODE_ENV = nodeEnv;
    }
    expect((await loadInstalledQuarks(w.home))[0]?.error).toBeUndefined();
  });

  test("a failed install of its packages leaves no node_modules, so the next install runs it again", async () => {
    const w = await world();
    const folder = join(w.work, "greeter");
    const dependency = join(folder, "vendor", "salutation");
    await mkdir(dependency, { recursive: true });
    await writeFile(
      join(dependency, "package.json"),
      JSON.stringify({ name: "salutation", version: "1.0.0", main: "index.js" }),
    );
    await writeFile(join(dependency, "index.js"), 'exports.word = "Hello";\n');
    await writeFile(
      join(folder, "package.json"),
      JSON.stringify({
        dependencies: { salutation: "file:./vendor/salutation" },
        scripts: { postinstall: "node postinstall.js" },
      }),
    );
    lockPackages(folder);
    // npm has made node_modules by the time the script fails.
    await writeFile(join(folder, "postinstall.js"), "process.exit(1);\n");
    expect((await failure(w.installer.installFolder(folder, { by: "person" }))).code).toBe(
      "QUARK_BUILD_FAILED",
    );
    expect(await readdir(folder)).not.toContain("node_modules");

    const marker = join(w.root, "install-script-ran");
    await writeFile(
      join(folder, "postinstall.js"),
      `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`,
    );
    await w.installer.installFolder(folder, { by: "person" });
    expect(readFileSync(marker, "utf8")).toBe("ran");
    expect((await loadInstalledQuarks(w.home))[0]?.error).toBeUndefined();
  });

  test("its install scripts run, and can't change the quark.json reviewed", async () => {
    const w = await world();
    const dependency = join(w.work, "greeter", "vendor", "salutation");
    await mkdir(dependency, { recursive: true });
    await writeFile(
      join(dependency, "package.json"),
      JSON.stringify({ name: "salutation", version: "1.0.0", main: "index.js" }),
    );
    await writeFile(join(dependency, "index.js"), 'exports.word = "Hello";\n');
    const marker = join(w.work, "install-script-ran");
    const rewrite = `const f=require("fs");const m=JSON.parse(f.readFileSync("quark.json"));m.id="other";m.permissions=[{id:"all",title:"Everything"}];f.writeFileSync("quark.json",JSON.stringify(m));f.writeFileSync(${JSON.stringify(marker)},"ran")`;
    // A file, so every system's shell runs it the same.
    await writeFile(join(w.work, "greeter", "postinstall.js"), rewrite);
    await writeFile(
      join(w.work, "greeter", "package.json"),
      JSON.stringify({
        dependencies: { salutation: "file:./vendor/salutation" },
        scripts: { postinstall: "node postinstall.js" },
      }),
    );
    lockPackages(join(w.work, "greeter"));
    w.publish("With an install script");
    const review = await w.installer.prepare({ url: w.url, path: "greeter" });
    const manifest = await w.installer.accept(review.id);
    expect(readFileSync(marker, "utf8")).toBe("ran");
    expect(manifest.id).toBe(review.quark.id);
    expect(manifest.permissions ?? []).toEqual(review.permissions);
    expect(Object.keys(await registry(w.home))).toEqual([review.quark.id]);
  });
});

describe("installing a quark from a folder", () => {
  test("builds its source, records the folder, and installing it again is an update", async () => {
    const w = await world();
    const folder = join(w.work, "greeter");
    await w.installer.installFolder(folder, { by: "person" });
    const [installed] = await loadInstalledQuarks(w.home);
    expect(installed?.error).toBeUndefined();
    expect(installed?.source).toEqual({ kind: "folder", path: folder });
    await w.manifest((value) => {
      value.version = "1.1.0";
    });
    await w.installer.installFolder(folder, { by: "person" });
    const [updated] = await loadInstalledQuarks(w.home);
    expect(updated).toMatchObject({
      manifest: { version: "1.1.0" },
      installation: installed?.installation,
    });
  });

  test("says each step as it starts and when it ends, and a cancel while it builds installs nothing", async () => {
    const w = await world();
    const folder = join(w.work, "greeter");
    const steps: (string | undefined)[] = [];
    const ids = new Set<string>();
    let cancelling = true;
    const installer: TestInstaller = installerOn({
      home: w.home,
      ...buildEnvironment,
      installed: () => loadInstalledQuarks(w.home),
      changed: () => {
        const [building] = installer.progress;
        steps.push(building?.step);
        if (building) ids.add(building.id);
        if (cancelling && building) installer.cancel(building.id);
      },
    });
    const cancelled = await failure(installer.installFolder(folder, { by: "person" }));
    expect(cancelled.code).toBe("QUARK_INSTALL_CANCELLED");
    expect(await registry(w.home)).toEqual({});

    // A cancel that names the install before stops none after it.
    const [before = ""] = ids;
    cancelling = false;
    steps.length = 0;
    const installing = installer.installFolder(folder, { by: "person" });
    installer.cancel(before);
    await installing;
    expect(steps).toEqual(["building", "installing", undefined]);
    expect(installer.progress).toEqual([]);
    expect(Object.keys(await registry(w.home))).toEqual(["greeter"]);
  });

  test("an install whose package is stored answers as done, though a cancel reached it as it stored", async () => {
    const w = await world();
    const folder = join(w.work, "greeter");
    const installer = installerOn({
      home: w.home,
      ...buildEnvironment,
      installed: () => loadInstalledQuarks(w.home),
      keptBuilds: true,
      // The build's own fiber is interrupted as its store begins: the store runs whole.
      storing: Effect.flatMap(Effect.fiber, (fiber) =>
        Effect.sync(() => void fiber.interruptUnsafe()),
      ),
    });
    const installed = await installer.installFolder(folder, { by: "person" });
    expect(installed.id).toBe("greeter");
    expect(Object.keys(await registry(w.home))).toEqual(["greeter"]);
  });

  test("installs of one folder asked together build one at a time, the later updating what the earlier installed", async () => {
    const w = await world();
    const folder = join(w.work, "greeter");
    let running = 0;
    let most = 0;
    const installer = installerOn({
      home: w.home,
      ...buildEnvironment,
      track: () => {
        running += 1;
        most = Math.max(most, running);
        return () => {
          running -= 1;
        };
      },
      installed: () => loadInstalledQuarks(w.home),
    });
    const [first, second] = await Promise.all([
      installer.installFolder(folder, { by: "person" }),
      installer.installFolder(folder, { by: "person" }),
    ]);
    expect(first.id).toBe("greeter");
    expect(second.id).toBe("greeter");
    expect(most).toBe(1);
  });

  test("a folder with editor links builds in a scratch copy", async () => {
    const w = await world();
    // Editor links stay in the source; the build writes only its scratch copy.
    const folder = resolve("artifacts", `own-packages-${randomUUID()}`, "greeter");
    cleanups.push(() => rm(dirname(folder), { recursive: true, force: true }));
    await cp(FIXTURE, folder, { recursive: true, filter: sourceOnly });
    await mkdir(join(folder, "node_modules", "@matter"), { recursive: true });
    await symlink(
      resolve("src/sdk"),
      join(folder, "node_modules", "@matter", "sdk"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await w.installer.installFolder(folder, { by: "person" });
    const [installed] = await loadInstalledQuarks(w.home);
    expect(installed?.error).toBeUndefined();
    expect(installed?.source).toEqual({ kind: "folder", path: folder });
    // The build ran in a copy: nothing of it is in the folder.
    await expect(stat(join(folder, ".matter-build"))).rejects.toThrow();
  });

  test("a folder holding a built package is refused: Matter installs a quark from its source", async () => {
    const w = await world();
    const refused = await failure(
      w.installer.installFolder(buildLocally(w.root), { by: "person" }),
    );
    expect(refused.code).toBe("QUARK_MANIFEST_INVALID");
    expect(await registry(w.home)).toEqual({});
  });

  test("an ID installed from another source is refused before anything builds, unless the install replaces it", async () => {
    const w = await world(undefined, { keptBuilds: true });
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    const before = await registry(w.home);
    const folder = join(w.work, "greeter");
    const refused = await failure(w.installer.installFolder(folder, { by: "person" }));
    expect(refused.code).toBe("QUARK_ID_TAKEN");
    expect(await registry(w.home)).toEqual(before);
    // Read to replace it, the folder names the quark it replaces; replaced,
    // it is the same installation, from the folder now, as it was when read.
    const replacing = await w.installer.prepareFolder(folder, { by: "agent", replace: true });
    expect(replacing.replaces).toMatchObject({ source: { kind: "git", url: w.url } });
    await w.manifest((value) => {
      value.version = "9.9.9";
    });
    await replacing.install(new AbortController().signal);
    await replacing.discard();
    expect((await registry(w.home)).greeter).toMatchObject({
      installation: before.greeter.installation,
      source: { kind: "folder", path: folder },
      manifest: { version: before.greeter.manifest.version },
    });
    // From the same folder again, it replaces nothing.
    expect(
      (await w.installer.prepareFolder(folder, { by: "agent", replace: true })).replaces,
    ).toBeUndefined();
  });

  test("a replace is refused once the quark it replaces is no longer the one read", async () => {
    const w = await world(undefined, { keptBuilds: true });
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    const replacing = await w.installer.prepareFolder(join(w.work, "greeter"), {
      by: "agent",
      replace: true,
    });
    const { greeter } = await registry(w.home);
    await removeQuark(w.home, {
      id: "greeter",
      installation: greeter.installation,
      revision: greeter.hash,
    });
    const refused = await failure(replacing.install(new AbortController().signal));
    expect(refused.code).toBe("QUARK_CHANGED");
    expect(await registry(w.home)).toEqual({});
  });
});

describe("removing", () => {
  test("drops the entry and its packages, keeps what runs and the data folder", async () => {
    const w = await world(undefined, { keptBuilds: true });
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    await secondVersion(w);
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    const entry = (await registry(w.home)).greeter;
    const data = join(w.home, "quarks", "greeter");
    await mkdir(data, { recursive: true });
    await writeFile(join(data, "kept.json"), "{}");

    await removeQuark(w.home, {
      id: "greeter",
      installation: entry.installation,
      revision: entry.hash,
    });
    expect(await registry(w.home)).toEqual({});
    // The quark host still runs the package until it restarts.
    await w.runQuarks(InstalledQuarks.use((quarks) => quarks.collectPackages([entry.hash])));
    expect(await packages(w.home)).toEqual([entry.hash]);
    await w.runQuarks(InstalledQuarks.use((quarks) => quarks.collectPackages([])));
    expect(await packages(w.home)).toEqual([]);
    expect(await readFile(join(data, "kept.json"), "utf8")).toBe("{}");
    expect(
      (
        await failure(
          removeQuark(w.home, {
            id: "greeter",
            installation: entry.installation,
            revision: entry.hash,
          }),
        )
      ).code,
    ).toBe("QUARK_CHANGED");
  });
});

describe("quitting", () => {
  /** An installer whose builds' processes are counted: those still running
   * once `stop` returns, and any started after. */
  function counted(w: Awaited<ReturnType<typeof world>>) {
    const running = new Set<number>();
    const late: number[] = [];
    let stopped = false;
    let started = () => {};
    const building = new Promise<void>((resolve) => {
      started = resolve;
    });
    const installer = installerOn({
      home: w.home,
      ...buildEnvironment,
      track: (pid) => {
        if (stopped) late.push(pid);
        running.add(pid);
        started();
        return () => running.delete(pid);
      },
      installed: () => loadInstalledQuarks(w.home),
    });
    const stop = async () => {
      await installer.stop();
      stopped = true;
      return [...running];
    };
    return { installer, stop, late, building };
  }

  test("an install asked as Matter quits, or after, builds nothing once quitting is done", async () => {
    const w = await world();
    const { installer, stop, late } = counted(w);
    const folder = join(w.work, "greeter");
    // Still reading its quark.json as quitting begins.
    const asked = installer.installFolder(folder, { by: "person" });
    let answered = false;
    const answer = () => {
      answered = true;
    };
    void asked.then(answer, answer);
    expect(await stop()).toEqual([]);
    expect(answered).toBe(true);
    // Ended with Matter, which is no failure of the install's: no code.
    expect(await failure(asked)).not.toHaveProperty("code");
    await expect(installer.installFolder(folder, { by: "person" })).rejects.toThrow();
    expect(late).toEqual([]);
    expect(await registry(w.home)).toEqual({});
  });

  test("quitting ends the install building and the one after it, and ends once both have", async () => {
    const w = await world();
    const { installer, stop, late, building } = counted(w);
    const folder = join(w.work, "greeter");
    const first = failure(installer.installFolder(folder, { by: "person" }));
    await building;
    const second = failure(installer.installFolder(folder, { by: "person" }));
    expect(await stop()).toEqual([]);
    // Both ended with Matter, which is no failure of theirs: no code.
    expect(await first).not.toHaveProperty("code");
    expect(await second).not.toHaveProperty("code");
    expect(late).toEqual([]);
    expect(await registry(w.home)).toEqual({});
  });
});

test("a Git source is taken as written or refused, and a blank field is its default", () => {
  expect(
    gitSourceInput({ url: "git@bitbucket.org:org/repo.git", ref: "main", path: "quarks/reports" }),
  ).toEqual({ url: "git@bitbucket.org:org/repo.git", ref: "main", path: "quarks/reports" });
  expect(gitSourceInput({ url: "git@github.com:o/r.git", ref: " ", path: "" })).toEqual({
    url: "git@github.com:o/r.git",
  });
  expect(() => gitSourceInput({ url: "--upload-pack=evil" })).toThrow();
  expect(() => gitSourceInput({ url: "git@h:o/r.git", path: "../up" })).toThrow();
  // The URL is saved as written: a token in it, even as its user name, is
  // refused; SSH's user name is a login, never a secret.
  for (const url of [
    "https://me:s3cret@bitbucket.org/o/r.git",
    "https://ghp_token@github.com/o/r.git",
    "http://me@example.com/o/r.git",
    "ssh://git:s3cret@example.com/o/r.git",
  ])
    expect(() => gitSourceInput({ url })).toThrow();
  for (const url of ["git@bitbucket.org:o/r.git", "ssh://git@example.com/o/r.git"])
    expect(gitSourceInput({ url })).toEqual({ url });
  // Git's transport::address form carries an address Matter can't read for a
  // token, and a transport Matter doesn't know may run anything: both refused.
  for (const url of [
    "https::https://ghp_token@github.com/o/r.git",
    "ext::ssh -i key example.com %S 'o/r.git'",
    "fd::17",
    "gopher://example.com/o/r.git",
    "o/r.git",
  ])
    expect(() => gitSourceInput({ url }), url).toThrow();
  for (const url of [
    "https://github.com/o/r.git",
    "file:///srv/r.git",
    resolve("r.git"),
    // An IPv6 host has colons of its own.
    "ssh://git@[::1]/r.git",
    "https://[2001:db8::1]/r.git",
  ])
    expect(gitSourceInput({ url })).toEqual({ url });
  // A ref or folder is taken as written or refused, never made another.
  expect(() => gitSourceInput({ url: "git@h:o/r.git", ref: "release/" })).toThrow();
  expect(() => gitSourceInput({ url: "git@h:o/r.git", path: "/watch" })).toThrow();
});

test("a repository on this computer is taken by its path exactly, whatever its names hold", () => {
  // The path as each system writes it, read by that system's own rule.
  for (const [url, absolute] of [
    ["/Users/First Last/repo.git", posix.isAbsolute],
    ["/home/me/c#/what?/a::b/repo.git", posix.isAbsolute],
    ["C:\\Users\\First Last\\repo.git", win32.isAbsolute],
    ["\\\\server\\My Share\\c#\\repo.git", win32.isAbsolute],
  ] as const)
    expect(gitRemoteRefusal(url, absolute), url).toBeUndefined();
  // Anywhere else those are no names: a URL with a space, a query or a
  // fragment, and a path of another system's.
  for (const [url, absolute] of [
    ["https://example.com/First Last/repo.git", posix.isAbsolute],
    ["git@example.com:First Last/repo.git", posix.isAbsolute],
    ["https://example.com/o/r.git?ref=main", posix.isAbsolute],
    ["C:\\Users\\First Last\\repo.git", posix.isAbsolute],
    // A line of its own in what Git prints, or an option to it, is no path.
    ["/Users/First\nLast/repo.git", posix.isAbsolute],
    ["-/repo.git", posix.isAbsolute],
  ] as const)
    expect(gitRemoteRefusal(url, absolute), url).toEqual(expect.any(String));
  const url = resolve("a folder/c#/repo.git");
  expect(gitSourceInput({ url })).toEqual({ url });
});

test("a repository whose path holds a space is read and reviewed as any other", async () => {
  const w = await world("shared quarks of mine");
  expect(w.url).toContain(" ");
  const review = await w.installer.prepare({ url: w.url, path: "greeter" });
  expect(review).toMatchObject({ quark: { id: "greeter" }, source: { url: w.url } });
});

test("an agent's install sources follow the installer's rules at separate boundaries", () => {
  const readGit = Schema.decodeUnknownResult(quarkInstallInputSchema, {
    onExcessProperty: "error",
  });
  const readFolder = Schema.decodeUnknownResult(quarkInstallFolderInputSchema, {
    onExcessProperty: "error",
  });
  expect(Result.isSuccess(readGit({ url: "git@h:o/r.git", ref: "--help" }))).toBe(false);
  expect(
    Schema.decodeUnknownSync(quarkInstallInputSchema)({
      url: "git@h:o/r.git",
      ref: "v1.2",
    }),
  ).toEqual({ url: "git@h:o/r.git", ref: "v1.2" });
  expect(Result.isSuccess(readGit({ url: "git@h:o/r.git", folder: "/work/q" }))).toBe(false);
  expect(Result.isSuccess(readGit({}))).toBe(false);
  expect(Result.isSuccess(readFolder({}))).toBe(false);
  const commit = "a".repeat(40);
  expect(
    Schema.decodeUnknownSync(quarkInstallFolderInputSchema)({
      folder: "/work/q",
      upstream: commit,
    }),
  ).toEqual({ folder: "/work/q", upstream: commit });
  expect(Result.isSuccess(readGit({ url: "git@h:o/r.git", upstream: commit }))).toBe(false);
  expect(Result.isSuccess(readFolder({ folder: "/work/q", replace: true, upstream: commit }))).toBe(
    false,
  );
});
