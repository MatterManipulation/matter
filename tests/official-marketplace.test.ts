import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, cp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, test } from "vitest";
import { readTestBuilds, testBuildsFile, writeTestBuilds } from "../src/home/test-builds.ts";
import type { Site } from "../src/installer/site-transport.ts";
import { reasonFor } from "../src/installer/status.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { OFFICIAL_MARKETPLACE, officialRepositoryUrl } from "../src/sdk/marketplace.ts";
import { LISTING_PATH, type ListedPin } from "../src/sdk/marketplace-site.ts";
import { reviewRows } from "../src/sdk/review.ts";
import { loadInstalledQuarks } from "./home.ts";
import { buildEnvironment } from "./host-fixture.ts";
import { installerOn, marketplacesOn } from "./installer-services.ts";
import { ISSUED, pinOf, signedListing, TEST_KEYS, throwawayKey } from "./official-listing.ts";
import { fetching } from "./site-fetch.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";

const FIXTURE = resolve("tests/fixtures/greeter");
const OFFICIAL = OFFICIAL_MARKETPLACE.url;
const URL = officialRepositoryUrl("quark-greeter");
const ADDRESS = "https://site.test";
const LIST_COMMIT = "c".repeat(40);
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/**
 * Matter's marketplace as Matter's site serves it once the `quarks`
 * repository's CI has published it: the Greeter in a repository of its own,
 * `quark-greeter`, and the signed listing that pins it, beside one archive of
 * each pinned commit, packed as `git archive` packs one, under one top
 * folder. `list` publishes a listing of the pins it is given; `state` turns
 * the network off, answers with a status, or serves other bytes.
 */
async function world() {
  const root = await tempFolder("official");
  const work = join(root, "quark-greeter");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
    }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  await cp(FIXTURE, work, { recursive: true, filter: sourceOnly });
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const first = commit("Greeter 1.0.0");
  const pack = (at: string) =>
    new Uint8Array(
      execFileSync("git", [
        "-C",
        work,
        "-c",
        "core.autocrlf=false",
        "archive",
        "--format=tar.gz",
        `--prefix=quark-greeter-${at}/`,
        at,
      ]),
    );
  const state = {
    offline: false,
    status: undefined as number | undefined,
    /** The listing's text, as the site serves it at v1's path. */
    listing: "",
    /** What later paths serve, as a later Matter's publisher writes them. */
    later: new Map<string, string>(),
    /** Each archive's bytes, by its path. */
    archives: new Map<string, Uint8Array>(),
    asked: [] as string[],
  };
  /** A pin of `at`, its archive packed and served at its path. */
  const pin = (at: string, fields: Partial<Parameters<typeof pinOf>[0]> = {}): ListedPin => {
    const archive = pack(at);
    const made = pinOf({
      address: ADDRESS,
      repository: "quark-greeter",
      commit: at,
      tree: git("rev-parse", `${at}^{tree}`),
      archive,
      ...fields,
    });
    state.archives.set(new globalThis.URL(made.archive.url).pathname, archive);
    return made;
  };
  /** Publishes a listing of `quarks`, signed by the test's key unless given. */
  const list = (quarks: readonly unknown[], keys?: Parameters<typeof signedListing>[1]) => {
    state.listing = signedListing({ name: "Matter", commit: LIST_COMMIT, quarks }, keys);
  };
  const site: Site = {
    address: ADDRESS,
    fetch: fetching(async (url) => {
      if (state.offline) throw new TypeError("fetch failed");
      if (state.status) return new Response(null, { status: state.status });
      const path = new globalThis.URL(url).pathname;
      state.asked.push(path);
      if (path === LISTING_PATH) return new Response(state.listing);
      const later = state.later.get(path);
      if (later !== undefined) return new Response(later);
      const archive = state.archives.get(path);
      return archive
        ? new Response(new Uint8Array(archive))
        : new Response("Not found", { status: 404 });
    }),
  };
  const home = join(root, "home");
  const installer = (
    overrides: Partial<Site> = {},
    keys: ReadonlyMap<string, string> = TEST_KEYS,
  ) => {
    const made = installerOn({
      home,
      site: { ...site, ...overrides },
      keys,
      keptBuilds: true,
      ...buildEnvironment,
      installed: () => loadInstalledQuarks(home),
    });
    cleanups.push(() => made.stop());
    return made;
  };
  const noGit = () => {
    throw new Error("git ran");
  };
  const marketplaces = (keys?: ReadonlyMap<string, string>) =>
    marketplacesOn(home, { url: OFFICIAL }, { site, track: noGit, ...(keys ? { keys } : {}) });
  /** What was asked of the site since `from`: the listing and archives. */
  const askedSince = (from: number) => state.asked.slice(from);
  return {
    root,
    work,
    home,
    git,
    commit,
    first,
    state,
    pin,
    list,
    site,
    installer,
    marketplaces,
    askedSince,
  };
}

type World = Awaited<ReturnType<typeof world>>;

/** Changes the Greeter's version in the working folder. */
const versioned = async (w: World, version: string) => {
  const manifest = join(w.work, "quark.json");
  await writeFile(
    manifest,
    (await readFile(manifest, "utf8")).replace(/"version": "[^"]+"/, `"version": "${version}"`),
  );
};

/** What Matter keeps of installed quarks' files. */
const stores = (home: string) =>
  readdir(join(home, "cache", "installed")).catch(() => [] as string[]);
const archivesAsked = (asked: readonly string[]) =>
  asked.filter((path) => path.startsWith("/marketplace/archives/"));

describe("Matter's own marketplace, from its signed listing", () => {
  test("its tiles cost one request and no archive or git; a page downloads its archive once", async () => {
    const w = await world();
    await writeFile(join(w.work, "README.md"), "# Greeter\n");
    const at = w.commit("A page");
    w.list([{ ...w.pin(at), readme: true }]);
    const marketplaces = w.marketplaces();
    const [official] = (await marketplaces.read()).marketplaces;
    expect(official).toMatchObject({
      url: OFFICIAL,
      name: "Matter",
      read: {
        state: "read",
        commit: LIST_COMMIT,
        quarks: [
          {
            url: URL,
            commit: at,
            tree: w.git("rev-parse", `${at}^{tree}`),
            quark: { id: "greeter", title: "Greeter", kit: "2026.11.01.20" },
            readme: true,
          },
        ],
      },
    });
    expect(w.state.asked).toEqual([LISTING_PATH]);
    expect(await marketplaces.page(URL, undefined)).toMatchObject({ readme: "# Greeter\n" });
    expect(await marketplaces.page(URL, undefined)).toMatchObject({ readme: "# Greeter\n" });
    expect(archivesAsked(w.state.asked)).toHaveLength(1);
  });

  test("installs the pinned commit; a merge reaches nobody until its pin moves, and the check reads no archive", async () => {
    const w = await world();
    w.list([w.pin(w.first)]);
    const installer = w.installer();
    const review = await installer.prepare({ url: URL });
    expect(review).toMatchObject({
      quark: { id: "greeter", version: "1.0.0" },
      source: { url: URL, list: { url: OFFICIAL_MARKETPLACE.url }, commit: w.first },
    });
    expect("ref" in review.source).toBe(false);
    await installer.accept(review.id);
    const [installed] = await loadInstalledQuarks(w.home);
    if (installed?.source.kind !== "git") throw new Error("Not installed from the marketplace");
    expect(installed.source.tree).toBe(w.git("rev-parse", `${w.first}^{tree}`));
    expect(await stores(w.home)).toEqual([`${installed.source.tree}.tar`]);

    // Merged on the quark's main: nobody is offered it.
    await versioned(w, "1.1.0");
    const merged = w.commit("Greeter 1.1.0");
    const before = w.state.asked.length;
    await installer.refresh();
    expect(installer.updateFor("greeter")).toBeUndefined();
    expect(w.askedSince(before)).toEqual([LISTING_PATH]);

    // Its pin moved: the update is offered from the listing alone.
    w.list([w.pin(merged, { summary: { version: "1.1.0" } })]);
    const moved = w.state.asked.length;
    await installer.refresh();
    expect(installer.updateFor("greeter")).toEqual({ commit: merged, version: "1.1.0" });
    expect(w.askedSince(moved)).toEqual([LISTING_PATH]);

    // With no network, it builds again from the files Matter kept.
    const offline = w.installer({
      fetch: fetching(async () => {
        throw new TypeError("fetch failed");
      }),
    });
    expect(await offline.rebuild(installed)).toMatchObject({ id: "greeter", version: "1.0.0" });
  });

  test("a pin for a newer kit shows its tile, fetches nothing, and an agent's install fails coded", async () => {
    const w = await world();
    w.list([w.pin(w.first, { kit: "2099.01.01.00" })]);
    const marketplaces = w.marketplaces();
    const [official] = (await marketplaces.read()).marketplaces;
    expect(official?.read).toMatchObject({
      state: "read",
      quarks: [{ url: URL, quark: { title: "Greeter", kit: "2099.01.01.00" } }],
    });
    await expect(marketplaces.page(URL, undefined)).rejects.toMatchObject({
      code: "QUARK_NEEDS_NEWER_MATTER",
    });
    await expect(w.installer().prepare({ url: URL })).rejects.toMatchObject({
      code: "QUARK_NEEDS_NEWER_MATTER",
    });
    expect(archivesAsked(w.state.asked)).toEqual([]);
  });

  test("an installed quark whose new pin needs a newer kit keeps running, and its update says so", async () => {
    const w = await world();
    w.list([w.pin(w.first)]);
    const installer = w.installer();
    await installer.accept((await installer.prepare({ url: URL })).id);
    await versioned(w, "2.0.0");
    const next = w.commit("Greeter 2.0.0");
    w.list([w.pin(next, { kit: "2099.01.01.00", summary: { version: "2.0.0" } })]);
    const before = w.state.asked.length;
    await installer.refresh();
    expect(installer.updateFor("greeter")).toEqual({ newer: { version: "2.0.0" } });
    expect(w.askedSince(before)).toEqual([LISTING_PATH]);
    const [installed] = await loadInstalledQuarks(w.home);
    expect(installed).toMatchObject({
      manifest: { version: "1.0.0" },
      source: { commit: w.first },
    });
  });

  test("a listing from a later Matter reads, its unknown entry is one row, and a later version's path is never asked", async () => {
    const w = await world();
    const pinned = w.pin(w.first);
    w.state.listing = signedListing({
      name: "Matter",
      commit: LIST_COMMIT,
      mirrors: ["https://elsewhere.test/"],
      quarks: [
        {
          ...pinned,
          channel: "stable",
          summary: { ...pinned.summary, platforms: ["linux", "macos", "freebsd"] },
        },
        { shape: "release", url: officialRepositoryUrl("quark-next") },
      ],
    });
    w.state.later.set(
      "/marketplace/v2/listing.json",
      signedListing({ version: 2, name: "Matter", entries: [] }),
    );
    const [official] = (await w.marketplaces().read()).marketplaces;
    expect(official?.read).toEqual({
      state: "read",
      commit: LIST_COMMIT,
      quarks: [
        expect.objectContaining({
          url: URL,
          quark: expect.objectContaining({ id: "greeter", platforms: ["linux", "macos"] }),
        }),
        expect.objectContaining({
          url: officialRepositoryUrl("quark-next"),
          code: "MARKETPLACE_ENTRY_NEWER",
          problem: "Needs a newer Matter",
        }),
      ],
    });
    expect(w.state.asked).toEqual([LISTING_PATH]);
  });

  test("a listing of a later version at v1's path is refused whole, as needing a newer Matter", async () => {
    const w = await world();
    w.state.listing = signedListing({
      version: 2,
      name: "Matter",
      commit: LIST_COMMIT,
      quarks: [],
    });
    const [official] = (await w.marketplaces().read()).marketplaces;
    expect(official?.read).toMatchObject({
      state: "failed",
      problem: {
        code: "MARKETPLACE_NEEDS_NEWER_MATTER",
        message: "This marketplace needs a newer Matter",
      },
    });
  });

  test("a co-signed listing reads; a bad or missing signature, or an unknown key alone, is refused whole while installed quarks run", async () => {
    const w = await world();
    w.list([w.pin(w.first)]);
    const installer = w.installer();
    await installer.accept((await installer.prepare({ url: URL })).id);
    const fields = { name: "Matter", commit: LIST_COMMIT, quarks: [w.pin(w.first)] };
    const stranger = throwawayKey("other-1");

    const strangers = signedListing(fields, [stranger]);
    // Co-signed by the test's own key and a key this Matter doesn't know.
    const both = JSON.parse(signedListing(fields));
    const other = JSON.parse(strangers);
    w.state.listing = JSON.stringify({
      ...both,
      signatures: { ...other.signatures, ...both.signatures },
    });
    expect((await w.marketplaces().read()).marketplaces[0]?.read.state).toBe("read");

    for (const listing of [
      JSON.stringify({ ...both, name: "Not Matter" }),
      JSON.stringify({ ...both, signatures: undefined }),
      strangers,
    ]) {
      w.state.listing = listing;
      const [official] = (await w.marketplaces().read({ again: true })).marketplaces;
      expect(official?.read).toMatchObject({
        state: "failed",
        problem: { code: "MARKETPLACE_UNTRUSTED" },
      });
      await installer.refresh();
      expect(installer.updateFor("greeter")).toMatchObject({
        problem: { code: "MARKETPLACE_UNTRUSTED" },
      });
    }
    const [installed] = await loadInstalledQuarks(w.home);
    expect(installed).toMatchObject({ enabled: true, source: { commit: w.first } });
  });

  test("with no key set, it reads nothing and says its key isn't set", async () => {
    const w = await world();
    w.list([w.pin(w.first)]);
    const [official] = (await w.marketplaces(new Map()).read()).marketplaces;
    expect(official?.read).toMatchObject({
      state: "failed",
      problem: { code: "MARKETPLACE_KEY_NOT_SET" },
    });
    expect(
      problemOf(official?.read.state === "failed" ? official.read.problem : undefined).message,
    ).toContain("key isn't set");
    expect(w.state.asked).toEqual([]);
  });
});

describe("a listing older than one this Matter accepted", () => {
  test("is refused with the installed quarks untouched; the same one is fine, and the floor outlasts a restart", async () => {
    const w = await world();
    const fields = (issued: number) => ({
      name: "Matter",
      commit: LIST_COMMIT,
      issued,
      quarks: [w.pin(w.first)],
    });
    // A fresh home takes the first that verifies.
    w.state.listing = signedListing(fields(ISSUED + 10));
    const installer = w.installer();
    await installer.accept((await installer.prepare({ url: URL })).id);
    // An older genuine listing, served again: refused, and nothing is offered.
    await versioned(w, "0.9.0");
    const older = w.commit("Greeter 0.9.0");
    w.state.listing = signedListing({ ...fields(ISSUED), quarks: [w.pin(older)] });
    await installer.refresh();
    expect(installer.updateFor("greeter")).toMatchObject({
      problem: { code: "MARKETPLACE_LISTING_OLDER" },
    });
    expect((await loadInstalledQuarks(w.home))[0]).toMatchObject({ source: { commit: w.first } });
    // After a restart the floor still holds, and the same listing again is fine.
    const [refused] = (await w.marketplaces().read()).marketplaces;
    expect(refused?.read).toMatchObject({
      state: "failed",
      problem: { code: "MARKETPLACE_LISTING_OLDER" },
    });
    w.state.listing = signedListing(fields(ISSUED + 10));
    const [same] = (await w.marketplaces().read()).marketplaces;
    expect(same?.read.state).toBe("read");
  });
});

describe("what the signed listing can't reach", () => {
  test("an entry naming another host or repository is one row, with no Git and no fetch", async () => {
    const w = await world();
    const pinned = w.pin(w.first);
    w.state.listing = signedListing({
      name: "Matter",
      commit: LIST_COMMIT,
      quarks: [
        { ...pinned, url: "https://example.com/quark-greeter.git" },
        { ...pinned, repository: "quark-other" },
        pinned,
      ],
    });
    const [official] = (await w.marketplaces().read()).marketplaces;
    expect(official?.read).toMatchObject({
      state: "read",
      quarks: [
        { url: "https://example.com/quark-greeter.git", code: "MARKETPLACE_ENTRY_NEWER" },
        { url: URL, code: "MARKETPLACE_ENTRY_NEWER" },
        { url: URL, commit: w.first, quark: { id: "greeter" } },
      ],
    });
    expect(w.state.asked).toEqual([LISTING_PATH]);
  });

  test("an entry whose archive is listed on another host is one row, even with its archive already kept", async () => {
    const w = await world();
    const pinned = w.pin(w.first);
    const bytes = w.state.archives.get(new globalThis.URL(pinned.archive.url).pathname);
    const kept = join(
      w.home,
      "cache",
      "archives",
      createHash("sha256").update(URL).digest("hex").slice(0, 32),
    );
    await mkdir(kept, { recursive: true });
    await writeFile(join(kept, `${w.first}.tar.gz`), bytes ?? new Uint8Array());
    w.state.listing = signedListing({
      name: "Matter",
      commit: LIST_COMMIT,
      quarks: [
        { ...pinned, archive: { ...pinned.archive, url: `https://elsewhere.test/a.tar.gz` } },
      ],
    });
    const marketplaces = w.marketplaces();
    const [official] = (await marketplaces.read()).marketplaces;
    expect(official?.read).toMatchObject({
      state: "read",
      quarks: [{ url: URL, code: "MARKETPLACE_ENTRY_NEWER" }],
    });
    await expect(marketplaces.page(URL, undefined)).rejects.toMatchObject({
      code: "MARKETPLACE_QUARK_UNKNOWN",
    });
    await expect(w.installer().prepare({ url: URL })).rejects.toMatchObject({
      code: "MARKETPLACE_ENTRY_NEWER",
    });
    expect(await readdir(w.home)).not.toContain("installed.json");
  });

  test("an address Git would take as an option is refused before any process starts", async () => {
    const w = await world();
    const { repositories } = w.marketplaces();
    const refused = await repositories((each) =>
      each.resolve({ url: "--upload-pack=touch /tmp/never" }),
    ).catch((error: unknown) => error);
    expect(problemOf(refused)).toMatchObject({ code: "GIT_URL_REFUSED" });
  });

  test("every other spelling of a repository of Matter's is refused with the one to use, before Git", async () => {
    const w = await world();
    const { repositories } = w.marketplaces();
    for (const url of [
      "https://github.com/MatterManipulation/quark-greeter",
      "https://github.com/mattermanipulation/quark-greeter.git",
      "https://GitHub.com/MatterManipulation/quark-greeter.git",
      "https://github.com/MatterManipulation/quark-greeter.git/",
      "https://github.com:443/MatterManipulation/quark-greeter.git",
      "http://github.com/MatterManipulation/quark-greeter.git",
      "git://github.com/MatterManipulation/quark-greeter.git",
      "ssh://git@github.com/MatterManipulation/quark-greeter.git",
      "git@github.com:MatterManipulation/quark-greeter.git",
    ]) {
      const refused = await repositories((each) => each.resolve({ url })).catch(
        (error: unknown) => error,
      );
      expect([url, problemOf(refused).code]).toEqual([url, "MARKETPLACE_OFFICIAL_URL"]);
      // The address to use, for the person and the agent alike.
      expect(problemOf(refused).message).toContain(URL);
      expect(problemOf(refused).agentGuidance).toContain(URL);
    }
    const marketplaces = w.marketplaces();
    await expect(
      marketplaces.add({ url: "https://github.com/MatterManipulation/quarks" }),
    ).rejects.toMatchObject({ code: "MARKETPLACE_OFFICIAL_URL" });
  });

  test("an installed quark its listing no longer pins keeps running and says so", async () => {
    const w = await world();
    w.list([w.pin(w.first)]);
    const installer = w.installer();
    await installer.accept((await installer.prepare({ url: URL })).id);
    w.list([]);
    await installer.refresh();
    expect(installer.updateFor("greeter")).toMatchObject({
      problem: {
        code: "MARKETPLACE_UNLISTED",
        message: "Matter's marketplace no longer lists Greeter",
      },
    });
  });
});

describe("an archive Matter checks before it shows or builds it", () => {
  /** A listing whose pin of the first commit says `archive` of another's bytes. */
  const served = async (change: (w: World, pin: ListedPin) => Uint8Array) => {
    const w = await world();
    const pinned = w.pin(w.first);
    const path = new globalThis.URL(pinned.archive.url).pathname;
    w.state.archives.set(path, change(w, pinned));
    w.list([pinned]);
    return w;
  };
  const refused = async (w: World) => {
    const marketplaces = w.marketplaces();
    await marketplaces.read();
    await expect(marketplaces.page(URL, undefined)).rejects.toMatchObject({
      code: "QUARK_ARCHIVE_MISMATCH",
    });
    await expect(w.installer().prepare({ url: URL })).rejects.toMatchObject({
      code: "QUARK_ARCHIVE_MISMATCH",
    });
    expect(await readdir(w.home)).not.toContain("installed.json");
    expect(await stores(w.home)).toEqual([]);
    // Nothing that didn't check is kept: each try downloads it again.
    const kept = await readdir(join(w.home, "cache", "archives")).catch(() => [] as string[]);
    for (const folder of kept)
      expect(await readdir(join(w.home, "cache", "archives", folder))).toEqual([]);
  };

  test("of the wrong size", async () => {
    await refused(
      await served((w) => new Uint8Array([...(w.state.archives.values().next().value ?? []), 0])),
    );
  });

  test("of the wrong sha256", async () => {
    await refused(
      await served((w) => {
        const bytes = new Uint8Array(w.state.archives.values().next().value ?? []);
        bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
        return bytes;
      }),
    );
  });

  test("of the right bytes but another tree", async () => {
    const w = await world();
    await writeFile(join(w.work, "planted.txt"), "planted\n");
    const planted = w.commit("Something the pin doesn't name");
    const archive = w.pin(planted);
    // The listing says the planted archive's size and sha256 for the first commit's tree.
    const pinned = {
      ...w.pin(w.first),
      archive: { ...archive.archive, url: w.pin(w.first).archive.url },
    };
    w.state.archives.set(
      new globalThis.URL(pinned.archive.url).pathname,
      w.state.archives.get(new globalThis.URL(archive.archive.url).pathname) ?? new Uint8Array(),
    );
    w.list([pinned]);
    await refused(w);
  });

  test.skipIf(process.platform === "win32")("holding a link, refused", async () => {
    const w = await world();
    await symlink("/etc/hosts", join(w.work, "hosts"));
    w.list([w.pin(w.commit("A link"))]);
    await expect(w.installer().prepare({ url: URL })).rejects.toMatchObject({
      code: "QUARK_NOT_SELF_CONTAINED",
    });
  });
});

describe("Matter's marketplace's refusals and failures", () => {
  test("a repository of Matter's the listing doesn't list goes nowhere, through git least of all", async () => {
    const w = await world();
    w.list([w.pin(w.first)]);
    const { repositories } = w.marketplaces();
    const refused = await repositories((each) =>
      each.resolve({ url: officialRepositoryUrl("personal-quarks") }),
    ).catch((error: unknown) => error);
    expect(problemOf(refused)).toMatchObject({ code: "SITE_REPOSITORY_UNKNOWN" });
  });

  test("a read that what it waits on interrupts fails visibly and is logged", async () => {
    const w = await world();
    const logged: string[] = [];
    const marketplaces = marketplacesOn(
      w.home,
      { url: OFFICIAL },
      { site: { ...w.site, fetch: () => Effect.interrupt }, logged },
    );
    const [official] = (await marketplaces.read()).marketplaces;
    expect(official?.read).toMatchObject({
      state: "failed",
      problem: { code: "MARKETPLACE_READ_STOPPED" },
    });
    expect(logged.join("\n")).toContain("MARKETPLACE_READ_STOPPED");
  });

  test("a quark pinned to a commit stays pinned, asking the site nothing", async () => {
    const w = await world();
    w.state.offline = true;
    const { repositories } = w.marketplaces();
    expect(await repositories((each) => each.resolve({ url: URL, ref: w.first }))).toEqual({
      ref: w.first,
      commit: w.first,
      pinned: true,
    });
  });

  test("a commit other than the listed one installs nothing", async () => {
    const w = await world();
    await writeFile(join(w.work, "later.txt"), "later\n");
    const next = w.commit("Not listed");
    w.list([w.pin(w.first)]);
    w.pin(next);
    await expect(w.installer().prepare({ url: URL, ref: next })).rejects.toMatchObject({
      code: "SITE_REF_UNAVAILABLE",
    });
    expect(archivesAsked(w.state.asked)).toEqual([]);
  });

  test("a branch or tag is refused with a step for the agent, not the person", async () => {
    const w = await world();
    const { repositories } = w.marketplaces();
    const refused = await repositories((each) => each.resolve({ url: URL, ref: "main" })).catch(
      (error: unknown) => error,
    );
    expect(problemOf(refused)).toMatchObject({ code: "SITE_REF_UNAVAILABLE" });
    expect(problemOf(refused).guidance).toBeUndefined();
    expect(problemOf(refused).agentGuidance).toEqual(expect.any(String));
  });

  test("a status the site refuses with is the site's failure, and reading again reads it once it answers", async () => {
    const w = await world();
    w.list([w.pin(w.first)]);
    w.state.status = 503;
    const marketplaces = w.marketplaces();
    const [official] = (await marketplaces.read()).marketplaces;
    expect(official?.read).toMatchObject({ state: "failed", problem: { code: "SITE_FAILED" } });
    w.state.status = undefined;
    await marketplaces.read({ url: OFFICIAL, again: true });
    expect((await marketplaces.snapshot()).marketplaces[0]?.read).toMatchObject({
      state: "read",
    });
  });

  test("an archive that wasn't there is downloaded again once it is", async () => {
    const w = await world();
    const pinned = w.pin(w.first);
    const path = new globalThis.URL(pinned.archive.url).pathname;
    const bytes = w.state.archives.get(path);
    w.state.archives.delete(path);
    w.list([pinned]);
    const marketplaces = w.marketplaces();
    await marketplaces.read();
    await expect(marketplaces.page(URL, undefined)).rejects.toMatchObject({ code: "SITE_FAILED" });
    if (bytes) w.state.archives.set(path, bytes);
    expect(await marketplaces.page(URL, undefined)).toMatchObject({ screenshots: [] });
    await rm(join(w.home, "cache"), { recursive: true, force: true });
  });
});

describe("what a failed install of one of its quarks says", () => {
  test("a refused file says why", () => {
    const refused = { code: "QUARK_CONTENT_REFUSED", message: "Fixture: files refused" };
    expect(reasonFor("install", refused)).toBe("Fixture: files refused");
  });
});

describe("explicit Git branch installs of official quarks (test-builds.json)", () => {
  /** Redirects Git's fetches of `fromUrl` to a local bare repo for this test alone. */
  const redirectGit = (fromUrl: string, toPath: string) => {
    const saved = {
      GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT,
      GIT_CONFIG_KEY_0: process.env.GIT_CONFIG_KEY_0,
      GIT_CONFIG_VALUE_0: process.env.GIT_CONFIG_VALUE_0,
    };
    process.env.GIT_CONFIG_COUNT = "1";
    process.env.GIT_CONFIG_KEY_0 = `url.${toPath}.insteadOf`;
    process.env.GIT_CONFIG_VALUE_0 = fromUrl;
    cleanups.push(async () => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
  };

  const exists = (path: string) =>
    access(path).then(
      () => true,
      () => false,
    );

  test("with test-builds off or unreadable, official URLs with ref never reach Git; non-canonical spellings stay refused even when enabled", async () => {
    const w = await world();
    w.list([w.pin(w.first)]);
    const marketplaces = w.marketplaces();

    // Absent: fails closed without spawning git.
    expect(await Effect.runPromise(readTestBuilds(w.home))).toBe(false);
    await expect(
      marketplaces.repositories((each) => each.resolve({ url: URL, ref: "my-branch" })),
    ).rejects.toMatchObject({ code: "SITE_REF_UNAVAILABLE" });

    // Explicit false: still never touches Git.
    await Effect.runPromise(writeTestBuilds(w.home, false));
    expect(await Effect.runPromise(readTestBuilds(w.home))).toBe(false);
    await expect(
      marketplaces.repositories((each) => each.resolve({ url: URL, ref: "my-branch" })),
    ).rejects.toMatchObject({ code: "SITE_REF_UNAVAILABLE" });

    // Corrupt JSON: fails closed without touching Git.
    await writeFile(testBuildsFile(w.home), "{not json");
    expect(await Effect.runPromise(readTestBuilds(w.home))).toBe(false);
    await expect(
      marketplaces.repositories((each) => each.resolve({ url: URL, ref: "my-branch" })),
    ).rejects.toMatchObject({ code: "SITE_REF_UNAVAILABLE" });

    // Enabled: non-canonical spellings, official marketplace reads, and ref-less / listed sources still never touch Git.
    await Effect.runPromise(writeTestBuilds(w.home, true));
    expect(await Effect.runPromise(readTestBuilds(w.home))).toBe(true);
    for (const bad of [
      "https://github.com/MatterManipulation/quark-greeter",
      "git@github.com:MatterManipulation/quark-greeter.git",
    ]) {
      await expect(
        marketplaces.repositories((each) => each.resolve({ url: bad, ref: "my-branch" })),
      ).rejects.toMatchObject({ code: "MARKETPLACE_OFFICIAL_URL" });
    }
    await expect(
      marketplaces.repositories((each) => each.resolve({ url: OFFICIAL, ref: "main" })),
    ).rejects.toMatchObject({ code: "SITE_REF_UNAVAILABLE" });
    await expect(
      marketplaces.repositories((each) =>
        each.resolve({ url: "https://github.com/MatterManipulation/Quarks.git", ref: "main" }),
      ),
    ).rejects.toMatchObject({ code: "SITE_REF_UNAVAILABLE" });
    expect((await marketplaces.read()).marketplaces[0]?.read.state).toBe("read");
    expect(await marketplaces.repositories((each) => each.resolve({ url: URL }))).toEqual({
      commit: w.first,
      pinned: false,
    });
    expect(
      await marketplaces.repositories((each) =>
        each.resolve({ url: URL, list: { url: OFFICIAL } }),
      ),
    ).toEqual({ commit: w.first, pinned: false });
  });

  test("with test-builds on, installs an official repo branch via Git, tracks branch updates, rebuilds when turned off, forgets cache, and switches back to official", async () => {
    const w = await world();
    const bare = join(w.root, "quark-greeter.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
    w.git("push", "-q", bare, "main");
    w.list([w.pin(w.first)]);

    // Create a test branch with a newer version than the official listing.
    w.git("checkout", "-q", "-b", "my-branch");
    await versioned(w, "1.2.0");
    const branch1 = w.commit("Greeter 1.2.0 on branch");
    const branch1Tree = w.git("rev-parse", `${branch1}^{tree}`);
    w.git("push", "-q", bare, "my-branch");

    redirectGit(URL, bare);
    await Effect.runPromise(writeTestBuilds(w.home, true));

    const installer = w.installer();
    // Agent-style install with explicit ref and replace: true.
    const prepared = await installer.prepareInstall(
      { url: URL, ref: "my-branch" },
      { replace: true },
    );
    expect(prepared.review.source).toMatchObject({
      kind: "git",
      url: URL,
      ref: "my-branch",
      commit: branch1,
      tree: branch1Tree,
    });
    expect("list" in prepared.review.source).toBe(false);
    expect(reviewRows(prepared.review)).toContainEqual({
      label: "Test branch",
      value: "my-branch",
      warn: true,
    });
    await prepared.install();

    const [installed1] = await loadInstalledQuarks(w.home);
    expect(installed1?.source).toEqual({
      kind: "git",
      url: URL,
      ref: "my-branch",
      commit: branch1,
      tree: branch1Tree,
    });

    // Push a second commit to the branch: offers follows Git, not the official listing (still at 1.0.0).
    await versioned(w, "1.3.0");
    const branch2 = w.commit("Greeter 1.3.0 on branch");
    const branch2Tree = w.git("rev-parse", `${branch2}^{tree}`);
    w.git("push", "-q", bare, "my-branch");

    const siteBeforeRefresh = w.state.asked.length;
    await installer.refresh();
    expect(w.askedSince(siteBeforeRefresh)).toEqual([]);
    expect(installer.updateFor("greeter")).toEqual({ commit: branch2, version: "1.3.0" });

    // Update from the branch keeps ref (no list).
    const updateReview = await installer.prepareUpdate("greeter");
    expect(updateReview.source).toMatchObject({
      kind: "git",
      url: URL,
      ref: "my-branch",
      commit: branch2,
      tree: branch2Tree,
    });
    expect("list" in updateReview.source).toBe(false);
    await installer.accept(updateReview.id);

    const [installed2] = await loadInstalledQuarks(w.home);
    expect(installed2?.source).toEqual({
      kind: "git",
      url: URL,
      ref: "my-branch",
      commit: branch2,
      tree: branch2Tree,
    });

    // Git bare cache was populated by update check; verify path before forget later.
    const hashed = createHash("sha256").update(URL).digest("hex").slice(0, 32);
    const gitCache = join(w.home, "cache", "repositories", hashed);
    expect(await exists(gitCache)).toBe(true);

    // Turning test-builds off stops Git update checks, while rebuild of the installed branch quark still works via Git.
    await Effect.runPromise(writeTestBuilds(w.home, false));
    await versioned(w, "1.4.0");
    w.commit("Greeter 1.4.0 on branch");
    w.git("push", "-q", bare, "my-branch");

    await installer.refresh();
    expect(installer.updateFor("greeter")).toBeUndefined();

    // Remove the installed tar store so rebuild must use the Git cache / host.
    await rm(join(w.home, "cache", "installed"), { recursive: true, force: true });
    if (!installed2) throw new Error("Expected installed quark");
    expect(await installer.rebuild(installed2)).toMatchObject({ id: "greeter", version: "1.3.0" });

    // forget cleans up the Git bare copy for official URLs too.
    await installer.marketplaces.repositories((each) => each.forget(URL));
    expect(await exists(gitCache)).toBe(false);

    // Switching back to Matter's marketplace routes through the official site transport and records list (no ref).
    const siteBeforeBack = w.state.asked.length;
    const backReview = await installer.prepare({ url: URL, list: { url: OFFICIAL } });
    expect(backReview.source).toMatchObject({
      kind: "git",
      url: URL,
      list: { url: OFFICIAL },
      commit: w.first,
    });
    expect("ref" in backReview.source).toBe(false);
    expect(reviewRows(backReview)).toContainEqual({
      label: "Source",
      value: "Switches back to Matter's marketplace",
    });
    expect(w.askedSince(siteBeforeBack)).toContain(LISTING_PATH);
    await installer.accept(backReview.id);

    const [switchedBack] = await loadInstalledQuarks(w.home);
    expect(switchedBack?.source).toMatchObject({
      kind: "git",
      url: URL,
      list: { url: OFFICIAL },
      commit: w.first,
    });
    expect(switchedBack?.source.kind === "git" && "ref" in switchedBack.source).toBe(false);
  });
});
