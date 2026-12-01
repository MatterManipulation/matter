import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from "vitest";
import { TEST_KIT } from "../scripts/kit-paths.mjs";
import { linkKit } from "../src/sdk/build/links.ts";
import { linkPackage } from "../src/sdk/build/package-link.ts";
import { commandLine, systemTar } from "../src/sdk/commands.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { prepareKitAt } from "./prepared-kit.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";

const execute = promisify(execFile);

// A home with this kit, prepared before the tests' own clocks start: about a
// minute on Windows, whose virus scanner reads every file the kit unpacks.
let home = "";
let packages = "";
let cli = "";
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "matter-kit-commands-"));
  packages = await prepareKitAt(home, TEST_KIT);
  cli = join(packages, "@matter/sdk/dist/matter-quark.mjs");
});
afterAll(() =>
  Effect.runPromise(
    removeTree(home).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
  ),
);

/** The test's environment for the kit's command, as a terminal gives it,
 * with npm's caches, config and temporary folders the test's own. */
async function commandEnv(extra: NodeJS.ProcessEnv = {}): Promise<NodeJS.ProcessEnv> {
  const own = await tempFolder("command-env");
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !name.startsWith("VITEST") && name !== "MATTER_HOME",
      ),
    ),
    NO_COLOR: "1",
    npm_config_cache: join(own, "npm-cache"),
    npm_config_userconfig: join(own, "npmrc"),
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    ...extra,
  };
}

async function run(args: string[], options: { cwd?: string; env: NodeJS.ProcessEnv }) {
  try {
    return await execute(process.execPath, [cli, ...args], {
      ...options,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch (error) {
    const failed = error as Error & { stdout?: string; stderr?: string };
    failed.message = [failed.message, failed.stdout, failed.stderr].filter(Boolean).join("\n");
    throw failed;
  }
}

test("test imports follow refreshed links despite an earlier Vitest module cache", async () => {
  const root = await tempFolder("kit-test-cache");
  const folder = join(root, "quark");
  await cp(resolve("tests/fixtures/kit-cache"), folder, { recursive: true, filter: sourceOnly });
  await Effect.runPromise(linkKit(folder, packages));
  async function version(value: string) {
    const source = join(root, value);
    await mkdir(source);
    await writeFile(
      join(source, "package.json"),
      JSON.stringify({ name: "linked-kit-probe", type: "module", exports: "./index.js" }),
    );
    await writeFile(join(source, "index.js"), `export const value = ${JSON.stringify(value)};`);
    await Effect.runPromise(linkPackage(join(folder, "node_modules"), "linked-kit-probe", source));
  }
  await version("old");
  await execute(
    process.execPath,
    [join(packages, "vitest/vitest.mjs"), "run", "--fsModuleCache=true"],
    {
      cwd: folder,
      env: await commandEnv({ LINKED_KIT_VALUE: "old" }),
    },
  );
  await version("current");
  // The unchanged test's cached import still points at the former target.
  await expect(
    execute(
      process.execPath,
      [join(packages, "vitest/vitest.mjs"), "run", "--fsModuleCache=true"],
      {
        cwd: folder,
        env: await commandEnv({ LINKED_KIT_VALUE: "current" }),
      },
    ),
  ).rejects.toMatchObject({ stderr: expect.stringContaining("expected 'old' to be 'current'") });
  await run(["test", folder], { env: await commandEnv({ LINKED_KIT_VALUE: "current" }) });
});

/** A registry with an empty package for each of `wanted`'s names at its
 * version, as a quark repository's devDependencies name them; no public
 * registry traffic. */
async function stubRegistry(wanted: Record<string, string>) {
  const root = await tempFolder("stub-registry");
  const tarballs = new Map<string, { bytes: Buffer; integrity: string }>();
  for (const [name, version] of Object.entries(wanted)) {
    const folder = join(root, name.replace("/", "-"));
    await mkdir(join(folder, "package"), { recursive: true });
    await writeFile(join(folder, "package", "package.json"), JSON.stringify({ name, version }));
    await execute(systemTar(), ["-czf", join(folder, "package.tgz"), "-C", folder, "package"]);
    const bytes = await readFile(join(folder, "package.tgz"));
    tarballs.set(name, {
      bytes,
      integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
    });
  }
  let url = "";
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? "");
    const name = path.slice(1).replace(/\.tgz$/, "");
    const version = wanted[name];
    const tarball = tarballs.get(name);
    if (!version || !tarball) {
      response.statusCode = 404;
      response.end();
    } else if (path.endsWith(".tgz")) response.end(tarball.bytes);
    else {
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          name,
          "dist-tags": { latest: version },
          versions: {
            [version]: {
              name,
              version,
              dist: { tarball: `${url}/${name}.tgz`, integrity: tarball.integrity },
            },
          },
        }),
      );
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No registry port");
  url = `http://127.0.0.1:${address.port}`;
  onTestFinished(
    () =>
      new Promise<void>((done, fail) => {
        server.closeAllConnections();
        server.close((error) => (error ? fail(error) : done()));
      }),
  );
  return url;
}

describe("matter-quark new", () => {
  test("makes a repository named once, whose own tests pass, and refuses a folder already there", async () => {
    const repository = JSON.parse(
      await readFile(join(packages, "@matter/sdk/templates/quark-repository/package.json"), "utf8"),
    );
    const env = await commandEnv({
      npm_config_registry: await stubRegistry(repository.devDependencies),
    });
    const root = await tempFolder("new");
    await run(["new", "my-list"], { cwd: root, env });
    const folder = join(root, "my-list");
    const manifest = () => readFile(join(folder, "quark.json"), "utf8");
    expect(JSON.parse(await manifest())).toMatchObject({
      id: "my-list",
      title: "My list",
      kit: KIT,
    });
    // npm installed what package.json asks for, so the linter npm run validate runs is there.
    expect(Object.keys(repository.devDependencies)).not.toHaveLength(0);
    for (const name of Object.keys(repository.devDependencies))
      await readFile(join(folder, "node_modules", name, "package.json"));
    // The starter's test names no ID: its tools and services answer under the new quark's.
    await run(["test", folder], { env });
    // Its first command passes as made: npm runs its scripts (no engine gate a
    // person's npm fails), with this kit's matter-quark on PATH as a home's bin
    // puts it, and its own lint finds nothing, the same Biome it names.
    const bin = await tempFolder("kit-bin");
    await writeFile(
      join(bin, "matter-quark"),
      `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`,
      {
        mode: 0o755,
      },
    );
    await writeFile(join(bin, "matter-quark.cmd"), `@"${process.execPath}" "${cli}" %*\r\n`);
    const [npm, npmArgs, npmOptions] = commandLine("npm", ["run", "typecheck"]);
    await execute(npm, npmArgs, {
      ...npmOptions,
      cwd: folder,
      // The person's own npm, not the one Matter's packages carry.
      env: {
        ...env,
        PATH: [
          bin,
          ...(env.PATH ?? "").split(delimiter).filter((at) => !at.includes("node_modules")),
        ].join(delimiter),
      },
    });
    const [biome, biomeArgs, biomeOptions] = commandLine(resolve("node_modules/.bin/biome"), [
      "check",
      ".",
    ]);
    await execute(biome, biomeArgs, { ...biomeOptions, cwd: folder, env });

    const made = await manifest();
    await expect(run(["new", "my-list"], { cwd: root, env })).rejects.toThrow(/FOLDER_EXISTS/);
    expect(await manifest()).toBe(made);
    await expect(run(["new", "other", "--from", "nowhere"], { cwd: root, env })).rejects.toThrow(
      /INVALID_INPUT/,
    );
    expect(await readdir(root)).toEqual(["my-list"]);
  });

  test("makes a provider from its example, whose contract is the new quark's", async () => {
    const repository = JSON.parse(
      await readFile(join(packages, "@matter/sdk/templates/quark-repository/package.json"), "utf8"),
    );
    const env = await commandEnv({
      npm_config_registry: await stubRegistry(repository.devDependencies),
    });
    const root = await tempFolder("new-provider");
    await run(["new", "counter", "--from", "provider"], { cwd: root, env });
    const folder = join(root, "counter");
    expect(JSON.parse(await readFile(join(folder, "public/package.json"), "utf8"))).toMatchObject({
      name: "@matter/counter",
    });
    // Its test calls its service by its contract's token, and its build takes the contract as its own.
    await run(["test", folder], { env });
  });

  test("makes a consumer from its example, carrying its provider's contract, which needs no provider", async () => {
    const repository = JSON.parse(
      await readFile(join(packages, "@matter/sdk/templates/quark-repository/package.json"), "utf8"),
    );
    const env = await commandEnv({
      npm_config_registry: await stubRegistry(repository.devDependencies),
    });
    const root = await tempFolder("new-consumer");
    await run(["new", "tally", "--from", "consumer"], { cwd: root, env });
    const folder = join(root, "tally");
    // The repository's package.json, with the example's own dependency.
    expect(JSON.parse(await readFile(join(folder, "package.json"), "utf8"))).toMatchObject({
      scripts: repository.scripts,
      dependencies: { "@matter/example-provider": "file:./contracts/example-provider" },
    });
    expect(await realpath(join(folder, "node_modules/@matter/example-provider/counter.ts"))).toBe(
      await realpath(join(folder, "contracts/example-provider/counter.ts")),
    );
    // No Matter lends Counter's contract here: the copy it carries is the one.
    for (const command of ["check", "test", "build"]) await run([command, folder], { env });
  });
});
