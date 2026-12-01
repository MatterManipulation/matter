// @vitest-environment node
// (Vitest takes the first environment a file names anywhere in it, and the
// UI test written into a quark below names jsdom.)
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { TEST_KIT } from "../scripts/kit-paths.mjs";
import type { InstalledQuark } from "../src/home/registry.ts";
import { kitDigest, packKitArchive } from "../src/installer/kit.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { KIT_PACKAGES } from "../src/sdk/build/kit-packages.ts";
import { isCodedFailure } from "../src/sdk/coded-error.ts";
import { systemTar } from "../src/sdk/commands.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { keepWorkshop } from "./installer-services.ts";
import { prepareKitAt } from "./prepared-kit.ts";
import { tempFolder } from "./temp-folder.ts";

const execute = promisify(execFile);
async function run(
  file: string,
  args: string[],
  options?: import("node:child_process").ExecFileOptions,
) {
  try {
    return await execute(file, args, { ...options, encoding: "utf8" });
  } catch (error) {
    const failed = error as Error & { stdout?: string; stderr?: string };
    failed.message = [failed.message, failed.stdout, failed.stderr].filter(Boolean).join("\n");
    throw failed;
  }
}

// Vitest colours its output on Windows whatever the terminal.
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST"))),
  NO_COLOR: "1",
};

interface InstalledKit {
  root: string;
  /** The home, moved after its kit was prepared. */
  home: string;
  packages: string;
  cli: string;
}

/** A home with this kit, moved once it is prepared, since neither the app nor
 * its checkout is needed after extraction: the suite's cases only read it, and
 * `prepare` gives it the one state they share. Made before the cases' own
 * clocks start, as kit-commands.test.ts makes its kit: about a minute on
 * Windows, whose virus scanner reads every file the kit unpacks. */
function installedKit(prepare?: (kit: InstalledKit) => Promise<unknown>): InstalledKit {
  const kit: InstalledKit = { root: "", home: "", packages: "", cli: "" };
  beforeAll(async () => {
    kit.root = await mkdtemp(join(tmpdir(), "matter-installed-kit-"));
    const prepared = join(kit.root, "home");
    const packages = await prepareKitAt(prepared, TEST_KIT);
    kit.home = join(kit.root, "moved");
    await rename(prepared, kit.home);
    kit.packages = join(kit.home, relative(prepared, packages));
    kit.cli = join(kit.packages, "@matter/sdk/dist/matter-quark.mjs");
    await prepare?.(kit);
  });
  afterAll(async () => {
    if (kit.root)
      await Effect.runPromise(
        removeTree(kit.root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
      );
  });
  return kit;
}

const UI_TEST = `// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Button, Icon, IconFrame } from "@matter/ui";
import { expect, test } from "vitest";
test("the installed kit's UI renders in an independent repository", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<Button icon={<Icon name="check" />}><IconFrame label="Custom glyph"><path d="M3 3h18" /></IconFrame>Ready</Button>));
  expect(container.textContent).toBe("Ready");
  expect(container.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Custom glyph");
  await act(async () => root.unmount());
});
`;

/** The starter in an independent repository of the test's own. `peer` gives
 * the repository a React of its own, which has none of React's API, and a UI
 * test that renders with React. */
async function starter({ peer = false } = {}) {
  const root = await tempFolder("installed-kit");
  const folder = join(root, "quark");
  await cp(resolve("templates/quark"), folder, { recursive: true });
  await cp(resolve("templates/quark-repository"), folder, { recursive: true });
  await writeFile(join(folder, "package.json"), JSON.stringify({ type: "module" }));
  if (peer) {
    await mkdir(join(folder, "node_modules/react"), { recursive: true });
    await writeFile(
      join(folder, "node_modules/react/package.json"),
      JSON.stringify({ name: "react", version: "0.0.0", main: "index.js" }),
    );
    await writeFile(
      join(folder, "node_modules/react/index.js"),
      'module.exports = { version: "npm-peer" };',
    );
    await writeFile(join(folder, "test/ui.test.tsx"), UI_TEST);
  }
  return { root, folder };
}

const ONE_FILE_PASSED = /Test Files\s+1 passed \(1\)/;

describe("an installed kit, its home moved", () => {
  const kit = installedKit();
  const quark = (args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) =>
    run(process.execPath, [kit.cli, ...args], { env, ...options });

  test("runs the starter's own tests", async () => {
    const { folder } = await starter();
    const { stdout } = await quark(["test", folder]);
    // Its list's tests, and its window's.
    expect(stdout).toMatch(/Test Files\s+2 passed \(2\)/);
  });

  test("builds the starter into its package", async () => {
    const { folder } = await starter();
    await quark(["build", folder]);
    expect(JSON.parse(await readFile(join(folder, "dist/quark.json"), "utf8"))).toMatchObject({
      id: "starter",
    });
  });

  test("links editors to its own packages, its React over the repository's own", async () => {
    const { folder } = await starter({ peer: true });
    await quark(["link", folder]);
    expect(await realpath(join(folder, "node_modules/@matter/sdk/.kit"))).toBe(
      await realpath(join(kit.packages, "@matter/sdk")),
    );
    expect(await realpath(join(folder, "node_modules/react/.kit"))).toBe(
      await realpath(join(kit.packages, "react")),
    );
    // Where the guide's window topic says a part's props are declared.
    expect(
      await readFile(join(folder, "node_modules/@matter/ui/types/ui/primitives.d.ts"), "utf8"),
    ).toContain("TextField");
  });

  test("renders its UI in a quark's test, despite the repository's own React", async () => {
    const { folder } = await starter({ peer: true });
    const { stdout } = await quark(["test", "test/ui.test.tsx"], { cwd: folder });
    expect(stdout).toMatch(ONE_FILE_PASSED);
  });

  test("its @matter/ui entry gives a quark the public parts alone, from the one copy the host's shares", async () => {
    const ui = join(kit.packages, "@matter/ui");
    const { exports } = JSON.parse(await readFile(join(ui, "package.json"), "utf8"));
    const entry = await readFile(join(ui, exports["."].default), "utf8");
    expect(entry).toMatch(/^export \{ .*\bButton\b.* \} from "\.\/index\.mjs";\n$/);
    expect(entry).not.toMatch(/\bQuarkWindowContext\b/);
    expect(exports["./host"].default).toBe("./index.mjs");
    expect(await readFile(join(ui, exports["."].types), "utf8")).not.toMatch(
      /\b(QuarkWindowPort|WindowFailure)\b/,
    );
  });

  test("gives Node the window SDK from its links", async () => {
    const { folder } = await starter();
    await quark(["link", folder]);
    const { stdout } = await run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import { defineViews } from "@matter/sdk/window";
    import * as Schema from "effect/Schema";
    console.log(JSON.stringify(Schema.decodeUnknownSync(defineViews({ main: { title: "Main", params: Schema.Struct({}) } }).main.params)({})));
  `,
      ],
      { cwd: folder, env },
    );
    expect(JSON.parse(stdout)).toEqual({});
  });

  // A test's types are checked, and an effect in the quark's code that never
  // runs fails, as the barrel does, which names the module to import instead.
  test.each([
    [
      "a test's type error",
      "test/broken.ts",
      "export const value: string = 3;\n",
      "not assignable",
    ],
    [
      "an effect that never runs",
      "src/lost.ts",
      'import * as Effect from "effect/Effect";\nexport const lost = Effect.gen(function* () {\n  Effect.log("never");\n});\n',
      "floatingEffect",
    ],
    [
      "an import from effect's barrel",
      "test/barrel.ts",
      'import { Schema } from "effect";\nexport const name = Schema.String;\n',
      'import * as Schema from "effect/Schema"',
    ],
    // A backend's time and runtime are Matter's: each refusal names what to use instead.
    [
      "a backend's own schedule",
      "src/paced.ts",
      'import * as Schedule from "effect/Schedule";\nexport const every = Schedule.spaced("1 minute");\n',
      "pace a check with Poller.every, which Matter paces",
    ],
    [
      "a schedule from Effect's barrel, as a second spelling",
      "src/barrel.ts",
      'import { Schedule } from "effect";\nexport const every = Schedule.spaced("1 minute");\n',
      'never from "effect"; a backend doesn\'t schedule its own work: pace a check with Poller.every',
    ],
    [
      "a backend's timer",
      "src/timer.ts",
      "export const later = () => setTimeout(() => {}, 1_000);\n",
      "setTimeout runs outside every scope",
    ],
    [
      "a backend's own run of an Effect",
      "src/run.ts",
      'import * as Effect from "effect/Effect";\nexport const now = () => Effect.runPromise(Effect.void);\n',
      "Effect.runPromise runs an Effect outside Matter's runtime",
    ],
    [
      "a backend's run of an Effect with a context of its own",
      "src/run-with.ts",
      'import * as Context from "effect/Context";\nimport * as Effect from "effect/Effect";\nexport const now = () => Effect.runForkWith(Context.empty())(Effect.void);\n',
      "Effect.runForkWith runs an Effect outside Matter's runtime",
    ],
    [
      "Node's timers as a backend imports them",
      "src/wait.ts",
      'import { setTimeout as wait } from "node:timers/promises";\nexport const later = () => wait(1_000);\n',
      "node:timers/promises starts timers outside every scope",
    ],
    [
      "Node's timers as a namespace",
      "src/tick.ts",
      'import * as timers from "node:timers";\nexport const later = () => timers.setTimeout(() => {}, 1_000);\n',
      "node:timers starts timers outside every scope",
    ],
  ])("refuses %s in the check", async (_, file, code, said) => {
    const { folder } = await starter();
    await writeFile(join(folder, file), code);
    await expect(quark(["check", folder])).rejects.toMatchObject({
      stderr: expect.stringContaining(said),
    });
  });

  test("refuses a timer in any file the backend imports, outside src/ too", async () => {
    const { folder } = await starter();
    await mkdir(join(folder, "lib"), { recursive: true });
    await writeFile(
      join(folder, "lib/tick.ts"),
      "export const tick = () => setInterval(() => {}, 1_000);\n",
    );
    const index = join(folder, "src/index.ts");
    await writeFile(index, `import "../lib/tick.ts";\n${await readFile(index, "utf8")}`);
    await expect(quark(["check", folder])).rejects.toMatchObject({
      stderr: expect.stringContaining("setInterval runs outside every scope"),
    });
  });

  test("refuses Matter's page's parts in a quark's tests and in its window", async () => {
    const { folder } = await starter();
    const host = join(folder, "test/host.test.tsx");
    await writeFile(
      host,
      'import { QuarkScopeContext } from "@matter/ui/host";\nexport const scope = QuarkScopeContext;\n',
    );
    await expect(quark(["check", folder])).rejects.toMatchObject({
      stderr: expect.stringContaining("test/host.test.tsx(1,35): error TS90009"),
    });
    await rm(host);
    const index = join(folder, "ui/index.tsx");
    const view = await readFile(index, "utf8");
    for (const reach of [
      'import { QuarkScopeContext } from "@matter/ui/host";\nexport const scope = QuarkScopeContext;\n',
      // A require goes through the shared modules' shim: it is the file's own.
      'export const scope = require("@matter/ui/host").QuarkScopeContext;\n',
    ]) {
      await writeFile(index, `${reach}${view}`);
      // The starter's tests import its window, so the check reaches it first.
      await expect(quark(["check", folder])).rejects.toMatchObject({
        stderr: expect.stringMatching(
          /ui\/index\.tsx\(1,\d+\): error TS90009: @matter\/ui\/host is private to Matter\..* A window reads what it needs through @matter\/ui \(useSidebar, useAgentConversation\)\./,
        ),
      });
    }
  });

  test("reads only what the backend's bundle takes: a file it names in types alone is the window's", async () => {
    const { folder } = await starter();
    await writeFile(
      join(folder, "ui/debounce.ts"),
      "export type Debounced = { readonly at: number };\nexport const debounce = (run: () => void) => setTimeout(run, 300);\n",
    );
    await writeFile(
      join(folder, "src/types.ts"),
      'import { type Debounced as Each } from "../ui/debounce.ts";\nexport type Later = Each | import("../ui/debounce.ts").Debounced;\nexport type { Debounced } from "../ui/debounce.ts";\n',
    );
    const index = join(folder, "src/index.ts");
    await writeFile(
      index,
      `import type { Debounced } from "../ui/debounce.ts";\nimport type { Later } from "./types.ts";\nexport type Seen = Debounced | Later;\n${await readFile(index, "utf8")}`,
    );
    await quark(["check", folder]);
  });

  // Syntax can't tell a poll loop's pace from a debounce, a delay or a bounded
  // wait, which is what a backend's sleep is for.
  test("a backend may sleep, as a debounce does", async () => {
    const { folder } = await starter();
    await writeFile(
      join(folder, "src/settle.ts"),
      'import * as Effect from "effect/Effect";\nimport { sleep } from "effect/Effect";\nexport const settle = Effect.sleep("300 millis");\nexport const grace = sleep("1 second");\n',
    );
    await quark(["check", folder]);
  });

  test("a quark's tests may pace, wait and run Effects as they like", async () => {
    const { folder } = await starter();
    await writeFile(
      join(folder, "test/timing.test.ts"),
      'import * as Effect from "effect/Effect";\nimport * as Schedule from "effect/Schedule";\nexport const run = () => Effect.runPromise(Effect.sleep("1 millis"));\nexport const every = Schedule.spaced("1 second");\nsetTimeout(() => {}, 0);\n',
    );
    await quark(["check", folder]);
  });

  test("refuses a tool that says nothing of what it does", async () => {
    const { folder } = await starter();
    const service = join(folder, "src/service.ts");
    const declared = await readFile(service, "utf8");
    await writeFile(
      service,
      declared.replace(
        'description: "Every item, newest first, as `[{id, title, done, at}]`."',
        'description: ""',
      ),
    );
    await expect(quark(["check", folder])).rejects.toMatchObject({
      stderr: expect.stringContaining("a tool's title and description each say something"),
    });
  });

  test("refuses a tool description past 240 bytes, saying where the rest goes", async () => {
    const { folder } = await starter();
    const service = join(folder, "src/service.ts");
    const declared = await readFile(service, "utf8");
    await writeFile(
      service,
      declared.replace(
        'description: "Every item, newest first, as `[{id, title, done, at}]`."',
        `description: "${"Every item, newest first. ".repeat(10)}"`,
      ),
    );
    await expect(quark(["check", folder])).rejects.toMatchObject({
      stderr: expect.stringContaining(
        "list.items: a tool's description says what it is for and when to use it, in two sentences and at most 240 bytes (this one is 260)",
      ),
    });
  });

  test("refuses in the check what the build refuses of the quark's declarations", async () => {
    const { folder } = await starter();
    const service = join(folder, "src/service.ts");
    const declared = await readFile(service, "utf8");
    await writeFile(
      service,
      declared.replace(
        "  remove: {\n    input: { id: Schema.String },",
        "  remove: {\n    input: { id: Schema.String, at: Schema.optionalKey(Schema.Number) },",
      ),
    );
    await expect(quark(["check", folder])).rejects.toMatchObject({
      stderr: expect.stringContaining("Schema.Finite"),
    });
  });

  // A first npm install in a repository a check has linked must not turn kit
  // links into dependencies, including when a new package needs a shared
  // package as a peer.
  test("keeps its links through npm install and ci", async () => {
    const { root, folder } = await starter({ peer: true });
    await quark(["link", folder]);
    const widget = join(folder, "widget");
    await mkdir(widget);
    await writeFile(
      join(widget, "package.json"),
      JSON.stringify({ name: "widget", version: "1.0.0", peerDependencies: { react: "*" } }),
    );
    // npm's cache and config the test's own, not the person's.
    const npmEnv = {
      ...env,
      npm_config_cache: join(root, "npm-cache"),
      npm_config_userconfig: join(root, "npmrc"),
    };
    const registry = await reactRegistry(kit.packages);
    try {
      const npm = join(kit.packages, "npm/bin/npm-cli.js");
      const options = [
        "--registry",
        registry.url,
        "--no-audit",
        "--no-fund",
        "--strict-allow-scripts",
      ];
      await run(process.execPath, [npm, "install", "./widget", ...options], {
        cwd: folder,
        env: npmEnv,
      });
      const lock = JSON.parse(await readFile(join(folder, "package-lock.json"), "utf8"));
      expect(lock.packages["node_modules/react"].link).not.toBe(true);
      expect(Object.keys(lock.packages).filter((name) => name.startsWith(".."))).toEqual([]);
      await run(process.execPath, [npm, "ci", ...options], { cwd: folder, env: npmEnv });
    } finally {
      await registry.close();
    }
    await quark(["check", folder]);
    const { stdout } = await quark(["test", "test/ui.test.tsx"], { cwd: folder });
    expect(stdout).toMatch(ONE_FILE_PASSED);
  });

  // A quark.json an install would refuse fails the check, as its code does.
  test("refuses in the check a quark.json an install would refuse", async () => {
    const { folder } = await starter();
    const manifest = join(folder, "quark.json");
    const kept = JSON.parse(await readFile(manifest, "utf8"));
    await writeFile(
      manifest,
      JSON.stringify({ ...kept, guides: [{ title: "Long", body: "x".repeat(601) }] }),
    );
    await expect(quark(["check", folder])).rejects.toMatchObject({
      stderr: expect.stringContaining("QUARK_MANIFEST_INVALID"),
    });
  });

  // Written for an older kit, it passes, naming where to read what changed
  // since; written for a newer one, it fails as an install would.
  test("checks a quark written for an older kit, naming what changed since", async () => {
    const { folder } = await starter();
    const manifest = join(folder, "quark.json");
    const kept = JSON.parse(await readFile(manifest, "utf8"));
    await writeFile(manifest, JSON.stringify({ ...kept, kit: "2026.01.01.00" }));
    const { stdout } = await quark(["check", folder]);
    expect(stdout).toContain("2026.01.01.00");
    expect(stdout).toContain("matter_quark_guide");
  });

  // With a field this kit doesn't know, it still says it needs a newer Matter.
  test("refuses in the check a quark written for a newer kit, with a field it doesn't know", async () => {
    const { folder } = await starter();
    const manifest = join(folder, "quark.json");
    const kept = JSON.parse(await readFile(manifest, "utf8"));
    await writeFile(manifest, JSON.stringify({ ...kept, kit: "2999.01.01.00", future: true }));
    await expect(quark(["check", folder])).rejects.toMatchObject({
      stderr: expect.stringContaining("QUARK_NEEDS_NEWER_MATTER"),
    });
  });

  test("refuses a folder that holds no quark, and writes nothing there", async () => {
    const missing = join(await tempFolder("installed-kit"), "missing");
    await expect(quark(["check", missing])).rejects.toMatchObject({
      stderr: expect.stringContaining("NO_QUARK"),
    });
    await expect(readdir(missing)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("refuses a MATTER_HOME that doesn't exist", async () => {
    const { root, folder } = await starter();
    await expect(
      quark(["link", folder], { env: { ...env, MATTER_HOME: join(root, "missing-home") } }),
    ).rejects.toMatchObject({ stderr: expect.stringContaining("KIT_UNAVAILABLE") });
  });
});

describe("an installed kit's workshop, its home moved", () => {
  const kit = installedKit(({ home, packages }) =>
    keepWorkshop(
      home,
      { matter: resolve("."), node: process.execPath, packages },
      (error: unknown) => {
        throw error;
      },
    ).start([]),
  );
  const quark = (args: string[]) => run(process.execPath, [kit.cli, ...args], { env });
  async function consumer() {
    const folder = join(await tempFolder("installed-kit"), "consumer");
    await cp(resolve("templates/examples/consumer"), folder, { recursive: true });
    return folder;
  }

  test("copies a provider's contract from the workshop beside its consumer's kit", async () => {
    const folder = await consumer();
    await quark(["check", folder]);
    const contract = join(folder, "node_modules/@matter/example-provider");
    const source = await realpath(await readFile(join(contract, ".matter-kit"), "utf8"));
    expect(source.startsWith(await realpath(join(kit.home, "development")))).toBe(true);
    expect(await realpath(contract)).toBe(
      join(await realpath(folder), "node_modules/@matter/example-provider"),
    );
    await expect(realpath(join(contract, ".kit"))).rejects.toMatchObject({ code: "ENOENT" });
    const copied = await readFile(join(contract, "counter.ts"), "utf8");
    expect(copied).toContain('name: "counter"');
    expect(copied).toBe(await readFile(join(source, "counter.ts"), "utf8"));
  });

  test("a provider not installed fails the check, naming it", async () => {
    const folder = await lonelyConsumer("infra");
    await expect(quark(["check", folder])).rejects.toMatchObject({
      stderr: expect.stringMatching(/PROVIDER_MISSING: It uses infra, which isn't installed here/),
    });
  });

  // A window uses its own quark's services alone: one that imports the
  // provider's contract fails the check, as it fails the build.
  test.each(["check", "build"])(
    "refuses in the %s a window that imports a provider's contract",
    async (command) => {
      const folder = await consumer();
      const manifest = JSON.parse(await readFile(join(folder, "quark.json"), "utf8"));
      await writeFile(
        join(folder, "quark.json"),
        JSON.stringify({ ...manifest, window: { width: 400, height: 300 } }),
      );
      await mkdir(join(folder, "ui"));
      await writeFile(
        join(folder, "ui", "index.tsx"),
        `import { counter } from "@matter/example-provider/counter";
import { defineUi } from "@matter/sdk/window";
import { views } from "./views.js";
export default defineUi({ views, components: { main: () => <p>{typeof counter}</p> } });
`,
      );
      await writeFile(
        join(folder, "ui", "views.ts"),
        `import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";
export const views = defineViews({ main: { title: "Main", params: Schema.Struct({}) } });
`,
      );
      await expect(quark([command, folder])).rejects.toThrow(/WINDOW_IMPORTS_CONTRACT/);
    },
  );
});

/** A consumer in a repository of its own, of the test's own, using
 * `provider`'s contract, which its package.json doesn't name; its one test
 * imports that contract. */
async function lonelyConsumer(provider: string) {
  const folder = join(await tempFolder("installed-kit"), "consumer");
  await cp(resolve("templates/examples/consumer"), folder, { recursive: true });
  await cp(resolve("templates/quark-repository"), folder, { recursive: true });
  await writeFile(join(folder, "package.json"), JSON.stringify({ type: "module" }));
  await rm(join(folder, "test"), { recursive: true });
  await mkdir(join(folder, "test"));
  const index = join(folder, "src", "index.ts");
  await writeFile(
    index,
    (await readFile(index, "utf8")).replace("@matter/example-provider", `@matter/${provider}`),
  );
  await writeFile(
    join(folder, "test", "contract.test.ts"),
    `import { counter } from "@matter/${provider}/counter";
import { expect, test } from "vitest";
test("the provider's contract is the installed one", () => {
  expect(counter.v1).toBeDefined();
});
`,
  );
  return folder;
}

describe("a consumer's repository alone, its provider installed", () => {
  const kit = installedKit(async ({ home, packages }) => {
    // The provider as Matter keeps it installed: its contract in its package.
    const directory = join(home, "packages", "infra");
    const contract = join(directory, "matter", "contract");
    await cp(resolve("templates/examples/provider/public"), contract, { recursive: true });
    const manifest = join(contract, "package.json");
    await writeFile(
      manifest,
      JSON.stringify({ ...JSON.parse(await readFile(manifest, "utf8")), name: "@matter/infra" }),
    );
    const counter = join(contract, "counter.ts");
    await writeFile(
      counter,
      (await readFile(counter, "utf8")).replace(
        'provider: "example-provider"',
        'provider: "infra"',
      ),
    );
    const provider = {
      manifest: { id: "infra", contract: "@matter/infra" },
      directory,
    } as unknown as InstalledQuark;
    await keepWorkshop(
      home,
      { matter: resolve("."), node: process.execPath, packages },
      (error: unknown) => {
        throw error;
      },
    ).start([provider]);
  });
  const quark = (args: string[]) => run(process.execPath, [kit.cli, ...args], { env });

  test("checks and tests with the installed provider's contract, which package.json doesn't name", async () => {
    const folder = await lonelyConsumer("infra");
    await quark(["check", folder]);
    const { stdout } = await quark(["test", folder]);
    expect(stdout).toMatch(ONE_FILE_PASSED);
    const contract = join(folder, "node_modules/@matter/infra");
    expect(await readFile(join(contract, "counter.ts"), "utf8")).toContain('provider: "infra"');
  });
});

describe("an installed kit whose workshop failed, its home moved", () => {
  const problem = {
    code: "WORKSHOP_LINKED",
    message: "The workshop is linked elsewhere.",
    guidance: "Choose a home with its own workshop.",
    agentGuidance: "Fix /workshop/source: EACCES before linking again.",
    report: "saved workshop diagnosis",
  };
  const kit = installedKit(({ home }) =>
    writeFile(join(home, "development.json"), JSON.stringify({ problem })),
  );

  test("refuses to link, with the workshop's problem", async () => {
    const { folder } = await starter();
    await expect(run(process.execPath, [kit.cli, "link", folder], { env })).rejects.toMatchObject({
      stderr: expect.stringContaining(
        "WORKSHOP_LINKED: The workshop is linked elsewhere.\nsaved workshop diagnosis\nFix /workshop/source: EACCES before linking again.",
      ),
    });
  });
});

test("repository kit dependencies fail with an actionable code and are not rewritten", async () => {
  const folder = await tempFolder("kit-dependency");
  const file = join(folder, "package.json");
  const text = JSON.stringify({ devDependencies: { "@matter/sdk": "1.0.0" } });
  await writeFile(file, text);
  // A quark's folder, so the command reaches its packages.
  await writeFile(join(folder, "quark.json"), "{}");
  await expect(
    run(process.execPath, [resolve("src/sdk/dist/matter-quark.mjs"), "link", folder]),
  ).rejects.toMatchObject({ stderr: expect.stringContaining("KIT_DEPENDENCY") });
  expect(await readFile(file, "utf8")).toBe(text);
});

/** Extraction/lifetime tests need package metadata and command entries;
 * the relocation test above exercises the full executable kit. `touched`
 * sets every file's times, in seconds, before it is packed. */
async function smallArchive({
  touched,
  named,
  padded,
}: {
  touched?: number;
  named?: string;
  /** Bytes of a file of zeros, which unpacks slowly from a small archive. */
  padded?: number;
} = {}) {
  const folder = await tempFolder("small-kit");
  const source = join(folder, "source");
  for (const { name } of KIT_PACKAGES) {
    const manifest = JSON.parse(
      await readFile(resolve("node_modules", name, "package.json"), "utf8"),
    );
    const packageFolder = join(source, "node_modules", name);
    await mkdir(packageFolder, { recursive: true });
    await writeFile(join(packageFolder, "package.json"), JSON.stringify(manifest));
    for (const entry of typeof manifest.bin === "string"
      ? [manifest.bin]
      : Object.values(manifest.bin ?? {})) {
      const command = join(packageFolder, String(entry));
      await mkdir(join(command, ".."), { recursive: true });
      await writeFile(command, 'throw new Error("KIT_UNAVAILABLE");');
    }
  }
  if (named) await writeFile(join(source, "node_modules", named), named);
  if (padded) await writeFile(join(source, "node_modules", "padding.bin"), Buffer.alloc(padded));
  if (touched !== undefined)
    for (const entry of await readdir(source, { recursive: true, withFileTypes: true }))
      await utimes(join(entry.parentPath, entry.name), touched, touched);
  await Effect.runPromise(
    Effect.scoped(packKitArchive(source, join(folder, "kit.tgz"))).pipe(
      Effect.provideService(
        ProcessLedger,
        ledgerOf(() => () => {}),
      ),
    ),
  );
  const archive = createHash("sha256")
    .update(await readFile(join(folder, "kit.tgz")))
    .digest("hex");
  await writeFile(
    join(folder, "kit.json"),
    JSON.stringify({
      version: "0.1.0",
      platform: process.platform,
      arch: process.arch,
      sha256: await Effect.runPromise(kitDigest(join(source, "node_modules"))),
      archive,
    }),
  );
  return folder;
}

test.each(["marker", "command", "matter", "manifest"])(
  "only matter and matter-quark join PATH, and a damaged kit %s is rebuilt",
  async (broken) => {
    const home = await tempFolder("recover-kit");
    const archive = await smallArchive();
    const packages = await prepareKitAt(home, archive);
    expect((await readdir(join(home, "bin"))).sort()).toEqual(
      process.platform === "win32"
        ? ["matter", "matter-quark", "matter-quark.cmd", "matter.cmd"]
        : ["matter", "matter-quark"],
    );
    const older = join(home, "kit", "1".repeat(64));
    const previous = join(home, "kit", "2".repeat(64));
    for (const [index, directory] of [older, previous].entries()) {
      await mkdir(directory);
      await writeFile(join(directory, "ready"), "");
      await utimes(join(directory, "ready"), index, index);
    }
    await mkdir(join(home, "kit", ".staging-crashed"));
    const marker = join(packages, "../kit.json");
    if (broken === "marker") await writeFile(marker, "broken");
    else if (broken === "command") await rm(join(packages, "@matter/sdk/dist/matter-quark.mjs"));
    else if (broken === "matter") await rm(join(packages, "@matter/sdk/dist/matter.mjs"));
    else await writeFile(join(packages, "@matter/sdk/package.json"), "null");
    expect(await prepareKitAt(home, archive)).toBe(packages);
    expect(
      JSON.parse(await readFile(join(packages, "@matter/sdk/package.json"), "utf8")).name,
    ).toBe("@matter/sdk");
    expect(JSON.parse(await readFile(marker, "utf8")).sha256).toMatch(/^[a-f0-9]{64}$/);
    expect((await readdir(join(home, "kit"))).sort()).toEqual(
      ["2".repeat(64), JSON.parse(await readFile(marker, "utf8")).sha256].sort(),
    );
    expect(await readFile(join(packages, "@matter/sdk/dist/matter-quark.mjs"), "utf8")).toContain(
      "KIT_UNAVAILABLE",
    );
    expect(await readFile(join(packages, "@matter/sdk/dist/matter.mjs"), "utf8")).toContain(
      "KIT_UNAVAILABLE",
    );
  },
);

test("a mismatched archive is refused and never creates a usable kit", async () => {
  const root = await tempFolder("bad-kit");
  const archive = join(root, "archive");
  await mkdir(archive);
  await cp(join(TEST_KIT, "kit.json"), join(archive, "kit.json"));
  await writeFile(join(archive, "kit.tgz"), "broken");
  await expect(prepareKitAt(join(root, "home"), archive)).rejects.toMatchObject({
    code: "KIT_UNAVAILABLE",
    detail: { report: expect.stringContaining("doesn't match") },
  });
});

test("the kit carries every effect module with its declarations, and not the sources or maps beside them", async () => {
  const root = await tempFolder("effect-kit");
  const packages = await prepareKitAt(join(root, "home"), TEST_KIT);
  // A quark may import any of effect, as its HTTP client, which Matter doesn't.
  const { stdout } = await run(
    process.execPath,
    ["--input-type=module", "-e", 'console.log(typeof (await import("effect/http")).HttpClient)'],
    { cwd: dirname(packages) },
  );
  expect(stdout.trim()).toBe("object");
  const effect = await readdir(join(packages, "effect"), { recursive: true });
  expect(effect).toContain(join("dist", "http", "HttpClient.d.ts"));
  expect(effect.filter((path) => path.startsWith("src") || path.endsWith(".map"))).toEqual([]);
});

test("the same packages packed again are the same kit, which isn't extracted again", async () => {
  const home = await tempFolder("same-kit");
  const first = await smallArchive({ touched: 1_000_000 });
  const packages = await prepareKitAt(home, first);
  // The snapshot is named for the kit's digest.
  const identity = basename(dirname(packages));
  // Packed with other times, its archive differs.
  const second = await smallArchive({ touched: 2_000_000 });
  expect(await readFile(join(second, "kit.tgz"))).not.toEqual(
    await readFile(join(first, "kit.tgz")),
  );
  expect(await prepareKitAt(home, second)).toBe(packages);
  expect((await readdir(join(home, "kit"))).filter((name) => !name.startsWith("."))).toEqual([
    identity,
  ]);
});

test("a kit whose names aren't ASCII unpacks to the kit it was packed as", async () => {
  const home = await tempFolder("named-kit");
  const archive = await smallArchive({ named: "caf\u00e9.txt" });
  const packages = await prepareKitAt(home, archive);
  expect(await readFile(join(packages, "caf\u00e9.txt"), "utf8")).toBe("caf\u00e9.txt");
});

test("an archive that doesn't hold the kit its kit.json names is refused", async () => {
  const home = await tempFolder("misnamed-kit");
  const archive = await smallArchive();
  const file = join(archive, "kit.json");
  await writeFile(
    file,
    JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), sha256: "3".repeat(64) }),
  );
  await expect(prepareKitAt(home, archive)).rejects.toMatchObject({
    code: "KIT_UNAVAILABLE",
    detail: { report: expect.stringContaining("doesn't hold") },
  });
  expect((await readdir(join(home, "kit"))).filter((name) => !name.startsWith("."))).toEqual([]);
});

test("a kit.json naming what no kit has is refused, as a newer Matter's may", async () => {
  const home = await tempFolder("newer-kit");
  const archive = await smallArchive();
  const file = join(archive, "kit.json");
  await writeFile(
    file,
    JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), runtime: "newer" }),
  );
  await expect(prepareKitAt(home, archive)).rejects.toMatchObject({
    code: "KIT_UNAVAILABLE",
  });
});

/** Whether a prepare ended interrupted, as a quit ends it: no failure of the kit's. */
const stopped = (prepared: Promise<unknown>) =>
  prepared.then(
    () => false,
    (error: unknown) => !(isCodedFailure(error) && error.code === "KIT_UNAVAILABLE"),
  );

test("a prepare stopped as Matter quits ends its extraction, leaves no kit, and the next start prepares it", async () => {
  const home = await tempFolder("stopped-kit");
  const padded = 64 * 1024 * 1024;
  const archive = await smallArchive({ padded });
  const stop = new AbortController();
  const quitting = new Error("Matter is quitting");
  // Matter quits as soon as the extraction starts.
  const owner = () => {
    stop.abort(quitting);
    return () => {};
  };
  await expect(
    stopped(prepareKitAt(home, archive, { track: owner, signal: stop.signal })),
  ).resolves.toBe(true);
  // No snapshot was put in place, and no launcher written for one.
  const left = await readdir(join(home, "kit"));
  expect(left.filter((name) => !name.startsWith("."))).toEqual([]);
  // The extraction was ended, not waited for: what it wrote isn't whole.
  const staging = left.find((name) => name.startsWith(".staging-"));
  const written = await stat(join(home, "kit", staging ?? "", "node_modules", "padding.bin")).then(
    (found) => found.size,
    () => 0,
  );
  expect(written).toBeLessThan(padded);
  await expect(readdir(join(home, "bin"))).rejects.toMatchObject({ code: "ENOENT" });
  // The next start prepares it, and collects what the stopped one left.
  const packages = await prepareKitAt(home, archive);
  expect(await readdir(join(home, "kit"))).toEqual([basename(dirname(packages))]);
});

test("a prepare stopped while it reads the archive starts no extraction", async () => {
  const home = await tempFolder("stopped-early-kit");
  const archive = await smallArchive();
  const stop = new AbortController();
  const quitting = new Error("Matter is quitting");
  const started: number[] = [];
  const owner = (pid: number) => {
    started.push(pid);
    return () => {};
  };
  // Matter quits once the prepare is under way, before its tar starts.
  const prepared = prepareKitAt(home, archive, { track: owner, signal: stop.signal });
  stop.abort(quitting);
  await expect(stopped(prepared)).resolves.toBe(true);
  expect(started).toEqual([]);
  expect((await readdir(join(home, "kit"))).filter((name) => !name.startsWith("."))).toEqual([]);
});

test("a prepare stopped as Matter quits leaves the collection of older snapshots to the next start", async () => {
  const home = await tempFolder("stopped-collection");
  const archive = await smallArchive();
  const packages = await prepareKitAt(home, archive);
  const left = join(home, "kit", ".staging-left");
  await mkdir(join(left, "node_modules"), { recursive: true });
  await writeFile(join(left, "node_modules", "a.js"), "a");
  await rm(join(home, "bin"), { recursive: true });
  const stop = new AbortController();
  const quitting = new Error("Matter is quitting");
  const prepared = prepareKitAt(home, archive, { signal: stop.signal });
  stop.abort(quitting);
  await expect(stopped(prepared)).resolves.toBe(true);
  // The kit is published, its launcher written; what a stopped run left stays.
  expect((await readdir(join(home, "bin"))).length).toBeGreaterThan(0);
  expect(await readFile(join(left, "node_modules", "a.js"), "utf8")).toBe("a");
  expect(await prepareKitAt(home, archive)).toBe(packages);
  expect(await readdir(join(home, "kit"))).toEqual([basename(dirname(packages))]);
});

test("a digest stopped as Matter quits ends its walk", async () => {
  const folder = await tempFolder("digest-stopped");
  await writeFile(join(folder, "a.js"), "a");
  const stop = new AbortController();
  stop.abort(new Error("Matter is quitting"));
  await expect(Effect.runPromise(kitDigest(folder), { signal: stop.signal })).rejects.toThrow(
    "interrupt",
  );
});

test("a kit's digest follows what it holds, not when or in what order it was written", async () => {
  const one = await tempFolder("digest-one");
  const other = await tempFolder("digest-other");
  await mkdir(join(one, "lib"));
  await writeFile(join(one, "lib", "a.js"), "a");
  await writeFile(join(one, "b.js"), "b");
  await writeFile(join(other, "b.js"), "b");
  await mkdir(join(other, "lib"));
  await writeFile(join(other, "lib", "a.js"), "a");
  await utimes(join(other, "b.js"), 1, 1);
  expect(await Effect.runPromise(kitDigest(other))).toBe(await Effect.runPromise(kitDigest(one)));
  await writeFile(join(other, "b.js"), "c");
  expect(await Effect.runPromise(kitDigest(other))).not.toBe(
    await Effect.runPromise(kitDigest(one)),
  );
});

/** A registry fixture for npm's peer resolution; no public registry traffic. */
async function reactRegistry(packages: string) {
  const root = await tempFolder("react-registry");
  await cp(join(packages, "react"), join(root, "package"), { recursive: true });
  const archive = join(root, "react.tgz");
  await run(systemTar(), ["-czf", archive, "-C", root, "package"]);
  const bytes = await readFile(archive);
  const manifest = JSON.parse(await readFile(join(root, "package/package.json"), "utf8"));
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  let url = "";
  const server = createServer((request, response) => {
    if (request.url === "/react") {
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          name: "react",
          "dist-tags": { latest: manifest.version },
          versions: {
            [manifest.version]: { ...manifest, dist: { tarball: `${url}/react.tgz`, integrity } },
          },
        }),
      );
    } else if (request.url === "/react.tgz") response.end(bytes);
    else {
      response.statusCode = 404;
      response.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No registry port");
  url = `http://127.0.0.1:${address.port}`;
  return {
    url,
    close: () =>
      new Promise<void>((done, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : done()));
      }),
  };
}
