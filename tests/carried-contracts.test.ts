import { execFileSync } from "node:child_process";
import { cp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, expect, test } from "vitest";
import { carriedContracts } from "../src/installer/build.ts";
import { commandLine } from "../src/sdk/commands.ts";
import { loadInstalledQuarks } from "./home.ts";
import { buildEnvironment, testHost } from "./host-fixture.ts";
import { installerOn } from "./installer-services.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const PROVIDER = "@matter/example-provider";

/** Matter's example provider, Counter, in a folder of the test's own. */
async function provider(root: string) {
  const folder = join(root, "provider");
  await cp(resolve("templates/examples/provider"), folder, { recursive: true });
  return folder;
}

/** Where Matter's example consumer, Tally, carries Counter's contract. */
const CARRIED = "contracts/example-provider";

/** Tally, as its template gives it: Counter's contract carried, named in its
 * package.json, with the lockfile npm wrote. */
async function consumer(root: string) {
  const folder = join(root, "consumer");
  await cp(resolve("templates/examples/consumer"), folder, { recursive: true });
  return folder;
}

/** Names `name` alone in the package.json of the consumer in `folder`, as
 * `spec`, with the lockfile npm writes. */
async function naming(folder: string, name: string, spec: string) {
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({ type: "module", dependencies: { [name]: spec } }),
  );
  const [npm, args, options] = commandLine("npm", [
    "install",
    "--package-lock-only",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
  execFileSync(npm, args, { ...options, cwd: folder, stdio: "pipe" });
}

/** An installer over a home of the test's own. */
function installerAt(home: string) {
  const installer = installerOn({
    ...buildEnvironment,
    home,
    installed: () => loadInstalledQuarks(home),
  });
  cleanups.push(() => installer.leave());
  return installer;
}

/** The host over what `home` has installed, started. */
async function hostOf(home: string) {
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanups.push(() => host.dispose());
  await host.start();
  return host;
}

const total = (host: ReturnType<typeof testHost>) =>
  callNow(host, "example-consumer", { service: "example-consumer.tally", member: "total" });

test("a consumer carrying its provider's contract installs and builds again with no provider, runs without it, and reaches it once it is installed", async () => {
  const root = await tempFolder("carried-contracts");
  const home = join(root, "home");
  const installer = installerAt(home);
  await installer.installFolder(await consumer(root), { by: "person" });

  const alone = await hostOf(home);
  expect(alone.state.quarks.map((each) => [each.manifest.id, each.error ?? each.status])).toEqual([
    ["example-consumer", "ready"],
  ]);
  await expect(total(alone)).rejects.toMatchObject({
    code: "DEPENDENCY_UNAVAILABLE",
    detail: { provider: "example-provider", state: "unavailable" },
  });
  await alone.dispose();

  // Built again, as a Matter update builds what it runs, still with no provider.
  const [installed] = await loadInstalledQuarks(home);
  if (!installed) throw new Error("Nothing installed");
  await installer.rebuild(installed);

  // The provider comes; the consumer isn't built again.
  const revision = async () =>
    (await loadInstalledQuarks(home)).find((each) => each.manifest.id === "example-consumer")
      ?.revision;
  const built = await revision();
  await installer.installFolder(await provider(root), { by: "person" });
  expect(await revision()).toBe(built);
  expect(await total(await hostOf(home))).toBe(0);
});

test("with the provider installed, the consumer builds against its own copy", async () => {
  const root = await tempFolder("carried-contracts");
  const home = join(root, "home");
  const installer = installerAt(home);
  await installer.installFolder(await provider(root), { by: "person" });
  // The copy it carries was written before Counter's `add`: it names `read` alone.
  const folder = await consumer(root);
  const counter = join(folder, CARRIED, "counter.ts");
  const own = (await readFile(counter, "utf8")).replace(
    ", add: { input: { by: Schema.Int }, output: Schema.Int }",
    "",
  );
  expect(own).not.toContain("add:");
  await writeFile(counter, own);
  await installer.installFolder(folder, { by: "person" });

  const installed = await loadInstalledQuarks(home);
  const manifestOf = (id: string) => installed.find((each) => each.manifest.id === id)?.manifest;
  expect(
    Object.keys(
      manifestOf("example-consumer")?.optionalDependencies?.["example-provider"]?.[
        "example-provider.counter"
      ]?.members ?? {},
    ),
  ).toEqual(["read"]);
  expect(
    Object.keys(
      manifestOf("example-provider")?.exports?.["example-provider.counter"]?.[1] ?? {},
    ).sort(),
  ).toEqual(["add", "read"]);
  // Fewer members than Counter offers still fit.
  expect(await total(await hostOf(home))).toBe(0);
});

test.each([
  {
    case: "a file: path that leaves the folder",
    change: async (folder: string, root: string) => {
      await cp(join(folder, CARRIED), join(root, "outside", "counter"), { recursive: true });
      await naming(folder, PROVIDER, "file:../outside/counter");
    },
    code: "PROVIDER_MISSING",
  },
  {
    case: "a copy that says no owner",
    change: async (folder: string) => {
      const file = join(folder, CARRIED, "package.json");
      const { matterQuark: _owner, ...fields } = JSON.parse(await readFile(file, "utf8"));
      await writeFile(file, JSON.stringify(fields));
    },
    code: "PROVIDER_MISSING",
  },
  {
    case: "a copy named as a kit package",
    change: async (folder: string) => {
      await cp(join(folder, CARRIED), join(folder, "contracts", "sdk"), { recursive: true });
      await naming(folder, "@matter/sdk", "file:./contracts/sdk");
    },
    // Refused before anything builds, as any quark naming the kit's own
    // packages is.
    code: "QUARK_BUILD_FAILED",
    report: "KIT_DEPENDENCY",
  },
])("$case isn't carried: the install ends as with none", async ({ change, code, report }) => {
  const root = await tempFolder("carried-contracts");
  const folder = await consumer(root);
  await change(folder, root);
  expect(await Effect.runPromise(carriedContracts(folder))).toEqual([]);
  await expect(
    installerAt(join(root, "home")).installFolder(folder, { by: "person" }),
  ).rejects.toMatchObject({
    code,
    ...(report ? { report: expect.stringContaining(report) } : {}),
  });
});

test("a contract npm fetched isn't carried: the install ends as with none", async () => {
  const root = await tempFolder("carried-contracts");
  const folder = await consumer(root);
  // As npm leaves a registry package: unpacked in node_modules, its lockfile
  // naming where it came from; nothing is fetched here.
  await cp(join(folder, CARRIED), join(folder, "node_modules", PROVIDER), { recursive: true });
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({ type: "module", dependencies: { [PROVIDER]: "0.1.0" } }),
  );
  await writeFile(
    join(folder, "package-lock.json"),
    JSON.stringify({
      name: "consumer",
      lockfileVersion: 3,
      requires: true,
      packages: {
        "": { dependencies: { [PROVIDER]: "0.1.0" } },
        [`node_modules/${PROVIDER}`]: {
          version: "0.1.0",
          resolved:
            "https://registry.npmjs.org/@matter/example-provider/-/example-provider-0.1.0.tgz",
        },
      },
    }),
  );
  expect(await Effect.runPromise(carriedContracts(folder))).toEqual([]);
  await expect(
    installerAt(join(root, "home")).installFolder(folder, { by: "person" }),
  ).rejects.toMatchObject({ code: "PROVIDER_MISSING" });
});
