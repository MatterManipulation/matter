import { mkdtempSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { afterEach, expect, test } from "vitest";
import { Home } from "../src/home/home.ts";
import { saveDescriptor } from "../src/home/quark-agents.ts";
import { type InstalledQuark, packageHash } from "../src/home/registry.ts";
import { type KitUnavailable, providerMissing } from "../src/installer/failures.ts";
import { packageRuntime } from "../src/installer/package-runtime.ts";
import { reasonFor } from "../src/installer/status.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { QuarkChange } from "../src/sdk/desktop.ts";
import { failureOf } from "../src/sdk/errors.ts";
import { Kit } from "../src/server/kit.ts";
import { builtElsewhere, nextToBuild, Rebuilds } from "../src/server/rebuilds.ts";
import { homeFilesOn, loadInstalledQuarks } from "./home.ts";
import { buildEnvironment, testHost } from "./host-fixture.ts";
import { installerOn } from "./installer-services.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A rebuild as a test answers it, and the set shown again. */
type Rebuild = (quark: InstalledQuark) => Promise<QuarkChange>;
type Reload = () => Promise<unknown>;

/**
 * Building again for `kit`, with the kit `prepared` (or failing as that
 * promise fails), over a home of the test's own whose quark agents are the
 * installations in `agents`: one build at a time, nothing on screen and no
 * agents, unless said, so the order is the pass's own.
 */
function pass(
  kit: string,
  prepared: Promise<unknown>,
  options: {
    readonly slots?: number;
    readonly seen?: () => readonly string[];
    readonly agents?: readonly string[];
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), "matter-rebuilds-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  // Its agents' records, written before any pass reads them.
  const agents = Effect.forEach(options.agents ?? [], (installation) =>
    saveDescriptor(
      home,
      installation,
      "helper",
      { name: "Helper", engine: "claude", folder: home },
      "a".repeat(32),
    ),
  ).pipe(Effect.provide(homeFilesOn(home)), Effect.orDie);
  const runtime = ManagedRuntime.make(
    Rebuilds.layer(kit, options.slots ?? 1).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(Kit, {
            packages: Effect.tryPromise({
              try: () => prepared.then(() => kit),
              catch: (error) => error as KitUnavailable,
            }),
          } as unknown as Kit["Service"]),
          homeFilesOn(home),
          Layer.succeed(Home, { path: home }),
        ),
      ),
    ),
  );
  cleanups.push(() => runtime.dispose());
  const of = (rebuild: Rebuild, reload: Reload) => ({
    rebuild: (quark: InstalledQuark) => Effect.promise(() => rebuild(quark)),
    reload: Effect.promise(reload) as Effect.Effect<QuarkChange>,
    seen: Effect.sync(() => options.seen?.() ?? []),
  });
  const use = <A>(work: (rebuilds: Rebuilds["Service"]) => Effect.Effect<A>) =>
    runtime.runPromise(Effect.andThen(agents, Rebuilds.use(work)));
  return {
    mark: (quarks: readonly InstalledQuark[]) => use((rebuilds) => rebuilds.mark(quarks)),
    run: (installed: readonly InstalledQuark[], rebuild: Rebuild, reload: Reload) =>
      use((rebuilds) => rebuilds.run(installed, of(rebuild, reload))),
    again: (quark: InstalledQuark, rebuild: Rebuild, reload: () => Promise<QuarkChange>) =>
      use((rebuilds) => rebuilds.again(quark, of(rebuild, reload))),
    provided: (now: readonly InstalledQuark[], rebuild: Rebuild, reload: Reload) =>
      use((rebuilds) => rebuilds.provided(now, of(rebuild, reload))),
  };
}
/** What this Matter builds packages for, and what another did. */
const RUNTIME = packageRuntime();
const OLDER = "0 another Matter";

const quark = (id: string, runtime: string | undefined, uses: string[] = [], error?: string) =>
  ({
    manifest: {
      id,
      ...(runtime ? { runtime } : {}),
      optionalDependencies: Object.fromEntries(
        uses.map((provider) => [provider, { [`${provider}.api`]: { version: 1, methods: {} } }]),
      ),
    },
    ...(error ? { error } : {}),
  }) as unknown as InstalledQuark;

test("what was built for another runtime, or before packages recorded one, waits to be built again, providers first", async () => {
  const board = quark("board", "old", ["notes"]);
  const notes = quark("notes", "old");
  const calendar = quark("calendar", undefined, ["board"]);
  const current = quark("current", "new");
  const broken = quark("broken", "new", [], "Installed package changed: broken");
  // Whatever reading a package built for another runtime found, it is built again.
  const refused = quark("refused", "old", [], "Its installed package doesn't fit Matter's rules");
  const installed = [board, notes, calendar, current, broken, refused];
  expect(builtElsewhere(installed, "new")).toEqual([board, notes, calendar, refused]);

  const rebuilt = pass("new", Promise.resolve("new"));
  const waiting = await rebuilt.mark(installed);
  // Waiting is no fault of the package: only the broken one, which this kit
  // built, has no `rebuild`.
  expect(waiting.map((each) => [each.manifest.id, Boolean(each.error), each.rebuild])).toEqual([
    ["board", true, {}],
    ["notes", true, {}],
    ["calendar", true, {}],
    ["current", false, undefined],
    ["broken", true, undefined],
    ["refused", true, {}],
  ]);
  expect(builtElsewhere(waiting, "new").map((each) => each.manifest.id)).toEqual([
    "board",
    "notes",
    "calendar",
    "refused",
  ]);

  // One whose build fails keeps that failure, code and all; the others go on.
  const failed = {
    code: "GIT_AUTH",
    message: "The repository needs credentials",
    guidance: "Sign in to the host",
  };
  const asked: string[] = [];
  await rebuilt.run(
    installed,
    async (each) => {
      asked.push(each.manifest.id);
      return each.manifest.id === "board"
        ? { ok: false, problem: failed }
        : { ok: true, quarks: { installed: [] } as never };
    },
    async () => {},
  );
  // Each is built once, providers first.
  expect(asked).toEqual(["notes", "board", "calendar", "refused"]);
  const marked = await rebuilt.mark(installed);
  const unbuilt = marked.find((each) => each.manifest.id === "board");
  expect(unbuilt?.rebuild).toEqual({ failed });
  // A failure the person can act on reads as it is.
  expect(unbuilt?.error).toBe(failed.message);
});

test("a build that fails again reads as what it means to the person, its failure kept whole for agents", async () => {
  const failed = {
    code: "QUARK_BUILD_FAILED",
    message: "The quark doesn't build",
    report: "src/index.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
  };
  const board = quark("board", "old");
  const rebuilt = pass("new", Promise.resolve("new"));
  await rebuilt.run(
    [board],
    async () => ({ ok: false, problem: failed }),
    async () => {},
  );
  const [marked] = await rebuilt.mark([board]);
  expect(marked?.rebuild).toEqual({ failed });
  // Not the tool's words: what it means for the person, as the install card says it.
  expect(marked?.error).not.toContain("TS2322");
  expect(marked?.error).not.toBe(failed.message);
});

test("a package Matter couldn't read is built after the providers it named", async () => {
  // Its rules refuse the consumer's manifest; the registry still reads whom it used.
  const consumer = quark(
    "consumer",
    "old",
    ["provider"],
    "Its installed package doesn't fit Matter's rules",
  );
  const provider = quark("provider", "old");
  const built = new Set<string>();
  const asked: string[] = [];
  const rebuilt = pass("new", Promise.resolve("new"));
  await rebuilt.run(
    [consumer, provider],
    async (each) => {
      asked.push(each.manifest.id);
      if (each.manifest.id === "consumer" && !built.has("provider"))
        return {
          ok: false,
          problem: { code: "QUARK_BUILD_FAILED", message: "No @matter/provider", guidance: "" },
        };
      built.add(each.manifest.id);
      return { ok: true, quarks: {} as never };
    },
    async () => {},
  );
  expect(asked).toEqual(["provider", "consumer"]);
  expect((await rebuilt.mark([consumer])).map((each) => each.rebuild)).toEqual([{}]);
});

test("a provider the person installed meanwhile counts as built for the quarks waiting on it", async () => {
  const consumer = quark("consumer", "old", ["provider"]);
  const provider = quark("provider", "old");
  let installed = false;
  const asked: string[] = [];
  const rebuilt = pass("new", Promise.resolve("new"));
  await rebuilt.run(
    [consumer, provider],
    async (each) => {
      asked.push(each.manifest.id);
      if (each.manifest.id === "provider") {
        // The person's own install of it came first.
        installed = true;
        return {
          ok: false,
          problem: { code: "QUARK_CHANGED", message: "provider changed", guidance: "" },
        };
      }
      return installed
        ? { ok: true, quarks: {} as never }
        : {
            ok: false,
            problem: { code: "QUARK_BUILD_FAILED", message: "No @matter/provider", guidance: "" },
          };
    },
    async () => {},
  );
  expect(asked).toEqual(["provider", "consumer"]);
  expect((await rebuilt.mark([consumer, provider])).map((each) => each.rebuild)).toEqual([{}, {}]);
});

test("a failure shows while the others build, and nothing is tried twice in a pass", async () => {
  const locked = quark("locked", "old");
  const cancelled = quark("cancelled", "old");
  const fine = quark("fine", "old");
  const rebuilt = pass("new", Promise.resolve("new"));
  const asked: string[] = [];
  let shownMeanwhile: unknown;
  await rebuilt.run(
    [locked, cancelled, fine],
    async (each) => {
      asked.push(each.manifest.id);
      if (each.manifest.id === "fine") {
        shownMeanwhile = (await rebuilt.mark([locked]))[0]?.rebuild;
        return { ok: true, quarks: {} as never };
      }
      return {
        ok: false,
        problem:
          each.manifest.id === "locked"
            ? { code: "GIT_AUTH", message: "Sign in", guidance: "" }
            : { code: "QUARK_INSTALL_CANCELLED", message: "Cancelled", guidance: "" },
      };
    },
    async () => {},
  );
  expect(shownMeanwhile).toMatchObject({ failed: { code: "GIT_AUTH" } });
  expect(asked).toEqual(["locked", "cancelled", "fine"]);
  expect((await rebuilt.mark([cancelled]))[0]?.rebuild).toMatchObject({
    failed: { code: "QUARK_INSTALL_CANCELLED" },
  });
});

test("what was built for another runtime is marked at once, before the kit is prepared", async () => {
  const rebuilt = pass("new", new Promise<string>(() => {}));
  const marked = await rebuilt.mark([quark("board", "old"), quark("notes", "new")]);
  expect(marked.map((each) => [each.manifest.id, each.rebuild !== undefined])).toEqual([
    ["board", true],
    ["notes", false],
  ]);
});

test("a kit that fails to prepare builds nothing, and what was built for another runtime stays unavailable, saying the kit's failure", async () => {
  let fail = (_error: Error) => {};
  const rebuilt = pass(
    "new",
    new Promise<string>((_resolve, reject) => {
      fail = reject;
    }),
  );
  const board = quark("board", "old");
  const notes = quark("notes", "new");
  const installed = [board, notes];
  expect((await rebuilt.mark(installed)).map((each) => each.rebuild)).toEqual([{}, undefined]);
  let asked = 0;
  let reloads = 0;
  const running = rebuilt.run(
    installed,
    async () => {
      asked++;
      return { ok: true, quarks: {} as never };
    },
    async () => {
      reloads++;
    },
  );
  fail(
    matterFailureOf({
      code: "KIT_UNAVAILABLE",
      message: "Matter's tools for building quarks aren't ready",
    }),
  );
  await running;
  // Shown again once, with why; no build was asked without a kit.
  expect([asked, reloads]).toEqual([0, 1]);
  // The package another runtime built still doesn't run; the one this runtime built does.
  expect(await rebuilt.mark(installed)).toEqual([
    {
      ...board,
      error: "Matter's tools for building quarks aren't ready",
      rebuild: {
        failed: {
          code: "KIT_UNAVAILABLE",
          message: "Matter's tools for building quarks aren't ready",
        },
      },
    },
    notes,
  ]);
});

test("a folder's quark is built again when it was built for another runtime, keeping its installation", async () => {
  const root = await tempFolder("rebuild");
  const home = join(root, "home");
  const folder = join(root, "greeter");
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true });
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  cleanups.push(() => installer.leave());
  const file = join(home, "installed.json");
  /** The registry with the greeter's stored manifest changed by `change`. */
  const stored = async (change: (manifest: Record<string, unknown>) => Record<string, unknown>) => {
    const registry = JSON.parse(await readFile(file, "utf8"));
    registry.greeter.manifest = change(registry.greeter.manifest);
    await writeFile(file, JSON.stringify(registry));
    const [quark] = await loadInstalledQuarks(home);
    if (!quark) throw new Error("Nothing installed");
    return quark;
  };
  expect((await installer.installFolder(folder, { by: "person" })).runtime).toBe(RUNTIME);
  const [current] = await loadInstalledQuarks(home);
  if (!current) throw new Error("Nothing installed");
  // Built for this runtime: it runs as it is.
  expect(builtElsewhere([current], RUNTIME)).toEqual([]);

  const before = await stored((manifest) => ({ ...manifest, runtime: OLDER }));
  expect(builtElsewhere([before], RUNTIME)).toEqual([before]);
  expect((await installer.rebuild(before)).runtime).toBe(RUNTIME);
  const [after] = await loadInstalledQuarks(home);
  expect(after).toMatchObject({ installation: before.installation, source: before.source });
  expect(builtElsewhere(after ? [after] : [], RUNTIME)).toEqual([]);
  const built = JSON.parse(await readFile(join(after?.directory ?? "", "quark.json"), "utf8"));
  expect(built.runtime).toBe(RUNTIME);

  // A package from before packages recorded a runtime records the kit that
  // built it instead: it reads as before, and is built from its source.
  const { runtime: _built, ...unversioned } = built;
  const recorded = { ...unversioned, kitBuild: "2026.11.05.07" };
  {
    // Its package says the same as its record, under its own hash.
    const registry = JSON.parse(await readFile(file, "utf8"));
    const copy = join(home, "packages", "legacy");
    await cp(join(home, "packages", registry.greeter.hash), copy, { recursive: true });
    await writeFile(join(copy, "quark.json"), JSON.stringify(recorded));
    const hash = await Effect.runPromise(packageHash(copy));
    await rename(copy, join(home, "packages", hash));
    registry.greeter = { ...registry.greeter, hash, manifest: recorded };
    await writeFile(file, JSON.stringify(registry));
  }
  const [legacy] = await loadInstalledQuarks(home);
  if (!legacy) throw new Error("Nothing installed");
  expect(legacy.error).toBeUndefined();
  expect(legacy.manifest.runtime).toBeUndefined();
  const unready = pass(RUNTIME, Promise.reject(new Error("no kit")));
  await unready.run(
    [legacy],
    async () => ({ ok: true, quarks: {} as never }),
    async () => {},
  );
  // With no kit to build it, it stays unavailable: what built it never runs it here.
  expect((await unready.mark([legacy]))[0]?.rebuild).toEqual({ failed: { message: "no kit" } });
  expect(builtElsewhere([legacy], RUNTIME)).toEqual([legacy]);
  expect((await installer.rebuild(legacy)).runtime).toBe(RUNTIME);
  const [rebuilt] = await loadInstalledQuarks(home);
  expect(rebuilt).toMatchObject({ installation: before.installation, error: undefined });
  // One built for this runtime that its rules now refuse, as a tightened
  // manifest schema whose epoch bump was missed would, is built again.
  let sound: Record<string, unknown> = {};
  const mine = await stored((manifest) => {
    sound = manifest;
    return { ...manifest, operations: 1 };
  });
  expect(mine.error).toBeDefined();
  expect(builtElsewhere([mine], RUNTIME)).toEqual([mine]);
  await stored(() => sound);

  // A folder that now holds another quark is not that quark built again.
  const manifest = JSON.parse(await readFile(join(folder, "quark.json"), "utf8"));
  await writeFile(join(folder, "quark.json"), JSON.stringify({ ...manifest, id: "someone-else" }));
  if (!rebuilt) throw new Error("Nothing installed");
  await expect(installer.rebuild(rebuilt)).rejects.toMatchObject({
    code: "QUARK_SOURCE_CHANGED",
  });
});

test("a consumer Matter can't load is built after its provider, against what was built for this runtime", async () => {
  const root = await tempFolder("rebuild-order");
  const home = join(root, "home");
  const folderOf = async (name: string) => {
    const folder = join(root, name);
    await mkdir(join(folder, "src"), { recursive: true });
    await writeFile(
      join(folder, "quark.json"),
      JSON.stringify({
        id: `example-${name}`,
        title: name,
        description: "Rebuild probe.",
        version: "1.0.0",
        kit: "2026.11.30.05",
      }),
    );
    if (name === "provider") {
      await mkdir(join(folder, "public"));
      await writeFile(
        join(folder, "public/package.json"),
        JSON.stringify({
          name: "@matter/example-provider",
          version: "1.0.0",
          type: "module",
          exports: { "./counter": "./counter.ts" },
        }),
      );
      await writeFile(
        join(folder, "public/counter.ts"),
        `import { publicInterface } from "@matter/sdk";
import * as Schema from "effect/Schema";
export const counter = publicInterface({ provider: "example-provider", name: "counter" }, { v1: {
  read: { input: {}, output: Schema.Int },
  add: { input: { by: Schema.Int }, output: Schema.Int },
} });`,
      );
      await writeFile(
        join(folder, "src/index.ts"),
        `import { defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { counter } from "../public/counter.js";
export default defineQuark({ services: [counter.v1], start: Effect.gen(function* () {
  const count = yield* Ref.make(0);
  return [implement(counter.v1, { read: () => Ref.get(count), add: ({ by }) => Ref.updateAndGet(count, (n) => n + by) })];
}) });`,
      );
    } else {
      await writeFile(
        join(folder, "src/index.ts"),
        `import { counter } from "@matter/example-provider/counter";
import { defineQuark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
export default defineQuark({ services: [], uses: [counter.v1], start: Effect.succeed([]) });`,
      );
    }
    return folder;
  };
  const provider = await folderOf("provider");
  const consumer = await folderOf("consumer");
  const installerOf = (rebuilt = pass(RUNTIME, Promise.resolve())) => {
    const installer = installerOn({
      home,
      ...buildEnvironment,
      // What the host may run, as main gives it: another kit's packages wait.
      installed: async () => rebuilt.mark(await loadInstalledQuarks(home)),
    });
    cleanups.push(() => installer.leave());
    return installer;
  };
  const old = installerOf();
  await old.installFolder(provider, { by: "person" });
  await old.installFolder(consumer, { by: "person" });

  // Another Matter built both; the provider's source changed since, and
  // this kit's rules refuse the consumer's package, which then names no
  // provider: it goes last.
  const contract = join(provider, "public", "counter.ts");
  await writeFile(
    contract,
    (await readFile(contract, "utf8")).replace(
      "input: { by: Schema.Int }",
      "input: { by: Schema.Int, note: Schema.optionalKey(Schema.String) }",
    ),
  );
  const file = join(home, "installed.json");
  const registry = JSON.parse(await readFile(file, "utf8"));
  const { "example-consumer": refused, "example-provider": offered } = registry;
  await writeFile(
    file,
    JSON.stringify({
      "example-consumer": {
        ...refused,
        manifest: { ...refused.manifest, runtime: OLDER, operations: 1 },
      },
      "example-provider": { ...offered, manifest: { ...offered.manifest, runtime: OLDER } },
    }),
  );

  const rebuilt = pass(RUNTIME, Promise.resolve());
  const installer = installerOf(rebuilt);
  const asked: string[] = [];
  await rebuilt.run(
    await loadInstalledQuarks(home),
    async (each) => {
      asked.push(each.manifest.id);
      try {
        await installer.rebuild(each);
        return { ok: true, quarks: {} as never };
      } catch (error) {
        return { ok: false, problem: failureOf(error) };
      }
    },
    async () => {},
  );
  expect(asked).toEqual(["example-provider", "example-consumer"]);
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanups.push(() => host.dispose());
  await host.start();
  expect(host.state.quarks.map((each) => [each.manifest.id, each.error ?? each.status])).toEqual([
    ["example-consumer", "ready"],
    ["example-provider", "ready"],
  ]);
  // It calls the provider as built for this runtime.
  const answer = await callNow(host, "example-provider", {
    service: "example-provider.counter@1",
    member: "add",
    input: { by: 2, note: "two" },
  });
  expect(answer).toBe(2);
  const installed = await loadInstalledQuarks(home);
  const manifestOf = (id: string) => installed.find((each) => each.manifest.id === id)?.manifest;
  // Built against the provider as it is now: its counter v1's members.
  expect(
    manifestOf("example-consumer")?.optionalDependencies?.["example-provider"]?.[
      "example-provider.counter"
    ]?.members,
  ).toEqual(manifestOf("example-provider")?.exports?.["example-provider.counter"]?.[1]);
});

test("one whose build failed for want of a provider is built again once Matter runs that provider, built by this kit, once for it as it is", async () => {
  // Its manifest names no providers, as one this kit's rules refused doesn't.
  const consumer = quark("consumer", "old");
  const stale = { ...quark("provider", "old"), revision: "p1" } as InstalledQuark;
  const missing = { code: "PROVIDER_MISSING", message: "It needs provider, which isn't running" };
  let providerRuns = false;
  const asked: string[] = [];
  const rebuild = async (each: InstalledQuark) => {
    asked.push(each.manifest.id);
    if (each.manifest.id === "provider")
      return { ok: false as const, problem: { code: "QUARK_BUILD_FAILED", message: "Old kit" } };
    return providerRuns
      ? { ok: true as const, quarks: {} as never }
      : { ok: false as const, problem: missing };
  };
  const rebuilt = pass("new", Promise.resolve("new"));
  // As Matter starts: the provider doesn't build on this kit, so neither does its consumer.
  await rebuilt.run([consumer, stale], rebuild, async () => {});
  expect(asked).toEqual(["consumer", "provider"]);
  // A change that brings no provider built for this runtime tries nothing.
  asked.length = 0;
  await rebuilt.provided([consumer, stale], rebuild, async () => {});
  expect(asked).toEqual([]);
  // The person updates the provider: its consumer is built again, once for it
  // as it is, and only once the provider can run.
  const updated = { ...quark("provider", "new"), revision: "p2" } as InstalledQuark;
  await rebuilt.provided(
    [consumer, { ...updated, error: "It didn't start" }],
    rebuild,
    async () => {},
  );
  expect(asked).toEqual([]);
  await rebuilt.provided([consumer, updated], rebuild, async () => {});
  await rebuilt.provided([consumer, updated], rebuild, async () => {});
  expect(asked).toEqual(["consumer"]);
  // Installed again, and running now: built.
  providerRuns = true;
  const again = { ...updated, revision: "p3" } as InstalledQuark;
  await rebuilt.provided([consumer, again], rebuild, async () => {});
  expect(asked).toEqual(["consumer", "consumer"]);
  const [marked] = await rebuilt.mark([consumer]);
  expect(marked?.rebuild).toEqual({});
});

test("Start again on one whose build failed reads as building at once, then builds it", async () => {
  const offline = quark("offline", "old");
  const rebuilt = pass("new", Promise.resolve("new"));
  let answer: Awaited<ReturnType<Parameters<typeof rebuilt.run>[1]>> = {
    ok: false,
    problem: { code: "QUARK_BUILD_FAILED", message: "npm is offline" },
  };
  const asked: string[] = [];
  const rebuild = async (each: InstalledQuark) => {
    asked.push(each.manifest.id);
    return answer;
  };
  await rebuilt.run([offline], rebuild, async () => {});
  expect((await rebuilt.mark([offline]))[0]?.rebuild?.failed?.message).toBe("npm is offline");
  answer = { ok: true, quarks: {} as never };
  const shown: (object | undefined)[] = [];
  const reload = async () => {
    shown.push((await rebuilt.mark([offline]))[0]?.rebuild);
    return { ok: true as const, quarks: {} as never };
  };
  await expect(rebuilt.again(offline, rebuild, reload)).resolves.toMatchObject({ ok: true });
  expect(asked).toEqual(["offline", "offline"]);
  // Its failure gone from the first, before the build's end could say anything.
  expect(shown[0]).toEqual({});
});

test("waiting quarks are tried once each for what Matter runs, and one that needs another tries again once that one is built", async () => {
  const board = quark("board", "old");
  const notes = quark("notes", "old");
  const missing = { code: "PROVIDER_MISSING", message: "A quark it needs isn't running" };
  const ready = new Set<string>();
  const asked: string[] = [];
  // Board needs Notes, and both need Infra.
  const rebuild = async (each: InstalledQuark) => {
    asked.push(each.manifest.id);
    const id = each.manifest.id;
    const can = ready.has("infra") && (id === "notes" || ready.has("notes"));
    if (!can) return { ok: false as const, problem: missing };
    ready.add(id);
    return { ok: true as const, quarks: {} as never };
  };
  const rebuilt = pass("new", Promise.resolve("new"));
  await rebuilt.run([board, notes], rebuild, async () => {});
  expect(asked).toEqual(["board", "notes"]);
  asked.length = 0;
  // Infra arrives: each is tried once, and Board fails, for Notes only built now.
  ready.add("infra");
  const infra = { ...quark("infra", "new"), revision: "i1" } as InstalledQuark;
  await rebuilt.provided([board, notes, infra], rebuild, async () => {});
  expect(asked).toEqual(["board", "notes"]);
  // Notes, built, runs as built for this runtime: Board is tried once more, and builds.
  const builtNotes = { ...quark("notes", "new"), revision: "n1" } as InstalledQuark;
  await rebuilt.provided([board, builtNotes, infra], rebuild, async () => {});
  await rebuilt.provided([board, builtNotes, infra], rebuild, async () => {});
  expect(asked).toEqual(["board", "notes", "board"]);
});

test("the next to build: providers first, then what is in use, then the order given", () => {
  const notes = quark("notes", "old");
  const board = quark("board", "old", ["notes"]);
  const shown = quark("shown", "old");
  const later = quark("later", "old");
  const rank = (each: InstalledQuark) => (each.manifest.id === "shown" ? 0 : 2);
  const ids = (picked: InstalledQuark | undefined) => picked?.manifest.id;
  // On screen goes first; Board waits for Notes, which this pass builds.
  expect(ids(nextToBuild([board, notes, shown, later], [], rank))).toBe("shown");
  expect(ids(nextToBuild([board, notes, later], [], rank))).toBe("notes");
  // While Notes builds, Board can't go, but what doesn't need it can.
  expect(ids(nextToBuild([board, later], [notes], rank))).toBe("later");
  expect(ids(nextToBuild([board], [notes], rank))).toBeUndefined();
  expect(ids(nextToBuild([board], [], rank))).toBe("board");
  // Two that wait on each other, with nothing building: the first goes.
  const one = quark("one", "old", ["two"]);
  const two = quark("two", "old", ["one"]);
  expect(ids(nextToBuild([one, two], [], rank))).toBe("one");
  expect(ids(nextToBuild([two], [one], rank))).toBeUndefined();
});

test("a pass builds its slots' worth at once, what is on screen first, then quarks with agents", async () => {
  const quiet = quark("quiet", "old");
  const agent = { ...quark("agent", "old"), installation: "with-agents" } as InstalledQuark;
  const shown = quark("shown", "old");
  const later = quark("later", "old");
  const ends = new Map<string, () => void>();
  const started: string[] = [];
  /** Answers once `count` builds have started. */
  const waiting: [count: number, resolve: () => void][] = [];
  const startedUpTo = (count: number) =>
    new Promise<void>((resolve) => {
      if (started.length >= count) resolve();
      else waiting.push([count, resolve]);
    });
  let atOnce = 0;
  let most = 0;
  const rebuilt = pass("new", Promise.resolve("new"), {
    slots: 2,
    seen: () => ["shown"],
    agents: ["with-agents"],
  });
  const running = rebuilt.run(
    [quiet, agent, shown, later],
    (each) => {
      started.push(each.manifest.id);
      for (const [count, resolve] of waiting) if (started.length >= count) resolve();
      most = Math.max(most, ++atOnce);
      return new Promise((resolve) =>
        ends.set(each.manifest.id, () => {
          atOnce--;
          resolve({ ok: true, quarks: {} as never });
        }),
      );
    },
    async () => {},
  );
  await startedUpTo(2);
  expect(started).toEqual(["shown", "agent"]);
  ends.get("agent")?.();
  await startedUpTo(3);
  expect(started).toEqual(["shown", "agent", "quiet"]);
  ends.get("shown")?.();
  ends.get("quiet")?.();
  await startedUpTo(4);
  ends.get("later")?.();
  await running;
  expect(started).toEqual(["shown", "agent", "quiet", "later"]);
  expect(most).toBe(2);
});

test("one that fails for want of a provider that came to run while it built is tried again", async () => {
  // Neither names the other, so both build at once.
  const consumer = quark("consumer", "old");
  const provider = quark("provider", "old");
  const builtProvider = { ...quark("provider", "new"), revision: "p1" } as InstalledQuark;
  const missing = { code: "PROVIDER_MISSING", message: "It needs provider, which isn't running" };
  const rebuilt = pass("new", Promise.resolve("new"), { slots: 2 });
  const asked: string[] = [];
  let providerRuns = (_: unknown) => {};
  const providerRan = new Promise((resolve) => {
    providerRuns = resolve;
  });
  let afterProvider: Promise<void> | undefined;
  const rebuild = async (each: InstalledQuark) => {
    asked.push(each.manifest.id);
    if (each.manifest.id === "provider") {
      // Its change runs: Matter now runs it, built by this kit.
      afterProvider = rebuilt.provided([consumer, builtProvider], rebuild, async () => {});
      providerRuns(undefined);
      return { ok: true as const, quarks: {} as never };
    }
    if (asked.filter((id) => id === "consumer").length > 1)
      return { ok: true as const, quarks: {} as never };
    // It copied the contracts before the provider ran, and fails after.
    await providerRan;
    return { ok: false as const, problem: missing };
  };
  await rebuilt.run([consumer, provider], rebuild, async () => {});
  await afterProvider;
  expect(asked).toEqual(["consumer", "provider", "consumer"]);
  expect((await rebuilt.mark([consumer]))[0]?.rebuild).toEqual({});
});

test("a rebuild that fails for want of a provider isn't tried again once the person installed it with this kit", async () => {
  const consumer = quark("consumer", "old");
  const missing = { code: "PROVIDER_MISSING", message: "It needs provider, which isn't running" };
  const asked: string[] = [];
  const rebuild = async (each: InstalledQuark) => {
    asked.push(each.manifest.id);
    return { ok: false as const, problem: missing };
  };
  const rebuilt = pass("new", Promise.resolve("new"));
  await rebuilt.run([consumer], rebuild, async () => {});
  const provider = { ...quark("provider", "new"), revision: "p1" } as InstalledQuark;
  // The person installed the consumer again meanwhile, built for this runtime.
  const reinstalled = { ...quark("consumer", "new"), revision: "c2" } as InstalledQuark;
  await rebuilt.provided([reinstalled, provider], rebuild, async () => {});
  expect(asked).toEqual(["consumer"]);
});

test("a failed install means to the person what its own failure says: each Git failure in its words, a build by whether Matter changed", () => {
  for (const code of ["GIT_REF_NOT_FOUND", "GIT_FAILED", "GIT_NETWORK", "PROVIDER_MISSING"]) {
    const problem = { code, message: `the words of ${code}` };
    expect(reasonFor("rebuild", problem)).toBe(problem.message);
  }
  const build = { code: "QUARK_BUILD_FAILED", message: "The quark doesn't build" };
  expect(reasonFor("rebuild", build)).not.toBe(reasonFor("install", build));
  expect(reasonFor("install", { message: "anything thrown" })).not.toContain("anything thrown");
});

test("a quark waiting for a marketplace provider that only needs its own update says it waits for that update, and only a build again promises to try once more", () => {
  const behind = {
    ...quark("infra", "old"),
    manifest: { id: "infra", title: "Infrastructure" },
    error: "It was made for an older Matter and needs an update",
    rebuild: { failed: { code: "QUARK_NEEDS_UPDATE", message: "needs an update" } },
    source: {
      kind: "git",
      url: "https://example.com/quarks.git",
      ref: "main",
      path: "infra",
      commit: "1".repeat(40),
      tree: "2".repeat(40),
    },
  } as unknown as InstalledQuark;
  const again = providerMissing(["infra"], [behind], true);
  expect(again.message).toBe("It waits for Infrastructure to be updated");
  expect(again.detail).toEqual({ providers: ["infra"] });
  // Matter tries a build again once the provider runs; a new install, it doesn't.
  const fresh = providerMissing(["infra"], [behind], false);
  expect(fresh.message).toBe(again.message);
  expect(fresh.guidance).not.toBe(again.guidance);
  // One made from a folder has no update to wait for: it needs changes, and isn't working.
  const folder = {
    ...behind,
    source: { kind: "folder", path: "/quarks/infra" },
  } as unknown as InstalledQuark;
  expect(providerMissing(["infra"], [folder], true).message).toContain("isn't working");
  // One not installed, or failing otherwise, is missing as before.
  expect(providerMissing(["infra"], [], true).message).toContain(
    "isn't installed or isn't working",
  );
  const crashed = {
    ...behind,
    rebuild: undefined,
    error: "It crashed",
  } as unknown as InstalledQuark;
  expect(providerMissing(["infra"], [crashed], true).message).toContain("isn't working");
});
