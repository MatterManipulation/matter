import { existsSync } from "node:fs";
import { cp, mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { quarkGuide } from "../src/quark-host/quark-guide.ts";
import { KIT_PACKAGES } from "../src/sdk/build/kit-packages.ts";
import { commandPackages, linkKit, linkRepository } from "../src/sdk/build/links.ts";
import { linkPackage } from "../src/sdk/build/package-link.ts";
import { readyFor } from "../src/sdk/build/snapshot-path.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { shellWord } from "../src/shell-word.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";

const packages = resolve("node_modules");
const requireFrom = (folder: string) => createRequire(join(folder, "probe.cjs"));

test("a quark's nested fixture imports use the current kit before its tests load", async () => {
  const folder = await tempFolder("fixture-kit-refresh");
  await writeFile(join(folder, "quark.json"), "{}");
  const fixture = join(folder, "test/fixtures/probe");
  await cp(resolve("tests/fixtures/host-probe"), fixture, { recursive: true, filter: sourceOnly });
  const oldEffect = join(folder, "old-effect");
  await mkdir(oldEffect);
  await writeFile(
    join(oldEffect, "package.json"),
    JSON.stringify({ name: "effect", exports: { "./Effect": "./Effect.cjs" } }),
  );
  await writeFile(join(oldEffect, "Effect.cjs"), 'exports.kit = "old";');
  await Effect.runPromise(linkPackage(join(fixture, "node_modules"), "effect", oldEffect));
  expect(await realpath(join(fixture, "node_modules/effect/.kit"))).toBe(oldEffect);
  await Effect.runPromise(linkRepository(folder, packages));
  expect(requireFrom(fixture).resolve("effect/Effect")).toBe(
    requireFrom(resolve(".")).resolve("effect/Effect"),
  );
});

test.each(["directory", "local link", "staging link"])(
  "a repository's own ajv stays its own (%s)",
  async (layout) => {
    const folder = await tempFolder("own-kit-name");
    const linked = layout !== "directory";
    const own = join(folder, linked ? "vendor/ajv" : "node_modules/ajv");
    await mkdir(own, { recursive: true });
    await writeFile(join(own, "package.json"), JSON.stringify({ name: "ajv", main: "index.cjs" }));
    await writeFile(join(own, "index.cjs"), 'exports.version = "own-6";');
    if (linked) {
      await mkdir(join(folder, "node_modules"));
      await symlink(
        own,
        join(folder, "node_modules/ajv"),
        process.platform === "win32" ? "junction" : "dir",
      );
    }
    const lock = JSON.stringify({
      packages: {
        "node_modules/ajv":
          layout === "local link" ? { link: true, resolved: "vendor/ajv" } : { version: "6.0.0" },
      },
    });
    await writeFile(join(folder, "package-lock.json"), lock);
    await Effect.runPromise(linkKit(folder, packages));
    expect(requireFrom(folder)("ajv").version).toBe("own-6");
    expect(await readFile(join(folder, "package-lock.json"), "utf8")).toBe(lock);
  },
);

test("linking concurrently leaves one usable kit", async () => {
  const folder = await tempFolder("concurrent-kit-links");
  await Promise.all(Array.from({ length: 16 }, () => Effect.runPromise(linkKit(folder, packages))));
  expect(await realpath(join(folder, "node_modules/@matter/sdk/.kit"))).toBe(
    await realpath(join(packages, "@matter/sdk")),
  );
});

test("a provider not supplied by this kit cannot survive as an old local copy", async () => {
  const folder = await tempFolder("retired-contract");
  const stale = join(folder, "node_modules/@matter/retired");
  await mkdir(stale, { recursive: true });
  await writeFile(join(stale, "index.ts"), "export const stale = true;");
  await Effect.runPromise(linkKit(folder, packages));
  expect(existsSync(stale)).toBe(false);
});

test("a provider's contract npm installed from its package file stays the quark's own", async () => {
  const folder = await tempFolder("packed-contract");
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({ dependencies: { "@matter/infra": "file:../infra-0.3.0.tgz" } }),
  );
  await writeFile(join(folder, "package-lock.json"), JSON.stringify({ packages: {} }));
  const packed = join(folder, "node_modules/@matter/infra");
  await mkdir(packed, { recursive: true });
  await writeFile(
    join(packed, "package.json"),
    JSON.stringify({ name: "@matter/infra", matterQuark: "infra", main: "index.cjs" }),
  );
  await writeFile(join(packed, "index.cjs"), 'exports.from = "packed";');
  // The running Matter's own infra, which the package file wins over.
  const running = join(folder, "running");
  await mkdir(running);
  await writeFile(
    join(running, "package.json"),
    JSON.stringify({ name: "@matter/infra", matterQuark: "infra", main: "index.cjs" }),
  );
  await writeFile(join(running, "index.cjs"), 'exports.from = "running";');
  for (const contracts of [[{ name: "@matter/infra", directory: running }], []]) {
    await Effect.runPromise(linkKit(folder, packages, contracts));
    expect(requireFrom(folder)("@matter/infra").from).toBe("packed");
  }
  // Matter's own packages still come from the kit alone.
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({ dependencies: { "@matter/sdk": "1.0.0" } }),
  );
  await expect(Effect.runPromise(linkKit(folder, packages))).rejects.toMatchObject({
    code: "KIT_DEPENDENCY",
  });
});

test("a provider's contract npm links from a folder package.json names stays the quark's own", async () => {
  const root = await tempFolder("linked-contract");
  const folder = join(root, "quark");
  const contract = join(root, "infra-contract");
  await mkdir(join(folder, "node_modules/@matter"), { recursive: true });
  await mkdir(contract);
  await writeFile(
    join(contract, "package.json"),
    JSON.stringify({ name: "@matter/infra", matterQuark: "infra", main: "index.cjs" }),
  );
  await writeFile(join(contract, "index.cjs"), 'exports.from = "linked";');
  await symlink(
    contract,
    join(folder, "node_modules/@matter/infra"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({ dependencies: { "@matter/infra": "file:../infra-contract" } }),
  );
  await writeFile(
    join(folder, "package-lock.json"),
    JSON.stringify({
      packages: { "node_modules/@matter/infra": { link: true, resolved: "../infra-contract" } },
    }),
  );
  const running = join(root, "running");
  await mkdir(running);
  await writeFile(
    join(running, "package.json"),
    JSON.stringify({ name: "@matter/infra", matterQuark: "infra", main: "index.cjs" }),
  );
  await writeFile(join(running, "index.cjs"), 'exports.from = "running";');
  // With Matter's own infra running, and with none: the folder named stays.
  for (const contracts of [[{ name: "@matter/infra", directory: running }], []]) {
    await Effect.runPromise(linkKit(folder, packages, contracts));
    expect(requireFrom(folder)("@matter/infra").from).toBe("linked");
  }
});

test("dependencies without a lockfile fail before editor links are made", async () => {
  const folder = await tempFolder("unlocked-kit-project");
  const manifest = JSON.stringify({ dependencies: { ajv: "6.0.0" } });
  await writeFile(join(folder, "package.json"), manifest);
  await expect(Effect.runPromise(linkKit(folder, packages))).rejects.toMatchObject({
    code: "LOCKFILE_REQUIRED",
  });
  expect(existsSync(join(folder, "node_modules"))).toBe(false);
  expect(await readFile(join(folder, "package.json"), "utf8")).toBe(manifest);
});

test("a lockfile pointing into a Matter kit is refused without rewriting it", async () => {
  const root = await tempFolder("outside-kit-lock");
  const folder = join(root, "quark");
  await mkdir(join(root, "home/kit/old/node_modules"), { recursive: true });
  await writeFile(join(root, "home/kit/old/ready"), readyFor("kit"));
  await mkdir(folder);
  const lock = JSON.stringify({
    packages: { "node_modules/ajv": { link: true, resolved: "../home/kit/old/node_modules/ajv" } },
  });
  await writeFile(join(folder, "package-lock.json"), lock);
  await expect(Effect.runPromise(linkKit(folder, packages))).rejects.toMatchObject({
    code: "LOCKFILE_EXTERNAL_LINK",
  });
  expect(await readFile(join(folder, "package-lock.json"), "utf8")).toBe(lock);
});

test("an absent kit gives a coded recovery that names matter-quark link and quotes spaced home paths", async () => {
  const folder = await tempFolder("absent-kit");
  await expect(Effect.runPromise(linkKit(folder, join(folder, "missing")))).rejects.toMatchObject({
    code: "KIT_UNAVAILABLE",
    guidance: expect.stringContaining("link"),
    agentGuidance: expect.stringContaining(
      'a home whose kit is prepared (one Matter has started on), link the repository to it with "<home>/bin/matter-quark" link',
    ),
  });
  let noKit: unknown;
  try {
    commandPackages(join(folder, "entry.mjs"));
  } catch (error) {
    noKit = error;
  }
  expect(noKit).toMatchObject({
    code: "KIT_UNAVAILABLE",
    agentGuidance: expect.stringContaining(
      'a home whose kit is prepared (one Matter has started on), link the repository to it with "<home>/bin/matter-quark" link',
    ),
  });
  const spaced = "/tmp/My Matter Home";
  const expectedLauncher = shellWord(join(spaced, "bin", "matter-quark"), process.platform);
  expect(expectedLauncher).not.toBe(join(spaced, "bin", "matter-quark"));
  const sharing = quarkGuide({ home: spaced }).read("sharing");
  expect(sharing).toContain("throwaway home");
  expect(sharing).toContain("a home whose kit is prepared");
  expect(sharing).toContain(`${expectedLauncher} link`);
  const testing = quarkGuide({ home: spaced }).read("testing");
  expect(testing).toContain("throwaway home");
  expect(testing).toContain(`${expectedLauncher} link`);
});

test("links from a collected kit are refreshed, even when the lockfile names them", async () => {
  const root = await tempFolder("old-kit-links");
  const folder = join(root, "quark");
  const old = join(root, "home/kit/old/node_modules");
  await mkdir(old, { recursive: true });
  await writeFile(join(root, "home/kit/old/ready"), readyFor("kit"));
  const links: Record<string, { link: boolean; resolved: string }> = {};
  for (const { name, owned } of KIT_PACKAGES) {
    if (owned) continue;
    const source = join(old, name);
    const target = join(folder, "node_modules", name);
    await mkdir(source, { recursive: true });
    await mkdir(join(target, ".."), { recursive: true });
    await symlink(source, target, process.platform === "win32" ? "junction" : "dir");
    // A quark's own lock entry must not make a generated kit link its dependency.
    links[`node_modules/${name}`] = { link: false, resolved: "registry-package" };
  }
  await writeFile(join(folder, "package-lock.json"), JSON.stringify({ packages: links }));
  await Effect.runPromise(
    removeTree(join(root, "home/kit/old")).pipe(
      Effect.catch((failure) => Effect.die(fileCause(failure))),
    ),
  );
  await Effect.runPromise(linkKit(folder, packages));
  for (const { name, owned } of KIT_PACKAGES)
    if (!owned)
      expect(await realpath(join(folder, "node_modules", name, ".kit"))).toBe(
        await realpath(join(packages, name)),
      );
});

test("an unrecorded ordinary package link is refreshed", async () => {
  const folder = await tempFolder("unrecorded-link");
  await mkdir(join(folder, "vendor/ajv"), { recursive: true });
  await mkdir(join(folder, "node_modules"));
  await symlink(
    join(folder, "vendor/ajv"),
    join(folder, "node_modules/ajv"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await Effect.runPromise(linkKit(folder, packages));
  expect(await realpath(join(folder, "node_modules/ajv/.kit"))).toBe(
    await realpath(join(packages, "ajv")),
  );
});

test("a lockfile may name a legitimate sibling dependency", async () => {
  const root = await tempFolder("sibling-link");
  const folder = join(root, "quark");
  const sibling = join(root, "sibling");
  await mkdir(join(folder, "node_modules"), { recursive: true });
  await mkdir(sibling);
  await writeFile(
    join(sibling, "package.json"),
    JSON.stringify({ name: "ajv", main: "index.cjs" }),
  );
  await writeFile(join(sibling, "index.cjs"), 'exports.version = "sibling";');
  await symlink(
    sibling,
    join(folder, "node_modules/ajv"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({ dependencies: { ajv: "file:../sibling" } }),
  );
  await writeFile(
    join(folder, "package-lock.json"),
    JSON.stringify({ packages: { "node_modules/ajv": { link: true, resolved: "../sibling" } } }),
  );
  await Effect.runPromise(linkKit(folder, packages));
  expect(requireFrom(folder)("ajv").version).toBe("sibling");
});

test("a repository's quarks are linked with it, as each one's own links win over the repository's", async () => {
  const repository = await tempFolder("repository-links");
  for (const folder of ["notes", "pages", "tools"]) await mkdir(join(repository, folder));
  for (const quark of ["notes", "pages"])
    await writeFile(join(repository, quark, "quark.json"), "{}");
  await Effect.runPromise(linkRepository(repository, packages));
  for (const quark of ["notes", "pages"])
    expect(await realpath(join(repository, quark, "node_modules/@matter/sdk/.kit"))).toBe(
      await realpath(join(packages, "@matter/sdk")),
    );
  // A folder without a quark.json is the repository's own, tooling or a kit.
  expect(existsSync(join(repository, "tools/node_modules"))).toBe(false);
  // Of several quarks, a failure names the one to fix.
  await writeFile(
    join(repository, "pages/package.json"),
    JSON.stringify({ dependencies: { ajv: "6.0.0" } }),
  );
  await expect(Effect.runPromise(linkRepository(repository, packages))).rejects.toMatchObject({
    code: "LOCKFILE_REQUIRED",
    agentGuidance: expect.stringContaining("package-lock.json"),
    detail: { folder: "pages" },
  });
});

test("an installed provider's contract resolves its own SDK imports from the consumer's kit", async () => {
  const root = await tempFolder("installed-contract-kit");
  const contract = join(root, "home/packages/provider/matter/contract");
  const consumer = join(root, "consumer");
  await mkdir(contract, { recursive: true });
  await mkdir(consumer);
  await writeFile(
    join(contract, "package.json"),
    JSON.stringify({ name: "@matter/provider", matterQuark: "provider", main: "index.cjs" }),
  );
  await writeFile(join(contract, "index.cjs"), "exports.sdk = require.resolve('@matter/sdk');");
  // An earlier dev install left a generated junction to the isolated package.
  await Effect.runPromise(
    linkPackage(join(consumer, "node_modules"), "@matter/provider", contract),
  );
  await Effect.runPromise(
    linkKit(consumer, packages, [{ name: "@matter/provider", directory: contract }]),
  );
  expect(requireFrom(consumer)("@matter/provider").sdk).toBe(
    requireFrom(consumer).resolve("@matter/sdk"),
  );
});
