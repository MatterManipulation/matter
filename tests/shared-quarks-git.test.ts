import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, test } from "vitest";
import { packageRuntime } from "../src/installer/package-runtime.ts";
import { Repositories } from "../src/installer/repositories.ts";
import { identityOf } from "../src/quark-host/identity.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { loadInstalledQuarks, removeQuark } from "./home.ts";
import { buildEnvironment, testHost } from "./host-fixture.ts";
import { installerOn } from "./installer-services.ts";
import {
  cleanups,
  lockPackages,
  packages,
  registry,
  secondVersion,
  world,
} from "./shared-quarks-world.ts";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("installing a quark from Git", () => {
  test("is built again at the commit it records, however its branch moved", async () => {
    const w = await world();
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    await secondVersion(w);
    const [before] = await loadInstalledQuarks(w.home);
    if (!before) throw new Error("Nothing installed");
    const next = installerOn({
      home: w.home,
      ...buildEnvironment,
      installed: () => loadInstalledQuarks(w.home),
    });
    cleanups.push(() => next.leave());
    expect(await next.rebuild(before)).toMatchObject({
      version: "1.0.0",
      runtime: packageRuntime(),
    });
    const [after] = await loadInstalledQuarks(w.home);
    expect(after).toMatchObject({ installation: before.installation, source: before.source });
  });

  test("resolves the ref to a commit, builds it, stores that package with its source, and it activates", async () => {
    const w = await world();
    const review = await w.installer.prepare({ url: w.url, path: "greeter" });
    expect(review).toMatchObject({
      kind: "install",
      quark: { id: "greeter", title: "Greeter", version: "1.0.0" },
      source: { kind: "git", url: w.url, ref: "main", path: "greeter", commit: w.first },
      permissions: [],
    });
    // Nothing is installed until the person accepts.
    expect(await registry(w.home)).toEqual({});
    expect(await packages(w.home)).toEqual([]);

    await w.installer.accept(review.id);
    const entry = (await registry(w.home)).greeter;
    expect(entry.source).toEqual({
      kind: "git",
      url: w.url,
      ref: "main",
      path: "greeter",
      commit: w.first,
      tree: w.run("rev-parse", "HEAD:greeter"),
    });
    expect(await packages(w.home)).toEqual([entry.hash]);
    // The built package is kept, and the files to build it again; the fetched source is gone.
    expect(await readdir(w.home)).toEqual(["cache", "installed.json", "packages"]);
    // The review's copy of the source went with the review; its folder stays, empty.
    expect(await readdir(join(w.home, "cache"))).toEqual(["installed", "reviews"]);
    expect(await readdir(join(w.home, "cache", "reviews"))).toEqual([]);

    const installed = await loadInstalledQuarks(w.home);
    expect(installed[0]?.error).toBeUndefined();
    const host = testHost(installed, w.home);
    cleanups.push(() => host.dispose());
    await host.start();
    expect(host.state.quarks[0]).toMatchObject({ status: "ready", manifest: { id: "greeter" } });
  });

  test("reviews open side by side, as two windows show them, each accepted or closed on its own", async () => {
    const w = await world(undefined, { keptBuilds: true });
    const [first, second] = await Promise.all([
      w.installer.prepare({ url: w.url, path: "greeter" }),
      w.installer.prepare({ url: w.url, path: "greeter" }),
    ]);
    // Accepting one neither closes the other nor is stopped by it.
    await expect(w.installer.accept(first.id)).resolves.toMatchObject({ id: "greeter" });
    expect(await readdir(second.folder)).toContain("quark.json");
    // Still open: accepting it is refused for what changed since, before it builds.
    const built = w.builds.started;
    await expect(w.installer.accept(second.id)).rejects.toMatchObject({ code: "QUARK_CHANGED" });
    expect(w.builds.started).toBe(built);
    // Nothing fetched is left behind.
    expect(await readdir(w.home)).toEqual(["cache", "installed.json", "packages"]);
    // The review's copy of the source went with the review; its folder stays, empty.
    expect(await readdir(join(w.home, "cache"))).toEqual(["installed", "reviews"]);
    expect(await readdir(join(w.home, "cache", "reviews"))).toEqual([]);
  });

  test("a review from a repository Matter keeps a copy of, as a marketplace's, fetches from that copy", async () => {
    const w = await world();
    const main = { url: w.url, ref: "main" };
    await w.runQuarks(
      Repositories.use((repositories) =>
        Effect.flatMap(repositories.resolve(main), (resolved) => repositories.at(main, resolved)),
      ),
    );
    // The host still names the commit, but could no longer send it.
    await rm(join(w.url, "objects"), { recursive: true });
    await mkdir(join(w.url, "objects", "pack"), { recursive: true });
    const review = await w.installer.prepare({ url: w.url, path: "greeter" });
    expect(review).toMatchObject({ source: { commit: w.first }, quark: { id: "greeter" } });
  });

  test("is built again from Matter's copy of its repository, which holds its files, asking no host", async () => {
    const w = await world();
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    const [before] = await loadInstalledQuarks(w.home);
    if (!before) throw new Error("Nothing installed");
    // The repository moved on beside the quark, and Matter's copy, as a
    // marketplace's, holds only its newest commit.
    await writeFile(join(w.work, "README.md"), "Quarks\n");
    w.publish("A readme");
    const main = { url: w.url, ref: "main" };
    await w.runQuarks(
      Repositories.use((repositories) =>
        Effect.flatMap(repositories.resolve(main), (resolved) => repositories.at(main, resolved)),
      ),
    );
    // The host can't be reached.
    await rm(w.url, { recursive: true });
    const next = installerOn({
      home: w.home,
      ...buildEnvironment,
      installed: () => loadInstalledQuarks(w.home),
    });
    cleanups.push(() => next.leave());
    expect(await next.rebuild(before)).toMatchObject({ id: "greeter", version: "1.0.0" });
    const [after] = await loadInstalledQuarks(w.home);
    expect(after).toMatchObject({ installation: before.installation, source: before.source });
  });

  test("installed from a repository Matter keeps no copy of, is built again with its host gone", async () => {
    const w = await world();
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    const [before] = await loadInstalledQuarks(w.home);
    if (!before) throw new Error("Nothing installed");
    // No marketplace lists it, so Matter reads no copy of the repository.
    expect(await readdir(join(w.home, "cache", "repositories")).catch(() => [])).toEqual([]);
    await rm(w.url, { recursive: true });
    const next = installerOn({
      home: w.home,
      ...buildEnvironment,
      installed: () => loadInstalledQuarks(w.home),
    });
    cleanups.push(() => next.leave());
    expect(await next.rebuild(before)).toMatchObject({ id: "greeter", runtime: packageRuntime() });
  });

  test("keeps the files of the version installed, and drops them with the quark", async () => {
    const w = await world(undefined, { keptBuilds: true });
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    await w.manifest((value) => {
      value.version = "1.1.0";
    });
    w.publish("Greeter 1.1.0");
    await w.installer.accept((await w.installer.prepareUpdate("greeter")).id);
    const [greeter] = await loadInstalledQuarks(w.home);
    if (greeter?.source.kind !== "git") throw new Error("Not from Git");
    const stores = () => readdir(join(w.home, "cache", "installed"));
    // Each version installed was kept; the one before goes.
    expect(await stores()).toHaveLength(2);
    const collect = () => w.runQuarks(Repositories.use((repositories) => repositories.collect));
    await collect();
    expect(await stores()).toEqual([`${greeter.source.tree}.tar`]);
    // Removed, nothing of it stays.
    await removeQuark(w.home, identityOf(greeter));
    await collect();
    expect(await stores()).toEqual([]);
  });

  test("built again from a marketplace's copy that holds its files under a newer commit, keeps them for the next", async () => {
    const w = await world();
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    const [before] = await loadInstalledQuarks(w.home);
    if (before?.source.kind !== "git") throw new Error("Not from Git");
    // As before this Matter kept installed files: none kept, and a copy that
    // holds the quark's tree under a newer commit only.
    await rm(join(w.home, "cache", "installed"), { recursive: true });
    await writeFile(join(w.work, "README.md"), "Quarks\n");
    w.publish("A readme");
    const main = { url: w.url, ref: "main" };
    await w.runQuarks(
      Repositories.use((repositories) =>
        Effect.flatMap(repositories.resolve(main), (resolved) => repositories.at(main, resolved)),
      ),
    );
    await rm(w.url, { recursive: true });
    const again = () => {
      const next = installerOn({
        home: w.home,
        ...buildEnvironment,
        installed: () => loadInstalledQuarks(w.home),
      });
      cleanups.push(() => next.leave());
      return next;
    };
    await again().rebuild(before);
    expect(await readdir(join(w.home, "cache", "installed"))).toEqual([
      `${before.source.tree}.tar`,
    ]);
    // The copy goes too: the files kept still build it.
    await rm(join(w.home, "cache", "repositories"), { recursive: true });
    const [after] = await loadInstalledQuarks(w.home);
    if (!after) throw new Error("Nothing installed");
    expect(await again().rebuild(after)).toMatchObject({ runtime: packageRuntime() });
  });

  test("one Matter builds again that fails before it builds, as for want of its host, says why on the card", async () => {
    const w = await world(undefined, { keptBuilds: true });
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    const [before] = await loadInstalledQuarks(w.home);
    if (!before) throw new Error("Nothing installed");
    // Nothing kept, and the host gone.
    await rm(join(w.home, "cache", "installed"), { recursive: true });
    await rm(w.url, { recursive: true });
    const next = installerOn({
      home: w.home,
      ...buildEnvironment,
      installed: () => loadInstalledQuarks(w.home),
    });
    cleanups.push(() => next.leave());
    await expect(next.rebuild(before)).rejects.toMatchObject({ code: expect.any(String) });
    const [failure] = next.failed;
    expect(failure).toMatchObject({ quark: "greeter", kind: "rebuild" });
    // The person reads no tool's words; git's own stay behind it, for agents.
    expect(failure?.reason).not.toContain(w.url);
    expect(failure?.problem.message).not.toContain(w.url);
    expect(failure?.problem.report).toContain(w.url);
    // Failing the same way again, it is the same failure: one dismissed stays so.
    await expect(next.rebuild(before)).rejects.toMatchObject({ code: failure?.problem.code });
    expect(next.failed).toEqual([failure]);
  });

  test("a rebuild of a quark the person updated meanwhile builds nothing and fails nothing", async () => {
    const w = await world(undefined, { keptBuilds: true });
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    const [stale] = await loadInstalledQuarks(w.home);
    if (!stale) throw new Error("Nothing installed");
    await w.manifest((value) => {
      value.version = "1.1.0";
    });
    w.publish("Greeter 1.1.0");
    await w.installer.accept((await w.installer.prepareUpdate("greeter")).id);
    const next = installerOn({
      home: w.home,
      ...buildEnvironment,
      installed: () => loadInstalledQuarks(w.home),
    });
    cleanups.push(() => next.leave());
    await expect(next.rebuild(stale)).rejects.toMatchObject({ code: "QUARK_CHANGED" });
    expect(next.failed).toEqual([]);
  });

  test("a version written for a newer kit than this Matter's is no update to take, says so, and isn't reviewed", async () => {
    const w = await world(undefined, { keptBuilds: true });
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    await w.manifest((value) => {
      value.version = "1.1.0";
      value.kit = "2999.01.01.00";
      // A field this Matter doesn't know: the update check reads kit first.
      value.future = true;
    });
    w.publish("Greeter for a newer Matter");
    await w.installer.refresh();
    // The quark keeps running as it is, and its update says it needs a newer Matter.
    expect(w.installer.updateFor("greeter")).toEqual({ newer: { version: "1.1.0" } });
    await expect(w.installer.prepare({ url: w.url, path: "greeter" })).rejects.toMatchObject({
      code: "QUARK_NEEDS_NEWER_MATTER",
    });
    // Written for this kit, it is one.
    await w.manifest((value) => {
      value.kit = KIT;
      delete value.future;
    });
    const current = w.publish("Greeter for this Matter");
    await w.installer.refresh();
    expect(w.installer.updateFor("greeter")).toEqual({ commit: current, version: "1.1.0" });
  });

  test("an update shows what changed and installs the new commit", async () => {
    const w = await world();
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    const before = (await registry(w.home)).greeter;
    const second = await secondVersion(w);

    await w.installer.refresh();
    expect(w.installer.updateFor("greeter")).toEqual({ commit: second, version: "1.1.0" });
    // Every window hears what the check found as it ends.
    expect(w.announced.at(-1)).toEqual({ commit: second, version: "1.1.0" });
    const review = await w.installer.prepare({ url: w.url, path: "greeter" });
    expect(review.kind).toBe("update");
    expect(review.changes).toEqual({
      version: { from: "1.0.0", to: "1.1.0" },
      permissionsAdded: [{ id: "greet", title: "Greet as you" }],
      permissionsRemoved: [],
    });
    await w.installer.accept(review.id);
    const after = (await registry(w.home)).greeter;
    expect(after).toMatchObject({ installation: before.installation, source: { commit: second } });
    expect(w.installer.updateFor("greeter")).toBeUndefined();

    // The new tool is there, and Matter holds it until the person turns on its switch.
    const host = testHost(await loadInstalledQuarks(w.home), w.home);
    cleanups.push(() => host.dispose());
    await host.start();
    await expect(host.query("matter_greeter_greet", { name: "Ada" })).rejects.toMatchObject({
      code: "PERMISSION_OFF",
    });
    host.setPermissions({
      installations: {
        [(await loadInstalledQuarks(w.home)).find((quark) => quark.manifest.id === "greeter")
          ?.installation ?? "missing"]: { greet: true },
      },
      seeWindows: true,
    });
    expect(JSON.stringify(await host.query("matter_greeter_greet", { name: "Ada" }))).toContain(
      "Hello, Ada",
    );
  });

  test("packages it keeps out of its bundle travel in its package, each with the versions it needs, shared ones once", async () => {
    const w = await world();
    await secondVersion(w);
    const vendor = join(w.work, "greeter", "vendor");
    const write = async (folder: string, files: Record<string, string>) => {
      await mkdir(join(vendor, folder), { recursive: true });
      for (const [file, text] of Object.entries(files))
        await writeFile(join(vendor, folder, file), text);
    };
    // greeting-word 1 for salutation and 2 for the quark; one lexicon for both.
    await write("lexicon", {
      "package.json": JSON.stringify({ name: "lexicon", version: "1.0.0", main: "index.js" }),
      "index.js": "exports.shared = {};\n",
      // A compiled addon: what depends on lexicon stays out of the bundle with it.
      "lexicon.node": "",
    });
    const word = (version: string, text: string) => ({
      "package.json": JSON.stringify({
        name: "greeting-word",
        version,
        main: "index.js",
        dependencies: { lexicon: "file:../lexicon" },
      }),
      "index.js": `exports.word = ${JSON.stringify(text)};\nexports.lexicon = require("lexicon").shared;\n`,
      "index.d.ts": "export declare const word: string;\nexport declare const lexicon: object;\n",
    });
    await write("greeting-word-1", word("1.0.0", "Bonjour"));
    await write("greeting-word-2", word("2.0.0", "Hello"));
    await write("salutation", {
      "package.json": JSON.stringify({
        name: "salutation",
        version: "1.0.0",
        main: "index.js",
        dependencies: { "greeting-word": "file:../greeting-word-1", lexicon: "file:../lexicon" },
      }),
      "index.js":
        'exports.word = require("greeting-word").word;\nexports.lexicon = require("lexicon").shared;\n',
      "index.d.ts": "export declare const word: string;\nexport declare const lexicon: object;\n",
    });
    await writeFile(
      join(w.work, "greeter", "package.json"),
      JSON.stringify({
        dependencies: {
          salutation: "file:./vendor/salutation",
          "greeting-word": "file:./vendor/greeting-word-2",
        },
      }),
    );
    await w.edit(
      "src/index.ts",
      (text) =>
        `import { lexicon, word } from "salutation";\nimport { lexicon as ownLexicon, word as own } from "greeting-word";\n${text.replace('greeting: "Hello"', 'greeting: word + " (" + own + ")" + (lexicon === ownLexicon ? "" : " twice")')}`,
    );
    lockPackages(join(w.work, "greeter"));
    w.publish("Greeter in two words");
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    // The fetched source is gone, so both come from the installed package.
    const host = testHost(await loadInstalledQuarks(w.home), w.home);
    cleanups.push(() => host.dispose());
    await host.start();
    host.setPermissions({
      installations: {
        [(await loadInstalledQuarks(w.home)).find((quark) => quark.manifest.id === "greeter")
          ?.installation ?? "missing"]: { greet: true },
      },
      seeWindows: true,
    });
    expect(JSON.stringify(await host.query("matter_greeter_greet", { name: "Ada" }))).toContain(
      "Bonjour (Hello), Ada",
    );
  });

  test("a tag or a commit given as the ref has no update to offer", async () => {
    const w = await world(undefined, { keptBuilds: true });
    w.run("tag", "v1");
    w.run("push", "-q", w.url, "v1");
    await w.installer.accept(
      (await w.installer.prepare({ url: w.url, ref: "v1", path: "greeter" })).id,
    );
    await secondVersion(w);
    await w.installer.refresh();
    expect(w.installer.updateFor("greeter")).toBeUndefined();
    expect((await registry(w.home)).greeter.source).toMatchObject({ ref: "v1", commit: w.first });
  });

  test("reinstalling from the same source is an update, never a silent overwrite", async () => {
    const w = await world(undefined, { keptBuilds: true });
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    await secondVersion(w);
    const review = await w.installer.prepare({ url: w.url, path: "greeter" });
    expect(review.kind).toBe("update");
    expect(review.changes?.permissionsAdded).toHaveLength(1);
  });
});
