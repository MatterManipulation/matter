import { execFileSync } from "node:child_process";
import { chmod, cp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, test } from "vitest";
import { Marketplaces } from "../src/installer/marketplaces.ts";
import type { ConfirmationDecision } from "../src/sdk/confirmations.ts";
import { listedSource, type MarketplaceView } from "../src/sdk/marketplace.ts";
import { QUARK_PLATFORMS, quarkPlatformOf } from "../src/sdk/quark-platforms.ts";
import { agentMarketplaces } from "../src/server/agent-marketplaces.ts";
import { unmoved } from "../src/unmoved.ts";
import { askOf } from "./confirmations-of.ts";
import { loadInstalledQuarks, removeQuark } from "./home.ts";
import { buildEnvironment } from "./host-fixture.ts";
import { installerOn, marketplacesOn } from "./installer-services.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";

const FIXTURE = resolve("tests/fixtures/greeter");
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A marketplace: a bare repository holding the Greeter at `greeter/` beside
 * tooling, a clone to publish from, and a Matter home reading it. */
async function world({ keptBuilds }: { keptBuilds?: true } = {}) {
  const root = await tempFolder("marketplace");
  const work = join(root, "work");
  const url = join(root, "quarks.git");
  const run = (...args: string[]) =>
    execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
    }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", url]);
  await cp(FIXTURE, join(work, "greeter"), { recursive: true, filter: sourceOnly });
  await mkdir(join(work, "vendor"));
  await writeFile(join(work, "vendor", "kit.txt"), "tooling\n");
  const publish = (message: string) => {
    run("add", "-A");
    run("commit", "-q", "-m", message);
    run("push", "-q", url, "HEAD:refs/heads/main");
    return run("rev-parse", "HEAD");
  };
  const first = publish("Greeter 1.0.0");
  const home = join(root, "home");
  const logged: string[] = [];
  const installer = installerOn({
    home,
    ...buildEnvironment,
    ...(keptBuilds ? { keptBuilds } : {}),
    installed: () => loadInstalledQuarks(home),
    official: { url },
    logged,
  });
  // The installer and the marketplaces share Matter's copies of each repository.
  const { marketplaces } = installer;
  cleanups.push(() => installer.stop());
  const write = async (path: string, text: string) => {
    await mkdir(join(work, path, ".."), { recursive: true });
    await writeFile(join(work, path), text);
  };
  return { root, work, url, home, installer, marketplaces, logged, first, publish, write };
}

const official = (views: MarketplaceView[]) => {
  const [view] = views;
  if (!view) throw new Error("No official marketplace");
  return view;
};

describe("reading a marketplace", () => {
  test("lists each quark with its folder's tree, and its pictures and page when it has them", async () => {
    const w = await world();
    await w.write(
      "marketplace.json",
      JSON.stringify({ name: "Test quarks", description: "For tests." }),
    );
    await w.write("greeter/README.md", "# Greeter\n\nSays hello.\n");
    await w.write("greeter/screenshots/1.png", "png bytes");
    const manifest = JSON.parse(await readFile(join(w.work, "greeter/quark.json"), "utf8"));
    const permissions = [{ id: "greet", title: "Send greetings" }];
    await w.write("greeter/quark.json", JSON.stringify({ ...manifest, permissions }));
    w.publish("A page");
    const { marketplaces } = await w.marketplaces.read();
    const view = official(marketplaces);
    // Matter's own is "Matter" whatever its marketplace.json says; its line and icon are its creator's.
    expect(view).toMatchObject({ official: true, name: "Matter", description: "For tests." });
    if (view.read.state !== "read") throw new Error(`Not read: ${JSON.stringify(view.read)}`);
    expect(view.read.quarks).toEqual([
      {
        folder: "greeter",
        tree: execFileSync("git", ["-C", w.work, "rev-parse", "HEAD:greeter"], {
          encoding: "utf8",
        }).trim(),
        quark: expect.objectContaining({ id: "greeter", title: expect.any(String) }),
        readme: true,
        screenshots: 1,
      },
    ]);
    const page = await w.marketplaces.page(w.url, "greeter");
    expect(page.readme).toBe(
      "# Greeter\n\nSays hello.\n\n\n## Allowed actions\n\n- Send greetings",
    );
    expect(page.screenshots).toEqual([
      `data:image/png;base64,${Buffer.from("png bytes").toString("base64")}`,
    ]);
  });

  test("a page without a README still lists its declared action names literally", async () => {
    const w = await world();
    const manifest = JSON.parse(await readFile(join(w.work, "greeter/quark.json"), "utf8"));
    await w.write(
      "greeter/quark.json",
      JSON.stringify({
        ...manifest,
        permissions: [{ id: "greet", title: "Send [greetings] & notes" }],
      }),
    );
    w.publish("An allowed action");
    await w.marketplaces.read();
    expect(await w.marketplaces.page(w.url, "greeter")).toEqual({
      readme: String.raw`## Allowed actions

- Send \[greetings\] & notes`,
      screenshots: [],
    });
  });

  test("a marketplace the person adds is named by its creator, and has no name without one", async () => {
    const w = await world();
    const unnamed = join(w.root, "unnamed.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", unnamed]);
    execFileSync("git", ["-C", w.work, "push", "-q", unnamed, "HEAD:refs/heads/main"]);
    await w.marketplaces.add({ url: unnamed });
    await w.write("marketplace.json", JSON.stringify({ name: "Dana's quarks" }));
    w.publish("A name");
    const named = join(w.root, "named.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", named]);
    execFileSync("git", ["-C", w.work, "push", "-q", named, "HEAD:refs/heads/main"]);
    // Adding one reads it: no read of every marketplace again is needed.
    const [, first, second] = (await w.marketplaces.add({ url: named })).marketplaces;
    expect(first?.name).toBeUndefined();
    expect(second?.name).toBe("Dana's quarks");
  });

  test("a quark.json that doesn't fit stays listed, with its problem", async () => {
    const w = await world();
    await w.write("broken/quark.json", "{");
    w.publish("Broken");
    const view = official((await w.marketplaces.read()).marketplaces);
    if (view.read.state !== "read") throw new Error("Not read");
    expect(view.read.quarks).toContainEqual({ folder: "broken", problem: expect.any(String) });
  });

  test("an empty repository is an empty marketplace, and one Git can't reach says why", async () => {
    const w = await world();
    const empty = join(w.root, "empty.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", empty]);
    await w.marketplaces.add({ url: empty });
    await w.marketplaces.add({ url: join(w.root, "missing.git") });
    const { marketplaces } = await w.marketplaces.read();
    expect(marketplaces.map((view) => view.read)).toEqual([
      expect.objectContaining({ state: "read", commit: w.first }),
      { state: "read", quarks: [] },
      { state: "failed", problem: expect.objectContaining({ code: "GIT_REPO_NOT_FOUND" }) },
    ]);
    // Why it can't be read is Matter's log's, whole, once.
    expect(w.logged.filter((line) => line.includes("GIT_REPO_NOT_FOUND"))).toHaveLength(1);
  });

  test("reads only on asking, and a commit already read is never fetched again", async () => {
    const w = await world();
    const first = await w.marketplaces.read();
    const again = await w.marketplaces.read();
    expect(again).toEqual(first);
    await w.write("greeter/README.md", "New\n");
    w.publish("A README");
    // Not read again until asked.
    expect(official((await w.marketplaces.read()).marketplaces).read).toEqual(
      official(first.marketplaces).read,
    );
    const anew = official((await w.marketplaces.read({ url: w.url, again: true })).marketplaces);
    expect(anew.read).toMatchObject({ state: "read", commit: expect.not.stringMatching(w.first) });
  });

  test("the person's marketplaces are kept in the order added; Matter's own can't be removed", async () => {
    const w = await world();
    const other = join(w.root, "other.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", other]);
    await w.marketplaces.add({ url: other });
    await expect(w.marketplaces.add({ url: other })).rejects.toMatchObject({
      code: "MARKETPLACE_ADDED_ALREADY",
    });
    await expect(w.marketplaces.remove(w.url)).rejects.toMatchObject({
      code: "MARKETPLACE_OFFICIAL",
    });
    const reopened = marketplacesOn(w.home, { url: w.url });
    expect((await reopened.snapshot()).marketplaces.map((view) => view.url)).toEqual([
      w.url,
      other,
    ]);
    await reopened.remove(other);
    const again = marketplacesOn(w.home, { url: w.url });
    expect((await again.snapshot()).marketplaces.map((view) => view.url)).toEqual([w.url]);
  });

  test("a list that can't be read lists Matter's own alone, says why, and refuses to add", async () => {
    const w = await world();
    await mkdir(w.home, { recursive: true });
    await writeFile(join(w.home, "marketplaces.json"), "{ not json");
    const logged: string[] = [];
    const opened = marketplacesOn(w.home, { url: w.url }, { logged });
    await opened.snapshot();
    // Matter's log keeps why, whole.
    expect(logged.some((line) => line.includes("MARKETPLACES_UNREADABLE"))).toBe(true);
    expect(await opened.snapshot()).toMatchObject({
      marketplaces: [{ url: w.url }],
      problem: { code: "MARKETPLACES_UNREADABLE" },
    });
    // Refused as it was read: what the file said stays with it, for agents.
    const report = (await opened.snapshot()).problem?.report;
    expect(report).toBeDefined();
    await expect(opened.add({ url: join(w.root, "x.git") })).rejects.toMatchObject({
      code: "MARKETPLACES_UNREADABLE",
      detail: { report },
    });
    expect(await readFile(join(w.home, "marketplaces.json"), "utf8")).toBe("{ not json");
  });
  test("a list that can't be saved says so, coded, and lists what it did before", async () => {
    const w = await world();
    await mkdir(w.home, { recursive: true });
    const opened = marketplacesOn(w.home, { url: w.url });
    await opened.snapshot();
    // A folder where the list goes: it can't be saved, on every system.
    const list = join(w.home, "marketplaces.json");
    await rm(list, { force: true });
    await mkdir(list);
    try {
      // Its failure, never a defect: the window and an agent read its code.
      const failure = await opened.run(
        Marketplaces.use((marketplaces) => marketplaces.add({ url: join(w.root, "x.git") })).pipe(
          Effect.flip,
        ),
      );
      expect(failure).toMatchObject({ code: "HOME_FILE_WRITE_FAILED" });
    } finally {
      await rm(list, { recursive: true });
    }
    expect((await opened.snapshot()).marketplaces.map((view) => view.url)).toEqual([w.url]);
  });
});

/** A repository that is one quark at its root, the Greeter under `id`, as a
 * list names it, and the clone it is published from. */
async function quarkRepository(root: string, name: string, id = "greeter") {
  const work = join(root, `${name}-work`);
  const url = join(root, `${name}.git`);
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", url]);
  await cp(FIXTURE, work, { recursive: true, filter: sourceOnly });
  const manifest = JSON.parse(await readFile(join(work, "quark.json"), "utf8"));
  await writeFile(join(work, "quark.json"), JSON.stringify({ ...manifest, id, title: id }));
  const publish = async (message: string) => {
    const run = (...args: string[]) =>
      execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        encoding: "utf8",
      }).trim();
    run("add", "-A");
    run("commit", "-q", "-m", message);
    run("push", "-q", url, "HEAD:refs/heads/main");
    return run("rev-parse", "HEAD^{tree}");
  };
  return { url, work, tree: await publish(`${id} 1.0.0`), publish };
}

describe("a list of repositories", () => {
  test("lists each repository it names, one quark at its root, in its order, and a bad entry is its own", async () => {
    const w = await world();
    const greeter = await quarkRepository(w.root, "quark-greeter");
    const other = await quarkRepository(w.root, "quark-other", "other");
    const missing = join(w.root, "missing.git");
    const list = join(w.root, "list.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", list]);
    await w.write(
      "marketplace.json",
      JSON.stringify({
        name: "Listed",
        quarks: [other.url, greeter.url, greeter.url, "not a url", w.url, missing],
      }),
    );
    w.publish("A list");
    execFileSync("git", ["-C", w.work, "push", "-q", list, "HEAD:refs/heads/main"]);
    const [, listed] = (await w.marketplaces.add({ url: list })).marketplaces;
    expect(listed).toMatchObject({ name: "Listed", read: { state: "read" } });
    if (listed?.read.state !== "read") throw new Error("Not read");
    expect(listed.read.quarks).toEqual([
      expect.objectContaining({
        url: other.url,
        tree: other.tree,
        quark: expect.objectContaining({ id: "other" }),
      }),
      expect.objectContaining({
        url: greeter.url,
        tree: greeter.tree,
        quark: expect.objectContaining({ id: "greeter" }),
      }),
      { url: greeter.url, code: "MARKETPLACE_ENTRY_TWICE", problem: expect.any(String) },
      { url: "not a url", code: "MARKETPLACE_ENTRY_REFUSED", problem: expect.any(String) },
      // The marketplace's folders hold a quark, its root none: not one quark.
      { url: w.url, code: "MARKETPLACE_ENTRY_NOT_A_QUARK", problem: expect.any(String) },
      { url: missing, code: expect.stringMatching(/^GIT_/), problem: expect.any(String) },
    ]);
    expect(await w.marketplaces.page(greeter.url, undefined)).toEqual({ screenshots: [] });
    await expect(w.marketplaces.page(list, undefined)).rejects.toMatchObject({
      code: "MARKETPLACE_QUARK_UNKNOWN",
    });
  });

  test("mixes URLs and pins: a pin reads and installs exactly its commit, its tree checked, and a URL installs what its review resolved", async () => {
    const w = await world({ keptBuilds: true });
    const pinned = await quarkRepository(w.root, "quark-pinned", "pinned");
    const moving = await quarkRepository(w.root, "quark-moving", "moving");
    const wrong = await quarkRepository(w.root, "quark-wrong", "wrong");
    const head = (work: string) =>
      execFileSync("git", ["-C", work, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const pinnedAt = head(pinned.work);
    // Its branch moves past its pin.
    await writeFile(join(pinned.work, "README.md"), "Later\n");
    await pinned.publish("Later");
    const list = join(w.root, "list.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", list]);
    const newer = "https://example.invalid/newer.git";
    await w.write(
      "marketplace.json",
      JSON.stringify({
        name: "Mixed",
        quarks: [
          moving.url,
          { url: pinned.url, commit: pinnedAt, tree: pinned.tree, kit: "2026.11.01.20" },
          { url: wrong.url, commit: head(wrong.work), tree: "f".repeat(40) },
          { url: newer, commit: "a".repeat(40), tree: "b".repeat(40), kit: "2099.01.01.00" },
          { url: moving.url },
        ],
      }),
    );
    w.publish("A mixed list");
    execFileSync("git", ["-C", w.work, "push", "-q", list, "HEAD:refs/heads/main"]);
    const [, listed] = (await w.marketplaces.add({ url: list })).marketplaces;
    if (listed?.read.state !== "read") throw new Error("Not read");
    expect(listed.read.quarks).toEqual([
      expect.objectContaining({ url: moving.url, tree: moving.tree }),
      expect.objectContaining({
        url: pinned.url,
        commit: pinnedAt,
        tree: pinned.tree,
        pinned: true,
        readme: false,
        quark: expect.objectContaining({ id: "pinned" }),
      }),
      { url: wrong.url, code: "MARKETPLACE_PIN_MISMATCH", problem: expect.any(String) },
      // Never fetched: its host doesn't exist.
      { url: newer, code: "QUARK_NEEDS_NEWER_MATTER", problem: "Needs a newer Matter" },
      { url: moving.url, code: "MARKETPLACE_ENTRY_REFUSED", problem: expect.any(String) },
    ]);
    const [, pinnedView] = listed.read.quarks;
    if (!pinnedView) throw new Error("Not listed");
    const source = listedSource(listed, pinnedView);
    expect(source).toEqual({ url: pinned.url, ref: pinnedAt, list: { url: list } });
    // An agent reads its page by the source the list gives, pin and all.
    const market = askOf(
      agentMarketplaces({
        marketplaces: await w.marketplaces.service(),
        installer: await w.installer.service(),
        installed: unmoved(() => loadInstalledQuarks(w.home)),
      }),
      () => ({ waiting: false, outcome: Promise.resolve({ decision: "timeout" as const }) }),
    );
    await expect(
      market({ action: "page", source }, new AbortController().signal),
    ).resolves.toMatchObject({ ok: true, screenshots: [] });
    const review = await w.installer.prepare(source);
    expect(review).toMatchObject({
      source: { url: pinned.url, commit: pinnedAt, list: { url: list } },
    });
    await w.installer.accept(review.id);

    // A URL is resolved once, by its review: what installs is that commit, with no list pin.
    const reviewed = await w.installer.prepare({ url: moving.url });
    const resolvedAt = head(moving.work);
    await writeFile(join(moving.work, "README.md"), "Moved on\n");
    await moving.publish("Moved on");
    await w.installer.accept(reviewed.id);
    const installed = await loadInstalledQuarks(w.home);
    const installedPinned = installed.find((quark) => quark.manifest.id === "pinned");
    const installedMoving = installed.find((quark) => quark.manifest.id === "moving");
    expect(installedPinned?.source).toEqual({
      kind: "git",
      url: pinned.url,
      list: { url: list },
      commit: pinnedAt,
      tree: pinned.tree,
    });
    expect(installedMoving?.source).toEqual({
      kind: "git",
      url: moving.url,
      ref: "main",
      commit: resolvedAt,
      tree: moving.tree,
    });
    expect(installedMoving?.source).not.toHaveProperty("list");

    // Removing the pinned quark from the list marks it gone in the marketplace.
    await w.write("marketplace.json", JSON.stringify({ name: "Mixed", quarks: [moving.url] }));
    w.publish("Drop pinned");
    execFileSync("git", ["-C", w.work, "push", "-q", list, "HEAD:refs/heads/main"]);
    const afterDrop = await market(
      { action: "list", marketplace: list, refresh: true },
      new AbortController().signal,
    );
    expect(afterDrop).toMatchObject({
      ok: true,
      quarks: expect.arrayContaining([
        expect.objectContaining({
          id: "pinned",
          installed: true,
          gone: true,
          source: { url: pinned.url, list: { url: list } },
        }),
      ]),
    });
  });

  test("a pin with a path reads, checks and installs the quark in that folder at that commit", async () => {
    const w = await world({ keptBuilds: true });
    const tools = join(w.root, "tools-work");
    const url = join(w.root, "tools.git");
    execFileSync("git", ["init", "-q", "-b", "main", tools]);
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", url]);
    await cp(FIXTURE, join(tools, "quarks", "greeter"), { recursive: true, filter: sourceOnly });
    await writeFile(join(tools, "README.md"), "Tools\n");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", tools, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        encoding: "utf8",
      }).trim();
    git("add", "-A");
    git("commit", "-q", "-m", "Tools");
    git("push", "-q", url, "HEAD:refs/heads/main");
    const commit = git("rev-parse", "HEAD");
    const tree = git("rev-parse", `${commit}:quarks/greeter`);
    const list = join(w.root, "list.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", list]);
    await w.write(
      "marketplace.json",
      JSON.stringify({ name: "Tools", quarks: [{ url, commit, tree, path: "quarks/greeter" }] }),
    );
    w.publish("A list with a folder");
    execFileSync("git", ["-C", w.work, "push", "-q", list, "HEAD:refs/heads/main"]);
    const [, listed] = (await w.marketplaces.add({ url: list })).marketplaces;
    if (listed?.read.state !== "read") throw new Error("Not read");
    const [entry] = listed.read.quarks;
    expect(entry).toMatchObject({ url, folder: "quarks/greeter", commit, tree, pinned: true });
    if (!entry) throw new Error("Not listed");
    const source = listedSource(listed, entry);
    expect(source).toEqual({ url, ref: commit, path: "quarks/greeter", list: { url: list } });
    await w.installer.accept((await w.installer.prepare(source)).id);
    const [installed] = await loadInstalledQuarks(w.home);
    expect(installed?.source).toEqual({
      kind: "git",
      url,
      path: "quarks/greeter",
      list: { url: list },
      commit,
      tree,
    });
  });

  test("a listed quark installs from its own repository, which its update checks and its page read", async () => {
    const w = await world({ keptBuilds: true });
    const greeter = await quarkRepository(w.root, "quark-greeter");
    const list = join(w.root, "list.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", list]);
    await w.write("marketplace.json", JSON.stringify({ name: "Listed", quarks: [greeter.url] }));
    w.publish("A list");
    execFileSync("git", ["-C", w.work, "push", "-q", list, "HEAD:refs/heads/main"]);
    await w.marketplaces.add({ url: list });
    await w.installer.accept((await w.installer.prepare({ url: greeter.url })).id);
    const [installed] = await loadInstalledQuarks(w.home);
    expect(installed?.source).toMatchObject({ kind: "git", url: greeter.url, tree: greeter.tree });
    expect(installed?.source).not.toHaveProperty("path");
    const market = askOf(
      agentMarketplaces({
        marketplaces: await w.marketplaces.service(),
        installer: await w.installer.service(),
        installed: unmoved(() => loadInstalledQuarks(w.home)),
      }),
      () => ({ waiting: false, outcome: Promise.resolve({ decision: "timeout" as const }) }),
    );
    const signal = new AbortController().signal;
    const quarks = async () => {
      const reply = await market({ action: "list", marketplace: list, refresh: true }, signal);
      if (!reply.ok || !("quarks" in reply)) throw new Error(JSON.stringify(reply));
      return reply.quarks;
    };
    expect(await quarks()).toEqual([
      expect.objectContaining({ id: "greeter", source: { url: greeter.url }, installed: true }),
    ]);
    await writeFile(join(greeter.work, "README.md"), "Changed\n");
    await greeter.publish("Changed");
    expect(await quarks()).toEqual([
      expect.objectContaining({ id: "greeter", installed: true, update: true }),
    ]);
    await expect(
      market({ action: "page", source: { url: greeter.url }, refresh: true }, signal),
    ).resolves.toEqual({ ok: true, readme: "Changed\n", screenshots: [] });
    // A list's repository is read on its default branch alone.
    await expect(
      market({ action: "page", source: { url: greeter.url, ref: "main" } }, signal),
    ).resolves.toMatchObject({ ok: false, code: "MARKETPLACE_UNKNOWN" });
  });
});

describe("reviewing, then installing", () => {
  test("installs exactly the commit reviewed, whatever the branch or the files read since", async () => {
    const w = await world();
    const review = await w.installer.prepare({ url: w.url, path: "greeter" });
    expect(review).toMatchObject({ source: { commit: w.first }, quark: { id: "greeter" } });
    // What an agent reads, and might change: it installs nothing.
    const manifest = JSON.parse(await readFile(join(review.folder, "quark.json"), "utf8"));
    await writeFile(
      join(review.folder, "quark.json"),
      JSON.stringify({ ...manifest, title: "Changed" }),
    );
    await writeFile(join(review.folder, "src", "index.ts"), "throw new Error('Changed');\n");
    // The branch moves on before the person installs.
    await w.write("greeter/README.md", "Later\n");
    const later = w.publish("Later");
    const installed = await w.installer.accept(review.id);
    expect(installed.title).toBe(manifest.title);
    const [entry] = await loadInstalledQuarks(w.home);
    expect(entry?.source).toMatchObject({
      kind: "git",
      url: w.url,
      ref: "main",
      path: "greeter",
      commit: w.first,
    });
    const built = join(entry?.directory ?? "", "matter");
    const code = await Promise.all(
      (await readdir(built))
        .filter((file) => file.endsWith(".mjs"))
        .map((file) => readFile(join(built, file), "utf8")),
    );
    expect(code.join("\n")).not.toContain("Changed");
    // Installed, its copy goes.
    await expect(readdir(review.folder)).rejects.toThrow();
    // The newer commit changed the folder: an update.
    await w.installer.refresh();
    expect(w.installer.updateFor("greeter")).toEqual({ commit: later, version: "1.0.0" });
  });

  test("a review closed leaves no copy, and closes no other: the person's in another window, or an agent's", async () => {
    const w = await world();
    const review = await w.installer.prepare({ url: w.url, path: "greeter" });
    const agents = await w.installer.prepareInstall({ url: w.url, path: "greeter" });
    const another = await w.installer.prepare({ url: w.url, path: "greeter" });
    await w.installer.close(another.id);
    await expect(readdir(another.folder)).rejects.toThrow();
    expect(await readdir(review.folder)).toContain("quark.json");
    expect(await readdir(agents.review.folder)).toContain("quark.json");
    await agents.discard();
    await expect(readdir(agents.review.folder)).rejects.toThrow();
  });

  test("a connection's end closes the reviews it opened, and no other connection's", async () => {
    const w = await world();
    const leaving = w.installer.connect();
    const staying = w.installer.connect();
    const left = await leaving.prepare({ url: w.url, path: "greeter" });
    const kept = await staying.prepare({ url: w.url, path: "greeter" });
    await leaving.end();
    await expect(readdir(left.folder)).rejects.toThrow();
    await expect(w.installer.accept(left.id)).rejects.toMatchObject({ code: "QUARK_CHANGED" });
    expect(await readdir(kept.folder)).toContain("quark.json");
    expect(await w.installer.accept(kept.id)).toMatchObject({ id: "greeter" });
    // Its review taken by the install, the other's end closes nothing more.
    await staying.end();
  });

  // Windows deletes a read-only folder's files all the same: chmod can't make the copy stick there.
  test.skipIf(process.platform === "win32")(
    "a review whose copy can't be deleted is never accepted, and closing it again deletes it",
    async () => {
      const w = await world();
      const review = await w.installer.prepare({ url: w.url, path: "greeter" });
      await chmod(review.folder, 0o500);
      await expect(w.installer.close(review.id)).rejects.toThrow();
      await expect(w.installer.accept(review.id)).rejects.toMatchObject({ code: "QUARK_CHANGED" });
      await chmod(review.folder, 0o700);
      await w.installer.close(review.id);
      await expect(readdir(review.folder)).rejects.toThrow();
    },
  );

  test("a review of an update never updates the same package removed and installed again", async () => {
    const w = await world();
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    const review = await w.installer.prepare({ url: w.url, path: "greeter" });
    const [first] = await loadInstalledQuarks(w.home);
    if (!first) throw new Error("Not installed");
    await removeQuark(w.home, {
      id: "greeter",
      installation: first.installation,
      revision: first.revision,
    });
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    const [again] = await loadInstalledQuarks(w.home);
    // The same bytes, so the same revision: only the installation tells them apart.
    expect(again?.revision).toBe(first.revision);
    expect(again?.installation).not.toBe(first.installation);
    await expect(w.installer.accept(review.id)).rejects.toMatchObject({ code: "QUARK_CHANGED" });
  });

  test("a commit that changes only another folder is no update", async () => {
    const w = await world({ keptBuilds: true });
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    await w.write("vendor/kit.txt", "newer tooling\n");
    w.publish("Tooling");
    await w.installer.refresh();
    expect(w.installer.updateFor("greeter")).toBeUndefined();
  });

  test("an agent's install waits on the person's answer to its review, and an ID taken is refused first", async () => {
    const w = await world({ keptBuilds: true });
    const prepared = await w.installer.prepareInstall({ url: w.url, path: "greeter" });
    expect(prepared.review).toMatchObject({ kind: "install", quark: { id: "greeter" } });
    await prepared.install(new AbortController().signal);
    await prepared.discard();
    // Installed from a folder now, the same ID from the marketplace is taken.
    const local = join(w.root, "local-greeter");
    await cp(FIXTURE, local, { recursive: true, filter: sourceOnly });
    const folderOver = await w.installer.prepareFolder(local, { by: "agent", replace: true });
    await folderOver.install(new AbortController().signal);
    await folderOver.discard();
    await expect(w.installer.prepareInstall({ url: w.url, path: "greeter" })).rejects.toMatchObject(
      { code: "QUARK_ID_TAKEN" },
    );
    const replacing = await w.installer.prepareInstall(
      { url: w.url, path: "greeter" },
      { replace: true },
    );
    // The folder replaced the marketplace's, so it records what it was changed from.
    expect(replacing.replaces).toEqual({
      title: "Greeter",
      source: {
        kind: "folder",
        path: local,
        upstream: expect.objectContaining({ url: w.url, path: "greeter", version: "1.0.0" }),
      },
    });
    await replacing.discard();
  });

  test("a review's copy installs only from its Git source", async () => {
    const w = await world();
    const prepared = await w.installer.prepareInstall({ url: w.url, path: "greeter" });
    await expect(
      w.installer.installFolder(prepared.review.folder, { by: "agent" }),
    ).rejects.toMatchObject({ code: "QUARK_SOURCE_IS_REVIEW" });
    await prepared.discard();
  });

  test("a quark that uses something outside its folder isn't reviewed", async () => {
    const w = await world();
    const path = join(w.work, "greeter", "package.json");
    const manifest = JSON.parse(await readFile(path, "utf8").catch(() => "{}"));
    await writeFile(
      path,
      JSON.stringify({ ...manifest, dependencies: { shared: "file:../vendor" } }, null, 2),
    );
    w.publish("Outside");
    await expect(w.installer.prepare({ url: w.url, path: "greeter" })).rejects.toMatchObject({
      code: "QUARK_NOT_SELF_CONTAINED",
    });
  });

  test("a quark made for other systems than this one is neither reviewed nor installed here", async () => {
    const w = await world();
    const here = quarkPlatformOf(process.platform);
    const elsewhere = QUARK_PLATFORMS.find((each) => each !== here);
    if (!here || !elsewhere) throw new Error("Matter doesn't run on this system");
    const path = join(w.work, "greeter", "quark.json");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify({ ...manifest, platforms: [elsewhere] }));
    w.publish("Another system's");
    await expect(w.installer.prepare({ url: w.url, path: "greeter" })).rejects.toMatchObject({
      code: "QUARK_PLATFORM_UNSUPPORTED",
    });
    await expect(
      w.installer.installFolder(join(w.work, "greeter"), { by: "person" }),
    ).rejects.toMatchObject({
      code: "QUARK_PLATFORM_UNSUPPORTED",
    });
    // Named with this one, it is.
    await writeFile(path, JSON.stringify({ ...manifest, platforms: [elsewhere, here] }));
    w.publish("This system's too");
    await expect(w.installer.prepare({ url: w.url, path: "greeter" })).resolves.toMatchObject({
      quark: { id: "greeter" },
    });
  });

  test("a quark.json that is a link isn't read", async () => {
    const w = await world();
    await rm(join(w.work, "greeter", "quark.json"));
    await symlink("/etc/hosts", join(w.work, "greeter", "quark.json"));
    w.publish("Linked");
    await expect(w.installer.prepare({ url: w.url, path: "greeter" })).rejects.toMatchObject({
      code: "QUARK_NOT_SELF_CONTAINED",
    });
  });
});

describe("Matter's copy of a marketplace", () => {
  const copyOf = async (home: string) => {
    const folder = join(home, "cache", "repositories");
    const [name] = await readdir(folder);
    if (!name) throw new Error("No copy");
    return join(folder, name);
  };
  const has = (copy: string, commit: string) => {
    try {
      execFileSync("git", ["-C", copy, "cat-file", "-e", `${commit}^{commit}`], {
        stdio: "ignore",
      });
      return true;
    } catch {
      return false;
    }
  };

  test("holds only the commit last read, and a lock a killed fetch left stops no read", async () => {
    const w = await world();
    await w.marketplaces.read();
    const copy = await copyOf(w.home);
    expect(has(copy, w.first)).toBe(true);
    await w.write("greeter/README.md", "Newer\n");
    const newer = w.publish("Newer");
    await w.marketplaces.read({ url: w.url, again: true });
    // The commit read before is pruned.
    expect([has(copy, w.first), has(copy, newer)]).toEqual([false, true]);
    // A lock a killed fetch left stops nothing: only Matter's lane writes there.
    await writeFile(join(copy, "shallow.lock"), "");
    await w.write("greeter/README.md", "Newest\n");
    const newest = w.publish("Newest");
    const again = official((await w.marketplaces.read({ url: w.url, again: true })).marketplaces);
    expect(again.read).toMatchObject({ state: "read", commit: newest });
  });

  test("two marketplaces added at once are both kept", async () => {
    const w = await world();
    const [one, two] = ["one.git", "two.git"].map((name) => join(w.root, name));
    for (const url of [one, two])
      execFileSync("git", ["init", "-q", "--bare", "-b", "main", url ?? ""]);
    await Promise.all([w.marketplaces.add({ url: one }), w.marketplaces.add({ url: two })]);
    const reopened = marketplacesOn(w.home, { url: w.url });
    expect((await reopened.snapshot()).marketplaces.map((view) => view.url).sort()).toEqual(
      [w.url, one, two].sort(),
    );
  });
});

describe("what agents read of a marketplace", () => {
  test("a marketplace.json that doesn't fit is told, and a page alone lists quarks", async () => {
    const w = await world();
    await w.write("marketplace.json", JSON.stringify({ name: "" }));
    w.publish("A bad name");
    const market = askOf(
      agentMarketplaces({
        marketplaces: await w.marketplaces.service(),
        installer: await w.installer.service(),
        installed: unmoved(() => loadInstalledQuarks(w.home)),
      }),
      () => ({ waiting: false, outcome: Promise.resolve({ decision: "timeout" as const }) }),
    );
    const reply = await market({ action: "list", page: 1 }, new AbortController().signal);
    expect(reply).toMatchObject({
      ok: true,
      marketplaces: [{ state: "read", problem: { code: "MARKETPLACE_MANIFEST_INVALID" } }],
      quarks: [expect.objectContaining({ id: "greeter" })],
      page: 1,
    });
  });

  test("an update and a quark gone show from the commit read, with no update check", async () => {
    const w = await world({ keptBuilds: true });
    await w.installer.accept((await w.installer.prepare({ url: w.url, path: "greeter" })).id);
    const market = askOf(
      agentMarketplaces({
        marketplaces: await w.marketplaces.service(),
        installer: await w.installer.service(),
        installed: unmoved(() => loadInstalledQuarks(w.home)),
      }),
      () => ({ waiting: false, outcome: Promise.resolve({ decision: "timeout" as const }) }),
    );
    const list = async () => {
      const reply = await market(
        { action: "list", marketplace: w.url, refresh: true },
        new AbortController().signal,
      );
      if (!reply.ok || !("quarks" in reply)) throw new Error(JSON.stringify(reply));
      return reply.quarks;
    };
    expect(await list()).toEqual([expect.objectContaining({ id: "greeter", installed: true })]);
    await w.write("greeter/README.md", "Changed\n");
    w.publish("Changed");
    expect(await list()).toEqual([
      expect.objectContaining({ id: "greeter", installed: true, update: true }),
    ]);
    // Written for a newer kit, with a field this Matter doesn't know: no
    // update, and it needs a newer Matter.
    const manifest = JSON.parse(await readFile(join(w.work, "greeter", "quark.json"), "utf8"));
    await w.write(
      "greeter/quark.json",
      JSON.stringify({ ...manifest, kit: "2999.01.01.00", future: true }),
    );
    w.publish("For a newer Matter");
    const [newer] = (await list()) ?? [];
    expect(newer).toMatchObject({ id: "greeter", installed: true, needsNewerMatter: true });
    expect(newer?.update).toBeUndefined();
    // Installed from that very folder, it needs nothing.
    const tree = execFileSync("git", ["-C", w.work, "rev-parse", "HEAD:greeter"], {
      encoding: "utf8",
    }).trim();
    const file = join(w.home, "installed.json");
    const registry = JSON.parse(await readFile(file, "utf8"));
    registry.greeter.source.tree = tree;
    await writeFile(file, JSON.stringify(registry));
    const [same] = (await list()) ?? [];
    expect(same).toMatchObject({ id: "greeter", installed: true });
    expect([same?.update, same?.needsNewerMatter]).toEqual([undefined, undefined]);
    await rm(join(w.work, "greeter"), { recursive: true });
    w.publish("Gone");
    expect(await list()).toEqual([
      expect.objectContaining({ id: "greeter", installed: true, gone: true }),
    ]);
  });
});

describe("what agents do in a marketplace", () => {
  const signal = new AbortController().signal;

  test("a page is a listed quark's alone, read again on refresh, and the marketplaces alone list no quarks", async () => {
    const w = await world();
    await w.write("greeter/README.md", "First\n");
    w.publish("A page");
    const market = askOf(
      agentMarketplaces({
        marketplaces: await w.marketplaces.service(),
        installer: await w.installer.service(),
        installed: unmoved(() => loadInstalledQuarks(w.home)),
      }),
      () => ({ waiting: false, outcome: Promise.resolve({ decision: "timeout" as const }) }),
    );
    // The same folder on a branch not listed is no quark of the marketplace,
    // and the agent is told its own next step.
    await expect(
      market({ action: "page", source: { url: w.url, ref: "other", path: "greeter" } }, signal),
    ).resolves.toMatchObject({
      ok: false,
      code: "MARKETPLACE_UNKNOWN",
      guidance: "Give a quark's `source` exactly as matter_marketplaces lists it.",
    });
    const page = (refresh?: boolean) =>
      market(
        {
          action: "page",
          source: { url: w.url, path: "greeter" },
          ...(refresh ? { refresh } : {}),
        },
        signal,
      );
    await expect(page()).resolves.toEqual({ ok: true, readme: "First\n", screenshots: [] });
    await w.write("greeter/README.md", "Second\n");
    w.publish("Another page");
    await expect(page()).resolves.toMatchObject({ readme: "First\n" });
    await expect(page(true)).resolves.toMatchObject({ readme: "Second\n" });
    await expect(market({ action: "list" }, signal)).resolves.not.toHaveProperty("quarks");
    await expect(market({ action: "list", page: 1 }, signal)).resolves.toMatchObject({
      quarks: [expect.objectContaining({ id: "greeter" })],
    });
  });

  test("a marketplace is removed only as the person was shown it, and Matter's own isn't asked about", async () => {
    const w = await world();
    const other = join(w.root, "other.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", other]);
    execFileSync("git", ["-C", w.work, "push", "-q", other, "HEAD:refs/heads/main"]);
    await w.marketplaces.add({ url: other });
    const asked: string[] = [];
    const answers: (() => Promise<ConfirmationDecision>)[] = [];
    const market = askOf(
      agentMarketplaces({
        marketplaces: await w.marketplaces.service(),
        installer: await w.installer.service(),
        installed: unmoved(() => loadInstalledQuarks(w.home)),
      }),
      (input) => {
        asked.push(input.rows.map((row) => row.value).join(" "));
        const answer = answers.shift() ?? (async () => "timeout" as const);
        return { waiting: true, outcome: answer().then((decision) => ({ decision })) };
      },
    );
    await expect(market({ action: "remove", url: w.url }, signal)).resolves.toMatchObject({
      ok: false,
      code: "MARKETPLACE_OFFICIAL",
    });
    expect(asked).toEqual([]);
    // Put back on another branch while the person was asked: not what they saw.
    answers.push(async () => {
      await w.marketplaces.remove(other);
      await w.marketplaces.add({ url: other, ref: "main" });
      return "confirmed";
    });
    await expect(market({ action: "remove", url: other }, signal)).resolves.toMatchObject({
      ok: false,
      code: "MARKETPLACE_CHANGED",
    });
    answers.push(async () => "confirmed");
    await expect(market({ action: "remove", url: other }, signal)).resolves.toEqual({
      ok: true,
      removed: other,
    });
    expect(asked).toEqual([other, `${other} main`]);
    expect((await w.marketplaces.snapshot()).marketplaces.map((view) => view.url)).toEqual([w.url]);
  });
});
