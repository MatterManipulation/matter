import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import { afterEach, expect, test, vi } from "vitest";
import { readManifest } from "../src/home/registry.ts";
import type { BuildOrigin } from "../src/installer/failures.ts";
import { readSourceText } from "../src/installer/sources.ts";
import { reasonFor } from "../src/installer/status.ts";
import { linkKit } from "../src/sdk/build/links.ts";
import { parseSourceManifest } from "../src/sdk/build/source-manifest.ts";
import { commandLine } from "../src/sdk/commands.ts";
import { compareVersions } from "../src/sdk/date-version.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { KIT, kitAccount } from "../src/sdk/kit-version.ts";
import { parseQuarkSummary } from "../src/sdk/marketplace-schema.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { loadInstalledQuarks } from "./home.ts";
import { buildEnvironment, KIT_COMMAND } from "./host-fixture.ts";
import { built, installerOn } from "./installer-services.ts";
import { kitDeclarations } from "./kit-declarations.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";
import { EXAMPLES, workshop } from "./workshop-fixture.ts";

const execute = promisify(execFile);
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const OLDER = "2026.01.01.00";
/** The kit's public declarations (`kitDeclarations`) as `KIT` was last set for them. */
const DECLARED = {
  kit: "2026.12.22.00",
  declarations: "5d3c1c241e94de59e5b5ce0ccf2007da351c5b45eaad49fda374ac8e0d52b953",
};
const NEWER = "2999.01.01.00";

/** The greeter fixture in a folder of its own, its quark.json changed by `fields`. */
async function greeter(fields: Record<string, unknown>, root?: string) {
  const folder = join(root ?? (await tempFolder("kit-version")), "greeter");
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true, filter: sourceOnly });
  const file = join(folder, "quark.json");
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), ...fields }));
  return folder;
}

test("KIT-CHANGES.md opens on an empty Unreleased and its one kit is this one", async () => {
  const text = await readFile(resolve("src/sdk/KIT-CHANGES.md"), "utf8");
  const sections = text.split(/^## /m).slice(1);
  // Every change to the kit's declarations gets a version: none waits.
  expect(sections[0]?.trim()).toBe("Unreleased");
  const kits = sections
    .map((section) => section.split("\n")[0] ?? "")
    .filter((heading) => heading.startsWith("Kit "));
  // One until Matter's first release. The file merges as a union, so two
  // stamps can leave two headings, whose first may be the older.
  expect(kits).toEqual([`Kit ${KIT}`]);
});

let cachedDeclarations: string | undefined;
const currentDeclarations = () => (cachedDeclarations ??= kitDeclarations(process.cwd()));

test("the kit's version changes with its public declarations", () => {
  // Declarations that changed need a "## Kit" heading in KIT-CHANGES.md and
  // KIT set to it; then record both here.
  expect({ kit: KIT, declarations: currentDeclarations() }).toEqual(DECLARED);
});

test("a field only the host's declarations hold leaves the kit's version where it was", async () => {
  const root = resolve(".");
  const scratch = await tempFolder("matter-kit-host-");
  try {
    await cp(join(root, "src"), join(scratch, "src"), {
      recursive: true,
      filter: (path) => !path.includes("/dist"),
    });
    for (const file of ["tsconfig.json", "effect-diagnostics.json"])
      await cp(join(root, file), join(scratch, file));
    await symlink(join(root, "node_modules"), join(scratch, "node_modules"), "dir");
    // A field of the window's frame and of the quark's scope, both the host's alone.
    const change = async (file: string, from: string, to: string) => {
      const path = join(scratch, file);
      const text = await readFile(path, "utf8");
      expect(text).toContain(from);
      await writeFile(path, text.replace(from, to));
    };
    await change(
      "src/ui/frame.tsx",
      "export interface WindowFrame {\n",
      "export interface WindowFrame {\n  hostOnlyFlag?: boolean;\n",
    );
    await change(
      "src/ui/scope.tsx",
      "  installation: string;\n",
      "  installation: string;\n  hostOnly?: true;\n",
    );
    for (const [file, type] of [
      ["src/ui/location.tsx", "WindowRoute"],
      ["src/ui/conversation/host.ts", "ConversationHost"],
      ["src/ui/gluons/host.ts", "GluonHost"],
      ["src/ui/web-pages.ts", "WebPagesHost"],
    ] as const)
      await change(
        file,
        `export interface ${type} {\n`,
        `export interface ${type} {\n  hostOnly?: true;\n`,
      );
    expect(kitDeclarations(scratch)).toBe(currentDeclarations());
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("guidance names the kit a source names, or says it names none", () => {
  expect(kitAccount({ kit: OLDER })).toContain(`"kit": "${OLDER}"`);
  expect(kitAccount({})).toBe("Its quark.json names no kit");
});

test("each template names a kit it was made for, no later than this one, as any quark does", async () => {
  const sources = EXAMPLES.map((name) =>
    name === "starter"
      ? "templates/quark"
      : name === "appearance" || name === "skills"
        ? `quarks/${name}`
        : `templates/examples/${name}`,
  );
  for (const source of sources) {
    const { kit } = parseSourceManifest(
      JSON.parse(await readFile(resolve(source, "quark.json"), "utf8")),
    );
    expect([source, compareVersions(kit, KIT) <= 0]).toEqual([source, true]);
  }
});

test("every example placed in the workshop is written for this kit", async () => {
  const { folder } = await workshop();
  for (const name of EXAMPLES) {
    const manifest = await readFile(join(folder, "examples", name, "quark.json"), "utf8");
    expect([name, JSON.parse(manifest).kit]).toEqual([name, KIT]);
  }
});

test("a source requires kit as a version, names the exact line to add when missing, and never takes the kit that built it", () => {
  const base = { id: "greeter", title: "Greeter", version: "1", description: "Greets." };
  expect(parseSourceManifest({ ...base, kit: KIT }).kit).toBe(KIT);
  expect(() => parseSourceManifest(base)).toThrow(`kit: is missing. Add "kit": "${KIT}"`);
  expect(() => parseSourceManifest({ ...base, kit: "next" })).toThrow(/yyyy\.mm\.dd\.hh/);
  expect(() => parseSourceManifest({ ...base, kit: KIT, runtime: "1" })).toThrow(
    /runtime is derived/,
  );
});

test("a source written for a newer kit, with a field this Matter doesn't know, is refused as Matter reads it, listed, and refused by the build", async () => {
  const folder = await greeter({ kit: NEWER, future: true });
  await expect(Effect.runPromise(readSourceText(folder))).rejects.toMatchObject({
    code: "QUARK_NEEDS_NEWER_MATTER",
    message: "Needs a newer Matter",
    agentGuidance: expect.stringContaining(KIT),
  });
  const listed = parseQuarkSummary(await readFile(join(folder, "quark.json"), "utf8"));
  expect(listed).toMatchObject({ ok: true, value: { id: "greeter", kit: NEWER } });
  // Under the checkout, so the quark resolves @matter/* as a quark in quarks/ does.
  const root = resolve("artifacts", `kit-version-${randomUUID()}`);
  cleanups.push(() =>
    Effect.runPromise(
      removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    ),
  );
  const source = await greeter({ kit: NEWER, future: true }, root);
  const build = (output: string) =>
    execute(process.execPath, [KIT_COMMAND, "build", source, "--out", output]);
  await expect(build(join(root, "newer"))).rejects.toMatchObject({
    stderr: expect.stringContaining("QUARK_NEEDS_NEWER_MATTER"),
  });
  // Written for an older kit, it builds, and its package records which.
  await writeFile(
    join(source, "quark.json"),
    JSON.stringify({
      ...JSON.parse(await readFile(join(source, "quark.json"), "utf8")),
      future: undefined,
      kit: OLDER,
    }),
  );
  await build(join(root, "older"));
  expect(await Effect.runPromise(readManifest(join(root, "older")))).toMatchObject({ kit: OLDER });
});

test("a source written for an older kit that doesn't build needs an update for this Matter, a folder's changes", async () => {
  const root = await tempFolder("kit-version-install");
  const home = join(root, "home");
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  cleanups.push(() => installer.leave());
  const broken = async (kit: string | undefined) => {
    const folder = await greeter(kit ? { kit } : {}, await tempFolder("kit-version-source"));
    const index = join(folder, "src", "index.ts");
    await writeFile(
      index,
      `${await readFile(index, "utf8")}\nconst broken: string = 3;\nexport { broken };\n`,
    );
    return folder;
  };
  const failure = await installer
    .installFolder(await broken(OLDER), { by: "person" })
    .then(() => undefined, problemOf);
  expect(failure).toMatchObject({
    code: "QUARK_NEEDS_UPDATE",
    report: expect.stringContaining("not assignable"),
  });
  expect(installer.failed).toMatchObject([{ source: { kind: "folder" } }]);
  expect(failure?.agentGuidance).toContain(OLDER);
  expect(failure?.agentGuidance).toContain(KIT);
  expect(failure?.agentGuidance).toContain("matter_quark_guide");
  // A folder's source is brought up to date in place; only a Git source takes an update.
  expect(failure?.agentGuidance).not.toContain(MATTER_TOOLS.quarkInstall);
  // What the card, Settings and the quark's window say of it after an update.
  if (!failure) throw new Error("It built");
  // A folder's needs changes, which Matter's agent makes.
  expect(reasonFor("rebuild", failure)).toBe("It was made for an older Matter and needs changes");
  // Written for this kit, the same failure is the quark's own.
  await expect(installer.installFolder(await broken(KIT), { by: "person" })).rejects.toMatchObject({
    code: "QUARK_BUILD_FAILED",
  });
  // A coded build failure needs an update too, its code kept in the report.
  const nodeInWindow = async (kit: string) => {
    const folder = await greeter({ kit }, await tempFolder("kit-version-window"));
    const ui = join(folder, "ui", "index.tsx");
    await writeFile(ui, `import "node:fs";\n${await readFile(ui, "utf8")}`);
    return folder;
  };
  await expect(
    installer.installFolder(await nodeInWindow(KIT), { by: "person" }),
  ).rejects.toMatchObject({ code: "QUARK_WINDOW_NODE_IMPORT" });
  await expect(
    installer.installFolder(await nodeInWindow(OLDER), { by: "person" }),
  ).rejects.toMatchObject({
    code: "QUARK_NEEDS_UPDATE",
    detail: { report: expect.stringContaining("QUARK_WINDOW_NODE_IMPORT") },
  });
});

test("a source that names no kit is refused with the exact line to add", async () => {
  const root = await tempFolder("kit-version-unnamed");
  const home = join(root, "home");
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  cleanups.push(() => installer.leave());
  const folder = await greeter({ kit: undefined }, root);
  await expect(Effect.runPromise(readSourceText(folder))).rejects.toMatchObject({
    code: "QUARK_MANIFEST_INVALID",
    detail: { report: expect.stringContaining(`"kit": "${KIT}"`) },
  });
  const failure = await installer
    .installFolder(folder, { by: "person" })
    .then(() => undefined, problemOf);
  expect(failure).toMatchObject({
    code: "QUARK_MANIFEST_INVALID",
    report: expect.stringContaining(`"kit": "${KIT}"`),
  });
  const listed = parseQuarkSummary(await readFile(join(folder, "quark.json"), "utf8"));
  expect(listed).toMatchObject({
    ok: false,
    problem: expect.stringContaining(`"kit": "${KIT}"`),
  });
});

test("an older kit's Git commit that doesn't build is brought up to date by its update when installed, and when reviewed is named as the one not to take again", async () => {
  const folder = await greeter(
    { kit: OLDER, version: "2.0.0" },
    await tempFolder("kit-version-origin"),
  );
  const index = join(folder, "src", "index.ts");
  await writeFile(index, `${await readFile(index, "utf8")}\nexport const broken: string = 3;\n`);
  const guidance = (origin: BuildOrigin) =>
    built(buildEnvironment, folder, { origin }).then(
      () => undefined,
      (error: unknown) => problemOf(error),
    );
  const commit = "a".repeat(40);
  const installed = await guidance({ kind: "installed" });
  expect(installed).toMatchObject({ code: "QUARK_NEEDS_UPDATE" });
  // The person takes it with Update; the agent installs nothing of it itself.
  expect(installed?.message).toBe("Needs an update for this Matter");
  expect(installed?.agentGuidance).not.toContain(MATTER_TOOLS.quarkInstall);
  expect(installed?.agentGuidance).not.toContain(commit);
  expect(installed?.agentGuidance).not.toContain("KIT-CHANGES");
  // The reviewed version, exactly: a newer one may be offered by now.
  const offered = await guidance({ kind: "offered", commit });
  expect(offered).toMatchObject({ code: "QUARK_NEEDS_UPDATE" });
  expect(offered?.agentGuidance).toContain(commit);
  expect(offered?.agentGuidance).toContain("2.0.0");
  expect(offered?.agentGuidance).toContain(MATTER_TOOLS.quarks);
  // A copy of its own, rebuilt as the guide describes, only if the person asks.
  expect(offered?.agentGuidance).toContain(MATTER_TOOLS.quarkSource);
  expect(offered?.agentGuidance).toContain("matter_quark_guide");
  // Its marketplace's updates then come to the copy to bring in, by the field that says so.
  expect(offered?.agentGuidance).toContain("upstreamUpdate");
  expect(installed?.agentGuidance).not.toContain(MATTER_TOOLS.quarkSource);
});

test("a source whose packages aren't all installed has them installed, never needing an update, and one with them all keeps them as they are", async () => {
  const root = await tempFolder("kit-version-packages");
  const home = join(root, "home");
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  cleanups.push(() => installer.leave());
  const folder = await greeter({ kit: OLDER }, root);
  const [npm, args, options] = commandLine("npm", [
    "install",
    "--package-lock-only",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
  /** A package of the folder's own that its code imports, named in its
   * package.json and lockfile, and installed by nothing. */
  const use = async (name: string, among = "dependencies") => {
    await mkdir(join(folder, name));
    await writeFile(
      join(folder, name, "package.json"),
      JSON.stringify({ name, version: "1.0.0", main: "index.js", types: "index.d.ts" }),
    );
    await writeFile(join(folder, name, "index.js"), `exports.${name} = "${name}";`);
    await writeFile(join(folder, name, "index.d.ts"), `export declare const ${name}: string;`);
    const manifest = join(folder, "package.json");
    const fields = JSON.parse(await readFile(manifest, "utf8").catch(() => "{}"));
    await writeFile(
      manifest,
      JSON.stringify({ ...fields, [among]: { ...fields[among], [name]: `file:${name}` } }),
    );
    const index = join(folder, "src", "index.ts");
    await writeFile(
      index,
      `import { ${name} } from "${name}";\nvoid ${name};\n${await readFile(index, "utf8")}`,
    );
    await execute(npm, args, { ...options, cwd: folder });
  };
  const modules = () => readdir(join(folder, "node_modules"));
  // A fresh checkout, which matter-quark dev links as it starts: its
  // node_modules holds the kit's links alone. Its one package is optional,
  // which this system takes.
  await use("extra", "optionalDependencies");
  await Effect.runPromise(linkKit(folder, buildEnvironment.packages));
  expect((await installer.installFolder(folder, { by: "person" })).id).toBe("greeter");
  expect(await modules()).toContain("extra");
  // Every package there, whichever tool installed them: nothing is replaced.
  await Effect.runPromise(
    removeTree(join(folder, "node_modules", ".package-lock.json")).pipe(
      Effect.catch((failure) => Effect.die(fileCause(failure))),
    ),
  );
  await writeFile(join(folder, "node_modules", "kept"), "");
  expect((await installer.installFolder(folder, { by: "person" })).id).toBe("greeter");
  expect(await modules()).toContain("kept");
});

test.skipIf(process.platform === "win32")(
  "an older source whose build a signal ended, as when memory ran out, doesn't build rather than needing an update",
  async () => {
    const root = await tempFolder("kit-version-killed");
    // A Node that the system ends as it starts.
    const node = join(root, "node");
    await writeFile(node, "#!/bin/sh\nkill -9 $$\n", { mode: 0o755 });
    const folder = await greeter({ kit: OLDER }, root);
    await expect(built({ ...buildEnvironment, node }, folder)).rejects.toMatchObject({
      code: "QUARK_BUILD_FAILED",
      detail: { report: expect.stringContaining("SIGKILL") },
    });
  },
);

test.each([KIT, OLDER])("a %s source retains the kit-link diagnosis and recovery", async (kit) => {
  const folder = await greeter({ kit });
  await mkdir(join(folder, "node_modules", "effect"), { recursive: true });
  await writeFile(
    join(folder, "node_modules", "effect", "package.json"),
    JSON.stringify({ name: "effect", version: "4.1.2" }),
  );
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({ dependencies: { effect: "4.1.2" } }),
  );
  const problem = await built(buildEnvironment, folder).then(() => undefined, problemOf);
  expect(problem?.code).toBe(kit === OLDER ? "QUARK_NEEDS_UPDATE" : "QUARK_BUILD_FAILED");
  expect(problem?.report).toContain("effect");
  expect(problem?.report).toContain("Remove Matter's own packages");
  expect(problem?.agentGuidance).toContain(
    kit === OLDER ? "matter_quark_guide" : "matter-quark links",
  );
});

test("an older source's declaration failure keeps its output and repair in the update report", async () => {
  const folder = await greeter({ kit: OLDER });
  const entry = join(folder, "src", "index.ts");
  await writeFile(
    entry,
    `${await readFile(entry, "utf8")}\nconsole.error("declaration-output-kept"); process.exit(1);\n`,
  );
  const problem = await built(buildEnvironment, folder).then(() => undefined, problemOf);
  expect(problem).toMatchObject({ code: "QUARK_NEEDS_UPDATE" });
  expect(problem?.report).toContain("declaration-output-kept");
  expect(problem?.report).toContain("Check what src/index.ts imports");
});

test("an older source whose build Matter's own kit refused fails with the kit's failure, never needing an update", async () => {
  // A home this build's kit isn't from: nothing in the source would change that.
  vi.stubEnv("MATTER_HOME", await tempFolder("kit-version-home"));
  const folder = await greeter({ kit: OLDER });
  const problem = await built(buildEnvironment, folder).then(() => undefined, problemOf);
  expect(problem?.code).toBe("KIT_HOME_MISMATCH");
});

test("an older source linked to a kit whose packages can't be read fails with the kit's failure, never needing an update", async () => {
  // This checkout's packages without Matter's own: the kit can't be read.
  const packages = join(await tempFolder("kit-version-packages"), "node_modules");
  await mkdir(packages);
  for (const name of await readdir(buildEnvironment.packages))
    if (name !== "@matter")
      await symlink(join(buildEnvironment.packages, name), join(packages, name), "junction");
  const folder = await greeter({ kit: OLDER });
  const problem = await built({ ...buildEnvironment, packages }, folder).then(
    () => undefined,
    problemOf,
  );
  expect(problem?.code).toBe("KIT_UNAVAILABLE");
});
