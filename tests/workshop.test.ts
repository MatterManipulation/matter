import { cp, mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { workshopOf } from "../src/home/conversation-files.ts";
import { quarkGuide } from "../src/quark-host/quark-guide.ts";
import { type Problem, problemOf } from "../src/sdk/errors.ts";
import { loadInstalledQuarks } from "./home.ts";
import { buildEnvironment, testHost } from "./host-fixture.ts";
import { installerOn, keepWorkshop } from "./installer-services.ts";
import { tempFolder } from "./temp-folder.ts";
import { EXAMPLES, workshop } from "./workshop-fixture.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test("every example installs and runs in Matter, the provider before its consumer", async () => {
  const { home } = await workshop();
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  const examples = EXAMPLES.filter((name) => name !== "provider" && name !== "appearance");
  for (const name of ["provider", ...examples])
    await installer.installFolder(join(workshopOf(home), "examples", name), { by: "person" });
  // No key is kept yet, as in a new home.
  const host = testHost(await loadInstalledQuarks(home), home, { secrets: async () => null });
  cleanups.push(() => host.dispose());
  await host.start();
  expect(
    Object.fromEntries(
      host.state.quarks.map((quark) => [quark.manifest.id, quark.error ?? quark.status]),
    ),
  ).toEqual({
    "example-agents": "ready",
    "example-consumer": "ready",
    "example-gluons": "ready",
    "example-notify": "ready",
    "example-palette": "ready",
    "example-provider": "ready",
    "example-settings": "ready",
    "example-shortcuts": "ready",
    "example-stored": "ready",
    "example-theme": "ready",
    "example-tools": "ready",
    "example-views": "ready",
    "example-watch": "ready",
    starter: "ready",
  });
});

test("a quark builds against Matter's runtime packages alone, under pnpm dev as in the app", async () => {
  const { home, folder } = await workshop();
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  const quark = join(folder, "stash");
  await cp(join(folder, "examples", "starter"), quark, { recursive: true });
  const backend = join(quark, "src", "index.ts");
  const code = await readFile(backend, "utf8");
  await installer.installFolder(quark, { by: "person" });
  // A native module Matter supplies no copy of: the quark depends on it itself.
  await writeFile(backend, `import Database from "better-sqlite3";\nvoid Database;\n${code}`);
  await expect(installer.installFolder(quark, { by: "person" })).rejects.toMatchObject({
    code: "QUARK_BUILD_FAILED",
    detail: { report: expect.stringContaining("better-sqlite3") },
  });
  // The checkout's own tooling, which the app doesn't ship: no quark builds on it.
  await writeFile(backend, `import { diffLines } from "diff";\nvoid diffLines;\n${code}`);
  await expect(installer.installFolder(quark, { by: "person" })).rejects.toMatchObject({
    code: "QUARK_BUILD_FAILED",
    detail: { report: expect.stringContaining("'diff'") },
  });
  expect(await readdir(join(folder, "node_modules"))).not.toContain("diff");
});

test("an install builds a consumer against the installed provider, never the package file its package.json names", async () => {
  const { home, folder } = await workshop();
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  const consumer = join(folder, "tally");
  await cp(join(folder, "examples", "consumer"), consumer, { recursive: true });
  // What npm installs from the provider's package file: its contract, with
  // one export the installed provider's lacks.
  const packed = join(consumer, "node_modules", "@matter", "example-provider");
  await mkdir(packed, { recursive: true });
  const contract = await readFile(join(folder, "examples", "provider", "public", "counter.ts"));
  await writeFile(join(packed, "counter.ts"), `${contract}\nexport const onlyPacked = 1;\n`);
  await writeFile(
    join(packed, "package.json"),
    JSON.stringify({
      name: "@matter/example-provider",
      type: "module",
      exports: { "./counter": "./counter.ts" },
      matterQuark: "example-provider",
    }),
  );
  await writeFile(
    join(consumer, "package.json"),
    JSON.stringify({ dependencies: { "@matter/example-provider": "file:../counter.tgz" } }),
  );
  await writeFile(join(consumer, "package-lock.json"), JSON.stringify({ packages: {} }));
  const backend = join(consumer, "src", "index.ts");
  const code = await readFile(backend, "utf8");
  await writeFile(
    backend,
    `import { onlyPacked } from "@matter/example-provider/counter";\nvoid onlyPacked;\n${code}`,
  );
  // Not installed, the provider has no title Matter knows: the person reads its quark's ID.
  await expect(installer.installFolder(consumer, { by: "person" })).rejects.toMatchObject({
    code: "PROVIDER_MISSING",
    message: "It needs the example-provider quark, which isn't installed or isn't working",
  });
  await installer.installFolder(join(folder, "examples", "provider"), { by: "person" });
  // A path the running provider's contract doesn't have is the quark's own error.
  await writeFile(
    backend,
    `import { nope } from "@matter/example-provider/nope";\nvoid nope;\n${code}`,
  );
  await expect(installer.installFolder(consumer, { by: "person" })).rejects.toMatchObject({
    code: "QUARK_BUILD_FAILED",
  });
  await writeFile(
    backend,
    `import { onlyPacked } from "@matter/example-provider/counter";\nvoid onlyPacked;\n${code}`,
  );
  await expect(installer.installFolder(consumer, { by: "person" })).rejects.toMatchObject({
    code: "QUARK_BUILD_FAILED",
    detail: { report: expect.stringContaining("onlyPacked") },
  });
  await writeFile(backend, code);
  await installer.installFolder(consumer, { by: "person" });
});

test("the agent's own folders stay as they were, and Matter's are made again", async () => {
  const { folder, failures, kept } = await workshop(async (folder) => {
    await mkdir(join(folder, "mine"));
    await writeFile(join(folder, "mine", "quark.json"), "{}");
    // What a Matter that crashed while making the workshop left.
    await mkdir(join(folder, ".matter-staging-left"));
  });
  expect(failures).toEqual([]);
  await writeFile(join(folder, "examples", "views", "quark.json"), "edited in place");
  await kept.start([]);
  expect(await readFile(join(folder, "mine", "quark.json"), "utf8")).toBe("{}");
  expect(await readFile(join(folder, "examples", "views", "quark.json"), "utf8")).toContain(
    "example-views",
  );
  expect((await readdir(folder)).sort()).toEqual(["examples", "mine", "node_modules"]);
});

test("an examples folder that isn't Matter's stays, and the packages are made all the same", async () => {
  const { folder, failures } = await workshop(async (folder) => {
    await mkdir(join(folder, "examples"));
    await writeFile(join(folder, "examples", "quark.json"), "{}");
  });
  expect(failures).toMatchObject([
    { code: "EXAMPLES_OCCUPIED", report: expect.stringContaining(join(folder, "examples")) },
  ]);
  expect(await readdir(join(folder, "examples"))).toEqual(["quark.json"]);
  expect(await readdir(join(folder, "node_modules", ".bin"))).toContain("tsc");
});

test("a workshop linked to a folder elsewhere is left as it is", async () => {
  const root = await tempFolder("workshop");
  // The person's own repository, with packages of its own.
  const repository = join(root, "repository");
  await mkdir(join(repository, "node_modules", "left-pad"), { recursive: true });
  const home = join(root, "home");
  await mkdir(home);
  await symlink(repository, workshopOf(home), process.platform === "win32" ? "junction" : "dir");
  const failures: Problem[] = [];
  const kept = keepWorkshop(
    home,
    { matter: resolve("."), node: process.execPath, packages: buildEnvironment.packages },
    (error) => failures.push(problemOf(error)),
  );
  await kept.start([]);
  await kept.changed([]);
  expect(failures).toMatchObject([
    { code: "WORKSHOP_LINKED", report: expect.stringContaining(workshopOf(home)) },
  ]);
  expect(await readdir(join(repository, "node_modules"))).toEqual(["left-pad"]);
  expect(await readdir(repository)).toEqual(["node_modules"]);
});

test("a provider installed after the start is importable in the workshop once its packages are made again", async () => {
  const { home, folder, kept, packages } = await workshop();
  // A provider of the agent's own, copied from the example as the guide says.
  const tally = join(folder, "tally");
  await cp(join(folder, "examples", "provider"), tally, { recursive: true });
  for (const file of ["quark.json", "public/package.json", "public/counter.ts", "src/index.ts"]) {
    const path = join(tally, file);
    await writeFile(path, (await readFile(path, "utf8")).replaceAll("example-provider", "tally"));
  }
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  await installer.installFolder(tally, { by: "person" });
  const contract = join(folder, "node_modules", "@matter", "tally", ".kit", "counter.ts");
  await expect(readFile(contract, "utf8")).rejects.toThrow();
  await kept.changed(await loadInstalledQuarks(home));
  expect(await readFile(contract, "utf8")).toContain('name: "counter"');
  const borrowed = await realpath(contract);
  const original = await readFile(borrowed, "utf8");
  await writeFile(join(tally, "public/counter.ts"), `${original}\n// revised contract\n`);
  await installer.installFolder(tally, { by: "person" });
  await kept.changed(await loadInstalledQuarks(home));
  expect(await realpath(contract)).not.toBe(borrowed);
  expect(await readFile(borrowed, "utf8")).toBe(original);
  expect(await readFile(contract, "utf8")).toContain("revised contract");
  expect(await readdir(join(packages, "@matter"))).not.toContain("tally");
  // A running editor's borrowed path survives changes; the next start
  // bounds the cache to the current and previous published generations.
  await writeFile(join(tally, "public/counter.ts"), `${original}\n// third revision\n`);
  await installer.installFolder(tally, { by: "person" });
  await kept.changed(await loadInstalledQuarks(home));
  expect((await readdir(join(home, "development"))).length).toBeGreaterThan(2);
  await kept.start(await loadInstalledQuarks(home));
  expect((await readdir(join(home, "development"))).length).toBe(2);
  await expect(readFile(borrowed, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(contract, "utf8")).toContain("third revision");
});

test("changing quarks never reads an app that was replaced after startup", async () => {
  const matter = await tempFolder("replaced-matter");
  for (const folder of ["templates", "quarks"])
    await cp(resolve(folder), join(matter, folder), {
      recursive: true,
      filter: (path) => !path.includes("node_modules") && !path.includes(".matter-build"),
    });
  const { kept, failures, packages } = await workshop(undefined, matter);
  await rm(matter, { recursive: true });
  await kept.changed([]);
  expect(failures).toEqual([]);
  expect(JSON.parse(await readFile(join(packages, "@matter/sdk/package.json"), "utf8")).name).toBe(
    "@matter/sdk",
  );
});

test("the guide names every example in the workshop, and no other", async () => {
  const { home, folder } = await workshop();
  const guide = quarkGuide({ home });
  const text = Object.keys(guide.topics)
    .map((topic) => guide.read(topic as keyof typeof guide.topics))
    .join("\n");
  const named = new Set([...text.matchAll(/examples\/([a-z-]+)/g)].map((match) => match[1]));
  const placed = (await readdir(join(folder, "examples"))).filter((name) => !name.startsWith("."));
  expect([...named].sort()).toEqual(placed);
});

test("the guide's window topic names what a view gives its window to draw", () => {
  const text = quarkGuide({ home: "/home" }).read("window");
  for (const part of ["WindowActions", "WindowDock"]) expect(text).toContain(part);
});

test("a start keeps the generation selected last before it, one the workshop took up again included", async () => {
  const { home, folder, kept } = await workshop();
  const generations = () => readdir(join(home, "development"));
  const [first] = await generations();
  const tally = join(folder, "tally");
  await cp(join(folder, "examples", "provider"), tally, { recursive: true });
  for (const file of ["quark.json", "public/package.json", "public/counter.ts", "src/index.ts"]) {
    const path = join(tally, file);
    await writeFile(path, (await readFile(path, "utf8")).replaceAll("example-provider", "tally"));
  }
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  await installer.installFolder(tally, { by: "person" });
  // With Tally a generation of its own, then without it the first again.
  await kept.changed(await loadInstalledQuarks(home));
  expect(await generations()).toHaveLength(2);
  await kept.changed([]);
  expect(await generations()).toHaveLength(2);
  // A start into a third keeps the first, selected last before it.
  await writeFile(join(tally, "public/counter.ts"), "// revised\n", { flag: "a" });
  await installer.installFolder(tally, { by: "person" });
  await kept.start(await loadInstalledQuarks(home));
  const after = await generations();
  expect(after).toHaveLength(2);
  expect(after).toContain(first);
});

test("a workshop stopped as Matter quits makes nothing more and reports no failure", async () => {
  const home = join(await tempFolder("workshop-stopped"), "home");
  const failures: Problem[] = [];
  const stop = new AbortController();
  stop.abort();
  const kept = keepWorkshop(
    home,
    { matter: resolve("."), node: process.execPath, packages: buildEnvironment.packages },
    (error) => failures.push(problemOf(error)),
  );
  // Interrupted, which is no failure: nothing is said, and nothing made.
  await kept.start([], stop.signal).catch(() => {});
  expect(failures).toEqual([]);
  expect(await readdir(workshopOf(home)).catch(() => [])).toEqual([]);
});
