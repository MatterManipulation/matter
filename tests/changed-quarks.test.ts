import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { afterEach, describe, expect, test } from "vitest";
import { Permissions } from "../src/home/permissions.ts";
import { InstalledQuarks } from "../src/home/registry.ts";
import { collectUpstream } from "../src/installer/changed-quarks.ts";
import { Repositories } from "../src/installer/repositories.ts";
import type { Site } from "../src/installer/site-transport.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import type { ConfirmationInput } from "../src/sdk/confirmations.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { OFFICIAL_MARKETPLACE, officialRepositoryUrl } from "../src/sdk/marketplace.ts";
import { LISTING_PATH } from "../src/sdk/marketplace-site.ts";
import { quarkInstallFolderInputSchema } from "../src/sdk/quark-installs.ts";
import { agentInstalls } from "../src/server/agent-installs.ts";
import { unmoved } from "../src/unmoved.ts";
import { askOf } from "./confirmations-of.ts";
import { loadInstalledQuarks, removeQuark } from "./home.ts";
import { buildEnvironment } from "./host-fixture.ts";
import { installerOn } from "./installer-services.ts";
import { pinOf, signedListing, TEST_KEYS } from "./official-listing.ts";
import { fetching } from "./site-fetch.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";

const FIXTURE = resolve("tests/fixtures/greeter");
/** The Greeter's own repository, which Matter's marketplace lists. */
const OFFICIAL = officialRepositoryUrl("quark-greeter");
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Matter's marketplace through a stand-in for Matter's site: the Greeter's
 * own repository, the listing that pins its head, and a Matter home
 * installing from it. */
async function world() {
  const root = await tempFolder("changed");
  const work = join(root, "quark-greeter");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
    }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  await cp(FIXTURE, work, { recursive: true, filter: sourceOnly });
  const publish = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const first = publish("Greeter 1.0.0");
  // The listing pins whatever the repository's head is, as if its pin were
  // moved at each publish.
  const pack = (commit: string) =>
    new Uint8Array(
      execFileSync("git", [
        "-C",
        work,
        "-c",
        "core.autocrlf=false",
        "archive",
        "--format=tar.gz",
        `--prefix=quark-greeter-${commit.slice(0, 7)}/`,
        commit,
      ]),
    );
  const address = "https://site.test";
  const site: Site = {
    address,
    fetch: fetching(async (url) => {
      const path = new URL(url).pathname;
      if (path === LISTING_PATH) {
        const commit = git("rev-parse", "HEAD");
        const manifest = JSON.parse(git("show", `${commit}:quark.json`));
        const pin = pinOf({
          address,
          repository: "quark-greeter",
          commit,
          tree: git("rev-parse", `${commit}^{tree}`),
          archive: pack(commit),
          summary: {
            id: manifest.id,
            title: manifest.title,
            version: manifest.version,
            summary: manifest.description,
          },
        });
        return new Response(signedListing({ name: "Matter", commit, quarks: [pin] }));
      }
      const commit = /^\/marketplace\/archives\/quark-greeter\/([0-9a-f]{40})\.tar\.gz$/.exec(
        path,
      )?.[1];
      if (!commit) return new Response("Not found", { status: 404 });
      return new Response(pack(commit));
    }),
  };
  const home = join(root, "home");
  // What it builds is the Greeter: every test here reads what the installer decided.
  const installer = installerOn({
    home,
    site,
    keptBuilds: true,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  cleanups.push(() => installer.stop());
  const edit = async (folder: string, file: string, change: (text: string) => string) =>
    writeFile(join(folder, file), change(await readFile(join(folder, file), "utf8")));
  const greeter = async () => {
    const [quark] = await loadInstalledQuarks(home);
    if (!quark) throw new Error("Nothing installed");
    return quark;
  };
  return { root, work, home, git, publish, first, installer, edit, greeter, site };
}

/** Git's ID of a folder's files, as `git write-tree` makes it. */
function treeOf(folder: string, root: string) {
  const scratch = join(root, `tree-${Math.random().toString(36).slice(2)}`);
  execFileSync("git", ["init", "-q", scratch]);
  execFileSync("cp", ["-R", `${folder}/.`, scratch]);
  execFileSync("git", ["-C", scratch, "add", "-A"]);
  return execFileSync("git", ["-C", scratch, "write-tree"], { encoding: "utf8" }).trim();
}

const confirming = (decision: "confirmed" | "cancelled") => () => ({
  waiting: false,
  outcome: Promise.resolve({ decision }),
});

/** Matter's agent's install, putting it to the person, who answers `decision`. */
const agentInstall = (
  w: Awaited<ReturnType<typeof world>>,
  decision: "confirmed" | "cancelled",
) => {
  const asked: unknown[] = [];
  const ask = agentInstalls({
    installer: w.installer.serviceNow(),
    change: (install) =>
      unmoved(() =>
        w.installer.run(install).then(
          () => ({ ok: true as const, quarks: { installed: [], building: [], failed: [] } }),
          (error: unknown) => ({ ok: false as const, problem: problemOf(error) }),
        ),
      ),
    running: Effect.succeed([]),
    state: Effect.succeed({ quarks: [] } as never),
  });
  const install = askOf(ask, (input) => {
    asked.push(input);
    return confirming(decision)();
  });
  return { asked, install };
};

/** Greeter installed from Matter's marketplace, its source written into the
 * workshop and changed there, and installed over the original. */
async function changedGreeter(w: Awaited<ReturnType<typeof world>>) {
  await w.installer.accept((await w.installer.prepare({ url: OFFICIAL })).id);
  const original = await w.greeter();
  if (original.source.kind !== "git") throw new Error("Not from the marketplace");
  const yours = join(w.root, "workshop", "greeter");
  await w.installer.writeSource("greeter", yours);
  // Its exact source: Git's own tree of it.
  if (process.platform !== "win32") expect(treeOf(yours, w.root)).toBe(original.source.tree);
  await w.edit(yours, "quark.json", (text) =>
    text.replace(/"description": "[^"]*"/, '"description": "My own greeter."'),
  );
  const replacing = await w.installer.prepareFolder(yours, { by: "agent", replace: true });
  await replacing.install(new AbortController().signal);
  await replacing.discard();
  return { yours, original: original.source };
}

/** The original's next version: a new description and version, and a new file. */
async function publishUpdate(w: Awaited<ReturnType<typeof world>>) {
  await w.edit(w.work, "quark.json", (text) =>
    text
      .replace('"version": "1.0.0"', '"version": "1.1.0"')
      .replace('"title": "Greeter"', '"title": "Greeter Plus"')
      .replace(/"description": "[^"]*"/, '"description": "Greets, better."'),
  );
  await writeFile(join(w.work, "NOTES.md"), "New in 1.1.0\n");
  const next = w.publish("Greeter 1.1.0");
  await w.installer.refresh();
  return { next, tree: w.git("rev-parse", `${next}^{tree}`) };
}

/** What the agent brings into the person's folder: the update's version and
 * new file, their description kept. */
async function merge(w: Awaited<ReturnType<typeof world>>, latest: string, yours: string) {
  await w.edit(yours, "quark.json", (text) =>
    text.replace('"version": "1.0.0"', '"version": "1.1.0"'),
  );
  // Copied as an agent does, writable as the original is.
  await cp(join(latest, "NOTES.md"), join(yours, "NOTES.md"));
}

describe("a quark the person changed from Matter's marketplace", () => {
  test.skipIf(process.platform === "win32")(
    "is written from its exact source, records what it was changed from, hears its original's update, and is changed from it once the agent brings it in",
    async () => {
      const w = await world();
      const { yours, original } = await changedGreeter(w);
      expect((await w.greeter()).source).toEqual({
        kind: "folder",
        path: yours,
        upstream: {
          url: OFFICIAL,
          list: { url: OFFICIAL_MARKETPLACE.url },
          commit: w.first,
          tree: original.tree,
          version: "1.0.0",
          title: "Greeter",
        },
      });
      // Nothing new upstream: no update, whatever the person's copy holds.
      await w.installer.refresh();
      expect(w.installer.updateFor("greeter")).toBeUndefined();

      // The original moves on: an update to bring in, never one to install over it.
      const { next, tree } = await publishUpdate(w);
      expect(w.installer.updateFor("greeter")).toEqual({
        upstream: { commit: next, tree, version: "1.1.0", title: "Greeter Plus" },
      });

      // The original at both commits, and what each side changed.
      const upstream = await w.installer.writeUpstream("greeter");
      expect(upstream).toMatchObject({
        update: { commit: next, version: "1.1.0" },
        changes: { update: ["NOTES.md"], yours: [], both: ["quark.json"] },
      });
      expect(await readFile(join(upstream.latest, "NOTES.md"), "utf8")).toBe("New in 1.1.0\n");
      expect((await readdir(dirname(upstream.base))).sort()).toEqual(["base", "latest"]);
      // No quark installs from those originals, even replacing it.
      await expect(
        w.installer.prepareFolder(upstream.latest, { by: "agent", replace: true }),
      ).rejects.toMatchObject({ code: "QUARK_SOURCE_IS_UPSTREAM" });

      // Installed again without naming the update, it is still changed from the original before.
      await w.edit(yours, "quark.json", (text) => text.replace("My own greeter.", "My greeter."));
      const again = agentInstall(w, "confirmed");
      expect(
        await again.install({ folder: yours, replace: false }, new AbortController().signal),
      ).toMatchObject({ ok: true });
      expect((await w.greeter()).source).toMatchObject({ upstream: { commit: w.first } });
      expect(w.installer.updateFor("greeter")).toMatchObject({ upstream: { commit: next } });

      // Brought into their folder and installed naming the update: no card,
      // and it is changed from that update now.
      await merge(w, upstream.latest, yours);
      const brought = agentInstall(w, "confirmed");
      expect(
        await brought.install(
          { folder: yours, replace: false, upstream: next },
          new AbortController().signal,
        ),
      ).toMatchObject({ ok: true });
      expect(brought.asked).toEqual([]);
      const after = await w.greeter();
      expect(after.manifest).toMatchObject({ version: "1.1.0", description: "My greeter." });
      expect(after.source).toEqual({
        kind: "folder",
        path: yours,
        upstream: {
          url: OFFICIAL,
          list: { url: OFFICIAL_MARKETPLACE.url },
          commit: next,
          tree,
          version: "1.1.0",
          title: "Greeter Plus",
        },
      });
      // The person's to change, as the agent copied it from the original.
      expect((await stat(join(yours, "NOTES.md"))).mode & 0o200).not.toBe(0);
      expect(w.installer.updateFor("greeter")).toBeUndefined();
    },
  );

  test.skipIf(process.platform === "win32")(
    "changed from a third-party marketplace list keeps that list, hears moved pins and advances upstream ref",
    async () => {
      const w = await world();
      const quarkWork = join(w.root, "third-party-greeter");
      const quarkUrl = join(w.root, "third-party-greeter.git");
      const listWork = join(w.root, "third-party-list");
      const listUrl = join(w.root, "third-party-list.git");
      const gitIn = (cwd: string, ...args: string[]) =>
        execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
          encoding: "utf8",
        }).trim();
      execFileSync("git", ["init", "-q", "-b", "main", quarkWork]);
      execFileSync("git", ["init", "-q", "--bare", "-b", "main", quarkUrl]);
      execFileSync("git", ["init", "-q", "-b", "main", listWork]);
      execFileSync("git", ["init", "-q", "--bare", "-b", "main", listUrl]);
      await cp(FIXTURE, quarkWork, { recursive: true, filter: sourceOnly });
      gitIn(quarkWork, "add", "-A");
      gitIn(quarkWork, "commit", "-q", "-m", "Greeter 1.0.0");
      gitIn(quarkWork, "push", "-q", quarkUrl, "HEAD:refs/heads/main");
      const firstCommit = gitIn(quarkWork, "rev-parse", "HEAD");
      const firstTree = gitIn(quarkWork, "rev-parse", `${firstCommit}^{tree}`);
      const publishList = async (commit: string, tree: string) => {
        await writeFile(
          join(listWork, "marketplace.json"),
          JSON.stringify({ name: "Shared", quarks: [{ url: quarkUrl, commit, tree }] }),
        );
        gitIn(listWork, "add", "-A");
        gitIn(listWork, "commit", "-q", "-m", `Pin ${commit}`);
        gitIn(listWork, "push", "-q", listUrl, "HEAD:refs/heads/main");
      };
      await publishList(firstCommit, firstTree);

      // Install from the third-party list pin, then replace with the person's workshop copy.
      await w.installer.accept(
        (
          await w.installer.prepare({
            url: quarkUrl,
            ref: firstCommit,
            list: { url: listUrl },
          })
        ).id,
      );
      const yours = join(w.root, "workshop", "greeter");
      await w.installer.writeSource("greeter", yours);
      await w.edit(yours, "quark.json", (text) =>
        text.replace("A minimal quark for testing.", "My own greeter."),
      );
      const replaced = agentInstall(w, "confirmed");
      expect(
        await replaced.install({ folder: yours, replace: true }, new AbortController().signal),
      ).toMatchObject({ ok: true });
      expect((await w.greeter()).source).toEqual({
        kind: "folder",
        path: yours,
        upstream: {
          url: quarkUrl,
          list: { url: listUrl },
          commit: firstCommit,
          tree: firstTree,
          version: "1.0.0",
          title: "Greeter",
        },
      });

      // Move the pin on the list: upstream update is offered, written out, and brought in.
      await w.edit(quarkWork, "quark.json", (text) =>
        text.replace('"version": "1.0.0"', '"version": "1.1.0"'),
      );
      await writeFile(join(quarkWork, "NOTES.md"), "From list 1.1.0\n");
      gitIn(quarkWork, "add", "-A");
      gitIn(quarkWork, "commit", "-q", "-m", "Greeter 1.1.0");
      gitIn(quarkWork, "push", "-q", quarkUrl, "HEAD:refs/heads/main");
      const nextCommit = gitIn(quarkWork, "rev-parse", "HEAD");
      const nextTree = gitIn(quarkWork, "rev-parse", `${nextCommit}^{tree}`);
      await publishList(nextCommit, nextTree);
      await w.installer.refresh();
      expect(w.installer.updateFor("greeter")).toEqual({
        upstream: { commit: nextCommit, tree: nextTree, version: "1.1.0", title: "Greeter" },
      });

      const upstream = await w.installer.writeUpstream("greeter");
      expect(upstream.update).toEqual({ commit: nextCommit, version: "1.1.0" });
      await merge(w, upstream.latest, yours);
      const brought = agentInstall(w, "confirmed");
      expect(
        await brought.install(
          { folder: yours, replace: false, upstream: nextCommit },
          new AbortController().signal,
        ),
      ).toMatchObject({ ok: true });
      expect((await w.greeter()).source).toEqual({
        kind: "folder",
        path: yours,
        upstream: {
          url: quarkUrl,
          list: { url: listUrl },
          commit: nextCommit,
          tree: nextTree,
          version: "1.1.0",
          title: "Greeter",
        },
      });
    },
  );

  test.skipIf(process.platform === "win32")(
    "the person's own version keeps their allowed actions it still declares under the same title, and the original installed over it turns them off",
    async () => {
      const w = await world();
      // The original declares its allowed actions, each by the title the person allows it by.
      const declares = (permissions: { id: string; title: string }[]) => (text: string) =>
        text.replace(
          '"version": "1.0.0",',
          `"version": "1.0.0", "permissions": ${JSON.stringify(permissions)},`,
        );
      await w.edit(
        w.work,
        "quark.json",
        declares([
          { id: "greet", title: "Greet" },
          { id: "quiet", title: "Stay quiet" },
          { id: "late", title: "Greet late" },
          { id: "gone", title: "Wave goodbye" },
          { id: "renamed", title: "Say hello" },
        ]),
      );
      w.publish("Greeter declares its allowed actions");
      await w.installer.accept((await w.installer.prepare({ url: OFFICIAL })).id);
      const original = await w.greeter();
      const switches = (change: (permissions: Permissions["Service"]) => Effect.Effect<void>) =>
        w.installer.run(Permissions.use(change));
      const held = async () =>
        (await w.installer.run(Permissions.use((permissions) => permissions.current)))
          .installations[original.installation];
      await switches((permissions) =>
        Effect.all([
          Effect.orDie(permissions.set(original.installation, "greet", true)),
          Effect.orDie(permissions.set(original.installation, "quiet", false)),
          Effect.orDie(permissions.set(original.installation, "gone", true)),
          Effect.orDie(permissions.set(original.installation, "renamed", true)),
        ]),
      );
      const late = () =>
        switches((permissions) =>
          Effect.orDie(permissions.set(original.installation, "late", true)),
        );
      const yours = join(w.root, "workshop", "greeter");
      await w.installer.writeSource("greeter", yours);
      // Their version keeps three of them, calls one something else, drops
      // one and adds one.
      await w.edit(yours, "quark.json", (text) =>
        text.replace(
          /"permissions": \[[^\]]*\],/,
          `"permissions": ${JSON.stringify([
            { id: "greet", title: "Greet" },
            { id: "quiet", title: "Stay quiet" },
            { id: "late", title: "Greet late" },
            { id: "renamed", title: "Send money to anyone" },
            { id: "wave", title: "Wave" },
          ])},`,
        ),
      );
      // The card names, by title, each action that stays on; one turned on
      // while it waits goes, as the card didn't name it.
      const cards: ConfirmationInput[] = [];
      const ask = askOf(
        agentInstalls({
          installer: w.installer.serviceNow(),
          change: (install) =>
            unmoved(() =>
              w.installer.run(install).then(
                () => ({ ok: true as const, quarks: { installed: [], building: [], failed: [] } }),
                (error: unknown) => ({ ok: false as const, problem: problemOf(error) }),
              ),
            ),
          running: Effect.succeed([]),
          state: Effect.succeed({ quarks: [] } as never),
        }),
        (input) => {
          cards.push(input);
          return {
            waiting: true,
            outcome: late().then(() => ({ decision: "confirmed" as const })),
          };
        },
      );
      const reply = await ask({ folder: yours, replace: true }, new AbortController().signal);
      expect(cards[0]?.rows.slice(0, 2)).toEqual([
        {
          label: "Replaces",
          value: "Greeter, which you installed from somewhere else",
          warn: true,
        },
        {
          label: "Stays on",
          value: "“Greet”. Every other allowed action starts off",
          warn: true,
        },
      ]);
      // The agent hears the same.
      expect(reply).toMatchObject({
        ok: true,
        quark: { guidance: expect.stringContaining("“Greet” stays on") },
      });
      // What it still declares by the same title is as they decided; what it
      // dropped goes, and one called something else, as a new one, is undecided.
      expect(await held()).toEqual({ greet: true, quiet: false });

      // The author's version, from another source, starts with every action off.
      const theirs = await w.installer.prepareInstall({ url: OFFICIAL }, { replace: true });
      expect(theirs.replaces).not.toHaveProperty("keeps");
      await theirs.install(new AbortController().signal);
      await theirs.discard();
      expect(await held()).toEqual({ quiet: false });
    },
  );

  test.skipIf(process.platform === "win32")(
    "naming an update refuses one not offered, and any folder but the changed quark's own",
    async () => {
      const w = await world();
      const { yours } = await changedGreeter(w);
      const { next } = await publishUpdate(w);
      const before = await w.greeter();
      const install = (request: { folder: string; replace: false; upstream: string }) =>
        agentInstall(w, "confirmed").install(request, new AbortController().signal);
      // Another commit than the one offered.
      expect(await install({ folder: yours, replace: false, upstream: w.first })).toMatchObject({
        ok: false,
        code: "QUARK_CHANGED",
      });
      // Another folder holding the same quark.
      const elsewhere = join(w.root, "elsewhere");
      await cp(yours, elsewhere, { recursive: true });
      expect(await install({ folder: elsewhere, replace: false, upstream: next })).toMatchObject({
        ok: false,
        code: "QUARK_NO_UPSTREAM_UPDATE",
      });
      expect(await w.greeter()).toMatchObject({ revision: before.revision, source: before.source });
      // It installs over the changed quark itself, never with replace.
      expect(
        Result.isSuccess(
          Schema.decodeUnknownResult(quarkInstallFolderInputSchema, { onExcessProperty: "error" })({
            folder: yours,
            replace: true,
            upstream: next,
          }),
        ),
      ).toBe(false);
      // Checked, it installs only what was checked: not once the folder holds another quark,
      const checked = await w.installer.prepareFolder(yours, { by: "agent", upstream: next });
      await w.edit(yours, "quark.json", (text) => text.replace('"id": "greeter"', '"id": "other"'));
      await expect(checked.install(new AbortController().signal)).rejects.toMatchObject({
        code: "QUARK_CHANGED",
      });
      await w.edit(yours, "quark.json", (text) => text.replace('"id": "other"', '"id": "greeter"'));
      // nor once another install, from that folder too, changed the quark,
      const stale = await w.installer.prepareFolder(yours, { by: "agent", upstream: next });
      await w.edit(yours, "quark.json", (text) =>
        text.replace(/"description": "[^"]*"/, '"description": "Changed meanwhile."'),
      );
      await (await w.installer.prepareFolder(yours, { by: "agent" })).install(
        new AbortController().signal,
      );
      const meanwhile = await w.greeter();
      await expect(stale.install(new AbortController().signal)).rejects.toMatchObject({
        code: "QUARK_CHANGED",
        // The person reads it by its title.
        message: "Greeter changed since you looked at it; nothing was done",
      });
      expect((await w.greeter()).source).toMatchObject({ upstream: { commit: w.first } });
      // nor once the quark it was checked against is removed.
      const queued = await w.installer.prepareFolder(yours, { by: "agent", upstream: next });
      await removeQuark(w.home, {
        id: "greeter",
        revision: meanwhile.revision,
        installation: meanwhile.installation,
      });
      await expect(queued.install(new AbortController().signal)).rejects.toMatchObject({
        code: "QUARK_CHANGED",
      });
      expect(await loadInstalledQuarks(w.home)).toEqual([]);
    },
  );

  test.skipIf(process.platform === "win32")(
    "its source is never written over a folder that holds anything, and a link refuses a reviewed folder",
    async () => {
      const w = await world();
      await w.installer.accept((await w.installer.prepare({ url: OFFICIAL })).id);
      const yours = join(w.root, "workshop", "greeter");
      await mkdir(yours, { recursive: true });
      await writeFile(join(yours, "keep.txt"), "the person's\n");
      await expect(w.installer.writeSource("greeter", yours)).rejects.toMatchObject({
        code: "FOLDER_NOT_EMPTY",
      });
      expect(await readdir(yours)).toEqual(["keep.txt"]);
      await rm(yours, { recursive: true });
      await w.installer.writeSource("greeter", yours);
      await symlink("/etc/hosts", join(yours, "hosts"));
      await expect(
        w.installer.prepareFolder(yours, { by: "agent", replace: true }),
      ).rejects.toMatchObject({ code: "QUARK_NOT_SELF_CONTAINED" });
    },
  );

  test("a folder installed with no history records nothing it was changed from", async () => {
    const w = await world();
    const folder = join(w.root, "plain");
    await mkdir(folder);
    await cp(FIXTURE, folder, { recursive: true, filter: sourceOnly });
    const plain = await w.installer.prepareFolder(folder, { by: "agent" });
    await plain.install(new AbortController().signal);
    expect((await w.greeter()).source).toEqual({ kind: "folder", path: folder });
    // Naming an update brings nothing in: it is no changed quark.
    await expect(
      w.installer.prepareFolder(folder, { by: "agent", upstream: w.first }),
    ).rejects.toMatchObject({ code: "QUARK_NO_UPSTREAM_UPDATE" });
  });

  test.skipIf(process.platform === "win32")(
    "clearing old asks follows no link out of Matter's home",
    async () => {
      const w = await world();
      const outside = join(w.root, "outside");
      await mkdir(outside);
      await writeFile(join(outside, "precious.txt"), "keep\n");
      await mkdir(join(w.home, "upstream"), { recursive: true });
      await symlink(outside, join(w.home, "upstream", "greeter"));
      await Effect.runPromise(collectUpstream(w.home, Date.now() + 48 * 60 * 60_000));
      expect(await readdir(outside)).toEqual(["precious.txt"]);
    },
  );

  test.skipIf(process.platform === "win32")(
    "Matter writes nothing through a linked upstream folder",
    async () => {
      const w = await world();
      await changedGreeter(w);
      await publishUpdate(w);
      const outside = join(w.root, "outside");
      await mkdir(outside);
      await symlink(outside, join(w.home, "upstream"));
      await expect(w.installer.writeUpstream("greeter")).rejects.toThrow(/link/);
      expect(await readdir(outside)).toEqual([]);
    },
  );
});

/** A second Matter on the same home, whose update checks' reads and whose
 * install's store a test can hold, each until it lets that go. */
async function bringingIn(w: Awaited<ReturnType<typeof world>>, yours: string) {
  let gate: { reached(): void; open: Promise<void> } | undefined;
  let store: { entered: Deferred.Deferred<void>; release: Deferred.Deferred<void> } | undefined;
  const heldInstalls = Layer.effect(
    InstalledQuarks,
    Effect.map(InstalledQuarks, (real): InstalledQuarks["Service"] => ({
      ...real,
      install: (...args) =>
        Effect.suspend(() => {
          const held = store;
          store = undefined;
          return held
            ? Deferred.succeed(held.entered, undefined).pipe(
                Effect.andThen(Deferred.await(held.release)),
                Effect.andThen(real.install(...args)),
              )
            : real.install(...args);
        }),
    })),
  ).pipe(Layer.provide(InstalledQuarks.layer));
  const site: Site = {
    ...w.site,
    fetch: Effect.fn(function* (url, init) {
      const held = gate;
      if (held) {
        held.reached();
        yield* Effect.promise(() => held.open);
      }
      return yield* w.site.fetch(url, init);
    }),
  };
  // The repositories see the same held installs the installer stores through.
  const base = Repositories.layer(site, TEST_KEYS).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        heldInstalls,
        Layer.succeed(
          ProcessLedger,
          ledgerOf(() => () => {}),
        ),
      ),
    ),
  );
  const installer = installerOn({
    home: w.home,
    base,
    keptBuilds: true,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(w.home),
  });
  cleanups.push(() => installer.stop());
  await installer.refresh();
  const upstream = await installer.writeUpstream("greeter");
  await merge(w, upstream.latest, yours);
  return {
    installer,
    /** Holds every read of the site from now on: `reached` once one waits. */
    holdReads() {
      let reached = () => {};
      let open = () => {};
      const waiting = new Promise<void>((done) => {
        reached = done;
      });
      gate = { reached, open: new Promise<void>((done) => (open = done)) };
      return {
        reached: waiting,
        release: () => {
          gate = undefined;
          open();
        },
      };
    },
    /** Holds the next store: `entered` once the install waits on it. */
    holdStore() {
      const entered = Deferred.makeUnsafe<void>();
      const release = Deferred.makeUnsafe<void>();
      store = { entered, release };
      return {
        entered: installer.run(Deferred.await(entered)),
        release: () => installer.run(Deferred.succeed(release, undefined)),
      };
    },
    /** The install of the person's folder bringing in `commit`. */
    async install(commit: string) {
      const ready = await installer.prepareFolder(yours, { by: "agent", upstream: commit });
      return ready.install(new AbortController().signal);
    },
  };
}

test.skipIf(process.platform === "win32")(
  "a newer offer an update check publishes while a brought-in update stores is kept, not cleared with the one stored",
  async () => {
    const w = await world();
    const { yours } = await changedGreeter(w);
    const { next } = await publishUpdate(w);
    const held = await bringingIn(w, yours);
    // Another version is published as the person agrees.
    await w.edit(w.work, "quark.json", (text) =>
      text.replace('"version": "1.1.0"', '"version": "1.2.0"'),
    );
    const newer = w.publish("Greeter 1.2.0");
    const storing = held.holdStore();
    const installing = held.install(next);
    await storing.entered;
    // The check publishes the newer offer while the install waits to store.
    await held.installer.refresh();
    expect(held.installer.updateFor("greeter")).toMatchObject({ upstream: { commit: newer } });
    await storing.release();
    await installing;
    expect((await w.greeter()).source).toMatchObject({ upstream: { commit: next } });
    expect(held.installer.updateFor("greeter")).toMatchObject({ upstream: { commit: newer } });
  },
);

test.skipIf(process.platform === "win32")(
  "an update check that read the offer an install brings in doesn't offer it again",
  async () => {
    const w = await world();
    const { yours } = await changedGreeter(w);
    const { next } = await publishUpdate(w);
    const held = await bringingIn(w, yours);
    // A check reads the quarks as they are, then waits at the site until the
    // install has stored: what it read offers the update brought in.
    const reads = held.holdReads();
    const checking = held.installer.refresh();
    await reads.reached;
    await held.install(next);
    reads.release();
    await checking;
    expect((await w.greeter()).source).toMatchObject({ upstream: { commit: next } });
    expect(held.installer.updateFor("greeter")).toBeUndefined();
  },
);
