import { execFileSync } from "node:child_process";
import { cp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Connection } from "../src/door/connection.ts";
import { makeBuildQueue } from "../src/installer/build-queue.ts";
import { gitFailures } from "../src/installer/git.ts";
import type { Installing } from "../src/installer/installs.ts";
import { Repositories } from "../src/installer/repositories.ts";
import { makeReviews, providersFirst } from "../src/installer/reviews.ts";
import { noStatus } from "../src/installer/status.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { OFFICIAL_MARKETPLACE, officialRepositoryUrl } from "../src/sdk/marketplace.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { loadInstalledQuarks } from "./home.ts";
import { buildEnvironment } from "./host-fixture.ts";
import { installerLayer, installerOn, type TestInstaller } from "./installer-services.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";
import { testSides } from "./test-connection.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Two Greeters in one repository, installed from it, and a way to publish a new version. */
async function world({
  dependsOn = {},
  keptBuilds,
}: {
  dependsOn?: Record<string, string>;
  /** Builds through `keptBuild`: the test reads nothing a build made. */
  keptBuilds?: true;
} = {}) {
  const root = await tempFolder("quark-updates");
  const work = join(root, "work");
  const url = join(root, "quarks.git");
  const run = (...args: string[]) =>
    execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
    }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", url]);
  const edit = async (folder: string, change: (manifest: Record<string, unknown>) => void) => {
    const path = join(work, folder, "quark.json");
    const manifest = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    change(manifest);
    await writeFile(path, JSON.stringify(manifest));
  };
  await cp(resolve("tests/fixtures/greeter"), join(work, "greeter"), {
    recursive: true,
    filter: sourceOnly,
  });
  await cp(resolve("tests/fixtures/greeter"), join(work, "other"), {
    recursive: true,
    filter: sourceOnly,
  });
  await edit("other", (manifest) => {
    manifest.id = "other";
    manifest.title = "Other";
  });
  const publish = () => {
    run("add", "-A");
    run("commit", "-q", "-m", "A change");
    run("push", "-q", url, "HEAD:refs/heads/main");
  };
  publish();
  const home = join(root, "home");
  const seen: string[][] = [];
  /** What the update checks ask the hosts, and whether they answer. */
  const hosts = { resolved: 0, outOfReach: false };
  const installer: TestInstaller = installerOn({
    home,
    base: watchedHosts(hosts),
    ...buildEnvironment,
    ...(keptBuilds ? { keptBuilds } : {}),
    // A provider as the installed manifests name them, which is all the order reads.
    installed: async () =>
      (await loadInstalledQuarks(home)).map((quark) => {
        const provider = dependsOn[quark.manifest.id];
        return provider
          ? ({
              ...quark,
              manifest: { ...quark.manifest, optionalDependencies: { [provider]: 1 } },
            } as unknown as typeof quark)
          : quark;
      }),
    changed: () => seen.push(installer.progress.map((build) => build.quark)),
  });
  cleanups.push(() => installer.stop());
  for (const path of ["greeter", "other"])
    await installer.accept((await installer.prepare({ url, path })).id);
  seen.length = 0;
  const bump = async (...folders: string[]) => {
    for (const folder of folders)
      await edit(folder, (manifest) => {
        manifest.version = "2.0.0";
      });
    publish();
  };
  return {
    root,
    url,
    installer,
    bump,
    edit,
    publish,
    hosts,
    building: () => seen.filter((quarks) => quarks.length),
  };
}

/** The installer's services, its repositories telling `hosts` each ref they
 * resolve, and failing as a host out of reach does while `outOfReach`. */
function watchedHosts(hosts: { resolved: number; outOfReach: boolean }) {
  const real = installerLayer();
  const watched = Layer.effect(
    Repositories,
    Effect.map(Repositories, (repositories) =>
      Repositories.of({
        ...repositories,
        resolve: (source) =>
          Effect.suspend(() => {
            hosts.resolved += 1;
            return hosts.outOfReach
              ? Effect.fail(new gitFailures.GIT_NETWORK({}))
              : repositories.resolve(source);
          }),
      }),
    ),
  ).pipe(Layer.provide(real));
  return Layer.merge(real, watched);
}

describe("checking", () => {
  test("a check says the version an update brings", async () => {
    const w = await world({ keptBuilds: true });
    await w.bump("greeter");
    await w.installer.refresh();
    expect(w.installer.updateFor("greeter")).toEqual({
      commit: expect.stringMatching(/^[0-9a-f]{40}$/),
      version: "2.0.0",
    });
    expect(w.installer.updateFor("other")).toBeUndefined();
  });

  test("a check asked to be fresh within a time reads again only once the last read is that old", async () => {
    const w = await world({ keptBuilds: true });
    const reads = {
      get length() {
        return w.hosts.resolved;
      },
    };
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      await w.installer.refresh();
      const first = reads.length;
      expect(first).toBeGreaterThan(0);
      now += 59_000;
      await w.installer.refresh({ fresh: 60_000 });
      expect(reads.length).toBe(first);
      now += 2_000;
      await w.installer.refresh({ fresh: 60_000 });
      expect(reads.length).toBeGreaterThan(first);
      // Unasked to be fresh, as main's paced check and an agent's refresh, it reads.
      const second = reads.length;
      await w.installer.refresh();
      expect(reads.length).toBeGreaterThan(second);
    } finally {
      vi.restoreAllMocks();
    }
  });

  test("a host out of reach keeps an update an earlier check found", async () => {
    const w = await world({ keptBuilds: true });
    await w.bump("greeter");
    await w.installer.refresh();
    const found = w.installer.updateFor("greeter");
    expect(found).toHaveProperty("commit");
    w.hosts.outOfReach = true;
    await w.installer.refresh();
    expect(w.installer.updateFor("greeter")).toEqual(found);
  });

  test("a repository gone replaces an update found and reports the problem when none was known", async () => {
    const w = await world({ keptBuilds: true });
    await w.bump("greeter");
    await w.installer.refresh();
    await rename(w.url, `${w.url}.gone`);
    await w.installer.refresh();
    expect(w.installer.updateFor("greeter")).toHaveProperty("problem");
    expect(w.installer.updateFor("other")).toHaveProperty("problem");
  });
});

describe("updating a quark this Matter can't run as built", () => {
  test("its review adds only the allowed actions it didn't declare, though this Matter's rules refuse its stored manifest", async () => {
    const w = await world({ keptBuilds: true });
    await w.edit("greeter", (manifest) => {
      manifest.version = "1.1.0";
      manifest.permissions = [{ id: "greet", title: "Greet people" }];
    });
    w.publish();
    await w.installer.refresh();
    await w.installer.accept((await w.installer.prepareUpdate("greeter")).id);
    // An older Matter stored its interface unversioned.
    const file = join(w.root, "home", "installed.json");
    const registry = JSON.parse(await readFile(file, "utf8"));
    registry.greeter.manifest.exports = { "greeter.greeter": 1 };
    await writeFile(file, JSON.stringify(registry));
    await w.edit("greeter", (manifest) => {
      manifest.version = "2.0.0";
      manifest.permissions = [
        { id: "greet", title: "Greet people" },
        { id: "wave", title: "Wave at people" },
      ];
    });
    w.publish();
    await w.installer.refresh();
    const review = await w.installer.prepareUpdate("greeter");
    expect(review.changes).toMatchObject({
      version: { from: "1.1.0", to: "2.0.0" },
      permissionsAdded: [{ id: "wave", title: "Wave at people" }],
      permissionsRemoved: [],
    });
  });

  test("a reviewed version that doesn't build for this Matter is named as the one not to take, though a newer one came meanwhile, which is offered", async () => {
    const w = await world({ keptBuilds: true });
    const index = join(w.root, "work", "greeter", "src", "index.ts");
    const working = await readFile(index, "utf8");
    // Version A: written for an older kit, and it doesn't build.
    await w.edit("greeter", (manifest) => {
      manifest.version = "2.0.0";
      manifest.kit = "2026.01.01.00";
    });
    await writeFile(index, `${working}\nexport const broken: string = 3;\n`);
    w.publish();
    await w.installer.refresh();
    const reviewed = await w.installer.prepareUpdate("greeter");
    const a = reviewed.source.kind === "git" ? reviewed.source.commit : undefined;
    if (!a) throw new Error("The review isn't of a Git commit");
    // Its author publishes B, which builds, before the person accepts A.
    await w.edit("greeter", (manifest) => {
      manifest.version = "2.0.1";
      manifest.kit = KIT;
    });
    await writeFile(index, working);
    w.publish();
    const failure = await w.installer.accept(reviewed.id).then(() => undefined, problemOf);
    expect(failure).toMatchObject({ code: "QUARK_NEEDS_UPDATE" });
    expect(w.installer.failed).toMatchObject([{ source: reviewed.source }]);
    // The guidance names A exactly, the one not to take again...
    expect(failure?.agentGuidance).toContain(a);
    expect(failure?.agentGuidance).toContain(MATTER_TOOLS.quarks);
    // ...and what an agent then reads offers B, at another commit: the person can take it.
    await w.installer.refresh();
    const offer = w.installer.updateFor("greeter");
    expect(offer).toMatchObject({ version: "2.0.1" });
    expect(offer && "commit" in offer ? offer.commit : a).not.toBe(a);
  });
});

describe("taking updates together", () => {
  test("installs each one reviewed, and leaves none offered", async () => {
    const w = await world({ keptBuilds: true });
    await w.bump("greeter", "other");
    await w.installer.refresh();
    const reviews = await Promise.all(
      ["greeter", "other"].map((id) => w.installer.prepareUpdate(id)),
    );
    const installs = await w.installer.acceptUpdates(reviews.map((review) => review.id));
    // On its way, none is offered, before any has built.
    expect(w.installer.updateFor("greeter")).toBeUndefined();
    expect(w.installer.updateFor("other")).toBeUndefined();
    expect((await Promise.all(installs)).map((manifest) => manifest.version)).toEqual([
      "2.0.0",
      "2.0.0",
    ]);
    expect(w.installer.updateFor("greeter")).toBeUndefined();
  });

  test("starts none when one review is closed", async () => {
    const w = await world({ keptBuilds: true });
    await w.bump("greeter", "other");
    await w.installer.refresh();
    const [open, closed] = await Promise.all(
      ["greeter", "other"].map((id) => w.installer.prepareUpdate(id)),
    );
    if (!open || !closed) throw new Error("No reviews");
    await w.installer.close(closed.id);
    await expect(w.installer.acceptUpdates([open.id, open.id])).rejects.toMatchObject({
      code: "QUARK_CHANGED",
    });
    await expect(w.installer.acceptUpdates([open.id, closed.id])).rejects.toMatchObject({
      code: "QUARK_CHANGED",
    });
    expect(w.installer.updateFor("greeter")).toHaveProperty("commit");
    await expect(w.installer.accept(open.id)).resolves.toMatchObject({ version: "2.0.0" });
  });

  test("one that fails offers its update again, keeps what's installed and stops no other", async () => {
    const w = await world({ keptBuilds: true });
    await w.bump("other");
    // Its manifest reads for the review, and its build fails.
    await w.edit("greeter", (manifest) => {
      manifest.version = "2.0.0";
    });
    await writeFile(join(w.root, "work", "greeter", "src", "index.ts"), "export const = ;\n");
    w.publish();
    await w.installer.refresh();
    const reviews = await Promise.all(
      ["greeter", "other"].map((id) => w.installer.prepareUpdate(id)),
    );
    const results = await Promise.allSettled(
      await w.installer.acceptUpdates(reviews.map((review) => review.id)),
    );
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(w.installer.updateFor("greeter")).toHaveProperty("commit");
    expect(w.installer.updateFor("other")).toBeUndefined();
    const failed = w.installer.failed.find((failure) => failure.quark === "greeter");
    expect(failed).toMatchObject({ kind: "update", by: "updates" });
  });
});

describe("taking updates together, in order", () => {
  test("a quark builds only once a provider among them has ended", async () => {
    const w = await world({ dependsOn: { greeter: "other" }, keptBuilds: true });
    await w.bump("greeter", "other");
    await w.installer.refresh();
    const reviews = await Promise.all(
      ["greeter", "other"].map((id) => w.installer.prepareUpdate(id)),
    );
    const results = await Promise.all(
      await w.installer.acceptUpdates(reviews.map((review) => review.id)),
    );
    // The Updates sheet matches results to its rows in review order.
    expect(results.map((each) => each.id)).toEqual(["greeter", "other"]);
    const seen = w.building();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.some((quarks) => quarks.includes("greeter") && quarks.includes("other"))).toBe(
      false,
    );
    expect(seen.find((quarks) => quarks.length)?.[0]).toBe("other");
  });

  test("taken again, the same failure shows again, even one dismissed", async () => {
    const w = await world({ keptBuilds: true });
    await w.edit("greeter", (manifest) => {
      manifest.version = "2.0.0";
    });
    await writeFile(join(w.root, "work", "greeter", "src", "index.ts"), "export const = ;\n");
    w.publish();
    const take = async () => {
      const review = await w.installer.prepareUpdate("greeter");
      await Promise.allSettled(await w.installer.acceptUpdates([review.id]));
      return w.installer.failed.find((failure) => failure.quark === "greeter")?.id;
    };
    const first = await take();
    const second = await take();
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
  });
});

describe("providersFirst", () => {
  const order = (items: readonly [string, ...string[]][]) =>
    providersFirst(
      items,
      ([id]) => id,
      ([, ...providers]) => providers,
    ).map(({ item: [id], providers }) => [id, providers]);

  test("puts a provider before what uses it, naming it", () => {
    expect(order([["app", "lib"], ["lib"], ["alone"]])).toEqual([
      ["lib", []],
      ["app", ["lib"]],
      ["alone", []],
    ]);
  });

  test("ignores a provider that isn't among them, and the quark itself", () => {
    expect(order([["app", "elsewhere", "app"]])).toEqual([["app", []]]);
  });

  test("quarks that need each other go in the order given, waiting on none ahead", () => {
    expect(
      order([
        ["a", "b"],
        ["b", "a"],
      ]),
    ).toEqual([
      ["a", []],
      ["b", ["a"]],
    ]);
  });
});

/** Reviews over a stand-in installer whose host's installed set is read by
 * `installed`, each review a copy of the greeter fixture: what each copy's
 * release did, and the status its updates leave. */
const reviewsOver = (installed: (read: number) => Effect.Effect<readonly never[]>) =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("reviews"));
    const lifetime = yield* Scope.make();
    const status = yield* SubscriptionRef.make(noStatus);
    const copies = yield* Ref.make<ReadonlySet<string>>(new Set());
    let fetched = 0;
    const released = { count: 0 };
    let reads = 0;
    const ctx = {
      home,
      status,
      copies,
      failureIds: new WeakMap(),
      host: { installed: Effect.suspend(() => installed(++reads)) },
      queue: yield* makeBuildQueue(1),
      repositories: {
        resolve: () => Effect.succeed({ ref: "main", commit: "1".repeat(40), pinned: false }),
        fetchQuark: () =>
          Effect.gen(function* () {
            fetched += 1;
            const folder = join(home, `copy-${fetched}`);
            yield* Effect.acquireRelease(
              Effect.promise(() =>
                cp(resolve("tests/fixtures/greeter"), folder, {
                  recursive: true,
                  filter: sourceOnly,
                }),
              ),
              () =>
                Effect.promise(async () => {
                  released.count += 1;
                  await rm(folder, { recursive: true, force: true });
                }),
            );
            return { folder, files: join(folder, "unused.tar"), tree: "2".repeat(40) };
          }),
      },
    } as unknown as Installing;
    const made = yield* makeReviews(ctx).pipe(Scope.provide(lifetime));
    // The window that opens them lasts the test.
    const window = yield* Connection.make("window", testSides().sides).pipe(
      Scope.provide(lifetime),
    );
    const reviews = {
      ...made,
      prepare: (raw: unknown) => made.prepare(raw).pipe(Effect.provideService(Connection, window)),
    };
    const left = Effect.gen(function* () {
      return {
        released: released.count,
        copies: (yield* Ref.get(copies)).size,
        taking: [...(yield* SubscriptionRef.get(status)).taking],
      };
    });
    return { reviews, lifetime, left, reads: Effect.sync(() => reads) };
  });

describe("taking updates together, interrupted", () => {
  it.live("before any install is forked, every copy goes and none stays taken", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      let holding = false;
      const { reviews, lifetime, left } = yield* reviewsOver(() =>
        holding
          ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never))
          : Effect.succeed([]),
      );
      const review = yield* reviews.prepare({ url: "https://example.test/repo.git" });
      holding = true;
      const accepting = yield* Effect.forkScoped(reviews.acceptUpdates([review.id]));
      yield* Deferred.await(reached);
      yield* Fiber.interrupt(accepting);
      yield* reviews.close();
      yield* Scope.close(lifetime, Exit.void);
      expect(yield* left).toEqual({ released: 1, copies: 0, taking: [] });
    }),
  );

  it.live(
    "an install under way ends as Matter quits, its copy going and its quark no longer taken",
    () =>
      Effect.gen(function* () {
        const building = yield* Deferred.make<void>();
        // Taking reads the installed set once after the review; the
        // install's own read, under way, never answers.
        let prepared = Number.POSITIVE_INFINITY;
        const { reviews, lifetime, left, reads } = yield* reviewsOver((read) =>
          read <= prepared + 1
            ? Effect.succeed([])
            : Deferred.succeed(building, undefined).pipe(Effect.andThen(Effect.never)),
        );
        const review = yield* reviews.prepare({ url: "https://example.test/repo.git" });
        prepared = yield* reads;
        const [install] = yield* reviews.acceptUpdates([review.id]);
        yield* Deferred.await(building);
        yield* Scope.close(lifetime, Exit.void);
        expect(Exit.hasInterrupts(yield* Effect.exit(install ?? Effect.void))).toBe(true);
        expect(yield* left).toEqual({ released: 1, copies: 0, taking: [] });
      }),
  );
});

/** A third-party marketplace list holding pinned entries for two quark
 * repositories (one at root, one in a subfolder), with a spy counting every
 * `resolve` and `at` read by URL. */
async function thirdPartyListWorld(listRef?: string) {
  const root = await tempFolder("list-updates");
  const gitIn = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
    }).trim();
  const makeRepo = async (name: string, folder: string | undefined, id: string, title: string) => {
    const work = join(root, `${name}-work`);
    const url = join(root, `${name}.git`);
    execFileSync("git", ["init", "-q", "-b", "main", work]);
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", url]);
    const dest = folder ? join(work, folder) : work;
    await cp(resolve("tests/fixtures/greeter"), dest, { recursive: true, filter: sourceOnly });
    const edit = async (change: (manifest: Record<string, unknown>) => void) => {
      const path = join(dest, "quark.json");
      const manifest = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
      change(manifest);
      await writeFile(path, JSON.stringify(manifest));
    };
    await edit((manifest) => {
      manifest.id = id;
      manifest.title = title;
    });
    const publish = (message = "Publish") => {
      gitIn(work, "add", "-A");
      gitIn(work, "commit", "-q", "-m", message);
      gitIn(work, "push", "-q", url, "HEAD:refs/heads/main");
      const commit = gitIn(work, "rev-parse", "HEAD");
      const tree = gitIn(work, "rev-parse", folder ? `${commit}:${folder}` : `${commit}^{tree}`);
      return { commit, tree };
    };
    const initial = publish("Initial");
    return { work, url, folder, edit, publish, initial };
  };
  const alpha = await makeRepo("alpha", undefined, "alpha", "Alpha");
  const beta = await makeRepo("beta", "quarks/beta", "beta", "Beta");
  const listWork = join(root, "list-work");
  const listUrl = join(root, "list.git");
  const branch = listRef ?? "main";
  execFileSync("git", ["init", "-q", "-b", branch, listWork]);
  execFileSync("git", ["init", "-q", "--bare", "-b", branch, listUrl]);
  const publishList = async (quarks: readonly unknown[], tag?: string) => {
    await writeFile(
      join(listWork, "marketplace.json"),
      JSON.stringify({ name: "Shared list", quarks }),
    );
    gitIn(listWork, "add", "-A");
    gitIn(listWork, "commit", "-q", "-m", "Update list");
    gitIn(listWork, "push", "-q", listUrl, `HEAD:refs/heads/${branch}`);
    if (tag) {
      gitIn(listWork, "tag", tag);
      gitIn(listWork, "push", "-q", listUrl, `refs/tags/${tag}`);
    }
    return gitIn(listWork, "rev-parse", "HEAD");
  };
  const listSpec = listRef === undefined ? { url: listUrl } : { url: listUrl, ref: listRef };
  const watched = {
    resolved: [] as string[],
    at: [] as string[],
    outOfReach: false,
  };
  const real = installerLayer();
  const base = Layer.merge(
    real,
    Layer.effect(
      Repositories,
      Effect.map(Repositories, (repositories) =>
        Repositories.of({
          ...repositories,
          resolve: (source) =>
            Effect.suspend(() => {
              watched.resolved.push(source.url);
              return watched.outOfReach
                ? Effect.fail(new gitFailures.GIT_NETWORK({}))
                : repositories.resolve(source);
            }),
          at: (source, resolved) =>
            Effect.suspend(() => {
              watched.at.push(source.url);
              return repositories.at(source, resolved);
            }),
        }),
      ),
    ).pipe(Layer.provide(real)),
  );
  const home = join(root, "home");
  const installer = installerOn({
    home,
    base,
    ...buildEnvironment,
    keptBuilds: true,
    installed: () => loadInstalledQuarks(home),
  });
  cleanups.push(() => installer.stop());
  return { root, home, alpha, beta, listUrl, listSpec, publishList, installer, watched, gitIn };
}

describe("third-party marketplace list pins", () => {
  test("install records list, deduplicates one list read across quarks, skips unchanged trees, and updates via prepareUpdate", async () => {
    const w = await thirdPartyListWorld("release");
    await w.publishList([
      { url: w.alpha.url, commit: w.alpha.initial.commit, tree: w.alpha.initial.tree },
      {
        url: w.beta.url,
        commit: w.beta.initial.commit,
        tree: w.beta.initial.tree,
        path: w.beta.folder,
      },
    ]);
    await w.installer.accept(
      (
        await w.installer.prepare({
          url: w.alpha.url,
          ref: w.alpha.initial.commit,
          list: w.listSpec,
        })
      ).id,
    );
    await w.installer.accept(
      (
        await w.installer.prepare({
          url: w.beta.url,
          ref: w.beta.initial.commit,
          path: w.beta.folder,
          list: w.listSpec,
        })
      ).id,
    );
    const before = await loadInstalledQuarks(w.home);
    expect(before.find((q) => q.manifest.id === "alpha")?.source).toEqual({
      kind: "git",
      url: w.alpha.url,
      list: { url: w.listUrl, ref: "release" },
      commit: w.alpha.initial.commit,
      tree: w.alpha.initial.tree,
    });
    expect(before.find((q) => q.manifest.id === "beta")?.source).toEqual({
      kind: "git",
      url: w.beta.url,
      path: "quarks/beta",
      list: { url: w.listUrl, ref: "release" },
      commit: w.beta.initial.commit,
      tree: w.beta.initial.tree,
    });

    // Unchanged pins: one list resolve, zero quark repository reads, no offers.
    w.watched.resolved.length = 0;
    w.watched.at.length = 0;
    await w.installer.refresh();
    expect(w.watched.resolved).toEqual([w.listUrl]);
    expect(w.watched.at).toEqual([w.listUrl]);
    expect(w.installer.updateFor("alpha")).toBeUndefined();
    expect(w.installer.updateFor("beta")).toBeUndefined();

    // A commit outside beta's folder changes commit but not tree: beta is not fetched.
    await writeFile(join(w.beta.work, "README.md"), "Outside folder\n");
    const betaUntouched = w.beta.publish("Outside folder");
    expect(betaUntouched.tree).toBe(w.beta.initial.tree);
    await w.alpha.edit((manifest) => {
      manifest.version = "2.0.0";
    });
    const alphaNext = w.alpha.publish("Alpha 2.0.0");
    await w.publishList([
      { url: w.alpha.url, commit: alphaNext.commit, tree: alphaNext.tree },
      {
        url: w.beta.url,
        commit: betaUntouched.commit,
        tree: betaUntouched.tree,
        path: w.beta.folder,
      },
    ]);
    w.watched.resolved.length = 0;
    w.watched.at.length = 0;
    await w.installer.refresh();
    expect(w.watched.resolved).toEqual([w.listUrl]);
    expect(w.watched.at).toEqual([w.listUrl, w.alpha.url]);
    expect(w.installer.updateFor("alpha")).toEqual({ commit: alphaNext.commit, version: "2.0.0" });
    expect(w.installer.updateFor("beta")).toBeUndefined();

    // Host out of reach keeps the update found earlier.
    w.watched.outOfReach = true;
    await w.installer.refresh();
    expect(w.installer.updateFor("alpha")).toEqual({ commit: alphaNext.commit, version: "2.0.0" });
    w.watched.outOfReach = false;

    // prepareUpdate + accept installs the new pin and keeps the list identity.
    const review = await w.installer.prepareUpdate("alpha");
    expect(review).toMatchObject({
      kind: "update",
      quark: { id: "alpha", version: "2.0.0" },
      source: {
        kind: "git",
        url: w.alpha.url,
        list: { url: w.listUrl, ref: "release" },
        commit: alphaNext.commit,
        tree: alphaNext.tree,
      },
    });
    expect("ref" in review.source).toBe(false);
    await w.installer.accept(review.id);
    expect(w.installer.updateFor("alpha")).toBeUndefined();
    const after = await loadInstalledQuarks(w.home);
    expect(after.find((q) => q.manifest.id === "alpha")?.source).toEqual({
      kind: "git",
      url: w.alpha.url,
      list: { url: w.listUrl, ref: "release" },
      commit: alphaNext.commit,
      tree: alphaNext.tree,
    });
  });

  test("handles newer kit without fetching quark repo, wrong tree, unlisted quark, and tag-pinned list", async () => {
    const w = await thirdPartyListWorld();
    await w.publishList(
      [{ url: w.alpha.url, commit: w.alpha.initial.commit, tree: w.alpha.initial.tree }],
      "v1",
    );
    await w.installer.accept(
      (
        await w.installer.prepare({
          url: w.alpha.url,
          ref: w.alpha.initial.commit,
          list: w.listSpec,
        })
      ).id,
    );
    // Beta installed from the list pinned to tag v1: never offers updates or reads list snapshot.
    await w.installer.accept(
      (
        await w.installer.prepare({
          url: w.beta.url,
          ref: w.beta.initial.commit,
          path: w.beta.folder,
          list: { url: w.listUrl, ref: "v1" },
        })
      ).id,
    );

    await w.alpha.edit((manifest) => {
      manifest.version = "2.0.0";
    });
    const alphaNext = w.alpha.publish("Alpha 2.0.0");

    // 1. Newer kit on the list pin: reported without touching alpha's repository.
    await w.publishList([
      {
        url: w.alpha.url,
        commit: alphaNext.commit,
        tree: alphaNext.tree,
        kit: "2099.01.01.00",
      },
    ]);
    w.watched.at.length = 0;
    await w.installer.refresh();
    expect(w.installer.updateFor("alpha")).toEqual({ newer: { version: "" } });
    expect(w.installer.updateFor("beta")).toBeUndefined();
    expect(w.watched.at).toEqual([w.listUrl]);
    await expect(w.installer.prepareUpdate("alpha")).rejects.toMatchObject({
      code: "QUARK_NEEDS_NEWER_MATTER",
    });

    // 2. Wrong tree on the list pin: MARKETPLACE_PIN_MISMATCH on both check and prepareUpdate.
    await w.publishList([{ url: w.alpha.url, commit: alphaNext.commit, tree: "f".repeat(40) }]);
    await w.installer.refresh();
    expect(w.installer.updateFor("alpha")).toMatchObject({
      problem: { code: "MARKETPLACE_PIN_MISMATCH" },
    });
    await expect(w.installer.prepareUpdate("alpha")).rejects.toMatchObject({
      code: "MARKETPLACE_PIN_MISMATCH",
    });

    // 3. Changed from a pin to a plain address: MARKETPLACE_UNLISTED saying it is no longer pinned.
    await w.publishList([w.alpha.url]);
    await w.installer.refresh();
    expect(w.installer.updateFor("alpha")).toMatchObject({
      problem: {
        code: "MARKETPLACE_UNLISTED",
        message: "Its marketplace no longer pins Alpha",
        guidance: expect.stringContaining("plain address"),
      },
    });
    await expect(w.installer.prepareUpdate("alpha")).rejects.toMatchObject({
      code: "MARKETPLACE_UNLISTED",
    });

    // 4. Removed completely from the list: says no longer lists Alpha.
    await w.publishList([]);
    await w.installer.refresh();
    expect(w.installer.updateFor("alpha")).toMatchObject({
      problem: {
        code: "MARKETPLACE_UNLISTED",
        message: "Its marketplace no longer lists Alpha",
      },
    });

    // 5. Deleted list repository: names the marketplace list's address, not the quark's.
    await rm(w.listUrl, { recursive: true, force: true });
    await w.installer.refresh();
    expect(w.installer.updateFor("alpha")).toMatchObject({
      problem: {
        code: "GIT_REPO_NOT_FOUND",
        message: "Its marketplace's list couldn't be found",
        guidance: expect.stringContaining("marketplace list's address"),
      },
    });
  });

  test("refuses invalid list combinations on prepare and invalid installed.json shapes", async () => {
    const w = await thirdPartyListWorld();
    const official = officialRepositoryUrl("quark-greeter");
    // Official repo cannot follow a third-party list, and never takes magic ref "listed".
    await expect(
      w.installer.prepare({ url: official, list: { url: w.listUrl } }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(
      w.installer.prepare({
        url: official,
        ref: "listed",
        list: { url: OFFICIAL_MARKETPLACE.url },
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    // Non-official repo cannot name Matter's official marketplace as its list.
    await expect(
      w.installer.prepare({
        url: w.alpha.url,
        ref: w.alpha.initial.commit,
        list: { url: OFFICIAL_MARKETPLACE.url },
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    // Third-party list pin must name a commit, not a branch.
    await expect(
      w.installer.prepare({
        url: w.alpha.url,
        ref: "main",
        list: { url: w.listUrl },
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    // A stored Git source carrying both ref and list, or neither, is refused strictly.
    const badHome = join(await tempFolder("bad-git-source"), "home");
    await w.publishList([
      { url: w.alpha.url, commit: w.alpha.initial.commit, tree: w.alpha.initial.tree },
    ]);
    await w.installer.accept(
      (
        await w.installer.prepare({
          url: w.alpha.url,
          ref: w.alpha.initial.commit,
          list: w.listSpec,
        })
      ).id,
    );
    const saved = JSON.parse(await readFile(join(w.home, "installed.json"), "utf8"));
    await cp(w.home, badHome, { recursive: true });
    saved.alpha.source = { ...saved.alpha.source, ref: "main" };
    await writeFile(join(badHome, "installed.json"), JSON.stringify(saved));
    await expect(loadInstalledQuarks(badHome)).rejects.toMatchObject({
      code: "HOME_FILE_UNREADABLE",
    });
    delete saved.alpha.source.ref;
    delete saved.alpha.source.list;
    await writeFile(join(badHome, "installed.json"), JSON.stringify(saved));
    await expect(loadInstalledQuarks(badHome)).rejects.toMatchObject({
      code: "HOME_FILE_UNREADABLE",
    });
  });
});
