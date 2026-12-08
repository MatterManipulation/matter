import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { create } from "tar";
import type { PageUpdatesView } from "../src/contract/channels.ts";
import { DeskUnavailable } from "../src/door/desk.ts";
import { HOME_FORMAT, MIN_HOME_FORMAT, startHome } from "../src/home/home-format.ts";
import { backupsFolder, migratingFile } from "../src/home/migrating.ts";
import { testBuildsFile } from "../src/home/test-builds.ts";
import { updateFeedFile } from "../src/home/update-feed.ts";
import type { Platform } from "../src/platforms.ts";
import { mainPoller } from "../src/quark-host/poller.ts";
import { problemOf } from "../src/sdk/errors.ts";
import type { UpdateReady } from "../src/sdk/updates.ts";
import {
  appFolder,
  codeOf,
  installerFolder,
  installerPartial,
  manifestFile,
  partialFile,
  readStart,
  unpackingFolder,
  versionFolder,
  writeStart,
} from "../src/updates/app-folder.ts";
import type { UpdatesConfig } from "../src/updates/check.ts";
import { choose } from "../src/updates/choose.ts";
import { STALL_MS } from "../src/updates/download.ts";
import { LOADER_VERSION } from "../src/updates/eligible.ts";
import { checkToOpen, trusting } from "../src/updates/installer.ts";
import {
  archiveCheck,
  type Manifest,
  signManifest,
  verifyManifest,
} from "../src/updates/manifest.ts";
import { archiveName, installerName, testArchiveName } from "../src/updates/site.ts";
import { CHECK_EVERY_MS, Updates } from "../src/updates/updates.ts";
import { placeCode } from "./placed-code.ts";
import { type TestSigner, testSigner, trustedKeys } from "./release-signers.ts";
import { fetching } from "./site-fetch.ts";

const signer = testSigner("release-1");
const keys = trustedKeys(signer);

let scratch: string;
let home: string;
let server: Server;
let site: string;
/** What the site serves, by path. */
let files: Map<string, Buffer>;
/** Bytes of the archive the server sends before it drops the connection, once. */
let dropAfter: number | undefined;
/** Bytes of the archive the server sends before it says nothing more, once. */
let stallAfter: number | undefined;
const ranges: (string | undefined)[] = [];
/** Every path asked of the site. */
const requested: string[] = [];
const lines: string[] = [];

beforeEach(async () => {
  scratch = mkdtempSync(join(tmpdir(), "matter-updates-check-"));
  home = join(scratch, "home");
  startHome(home);
  files = new Map();
  dropAfter = undefined;
  stallAfter = undefined;
  ranges.length = 0;
  requested.length = 0;
  lines.length = 0;
  server = createServer((request: IncomingMessage, response: ServerResponse) => {
    requested.push(request.url ?? "");
    const body = files.get(request.url ?? "");
    if (!body) return response.writeHead(404).end();
    const range = request.headers.range;
    if (request.url?.endsWith(".tar.gz")) ranges.push(range);
    const from = range ? Number(/^bytes=(\d+)-$/.exec(range)?.[1]) : 0;
    const sent = body.subarray(from);
    response.writeHead(
      range ? 206 : 200,
      range ? { "content-range": `bytes ${from}-${body.length - 1}/${body.length}` } : {},
    );
    if (dropAfter !== undefined && request.url?.endsWith(".tar.gz")) {
      const cut = dropAfter;
      dropAfter = undefined;
      response.write(sent.subarray(0, cut), () => response.destroy());
      return;
    }
    if (stallAfter !== undefined && request.url?.endsWith(".tar.gz")) {
      const cut = stallAfter;
      stallAfter = undefined;
      // The connection stays open, and nothing more is ever sent on it.
      response.write(sent.subarray(0, cut));
      return;
    }
    response.end(sent);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.close();
  server.closeAllConnections();
  rmSync(scratch, { recursive: true, force: true });
});

/** A release of `version` on the site, as `pnpm release` makes one: the code
 * folder packed, the platform's installer, and latest.json signed, each file
 * where a release puts it unless `at` says otherwise. Answers the bytes. */
async function release(
  version: string,
  options: {
    electron?: number;
    /** The home format it writes: this Matter's by default. */
    homeFormat?: number;
    /** The oldest it opens: this Matter's by default. */
    minHomeFormat?: number;
    /** The loader it needs: this one by default. */
    minLoader?: number;
    /** Fields a later release adds, signed with the rest. */
    later?: Record<string, unknown>;
    signer?: TestSigner;
    platform?: Platform;
    /** Released as the test build: `channel: "test"`, at test.json. */
    test?: true;
    /** The installer's bytes; none, and latest.json names none. */
    installer?: Buffer | null;
    at?: { archive?: string; app?: string };
  } = {},
) {
  const platform = options.platform ?? "darwin-arm64";
  const code = join(scratch, `code-${version}`);
  mkdirSync(join(code, "dist", "desktop"), { recursive: true });
  writeFileSync(join(code, "package.json"), JSON.stringify({ version }));
  // Enough to take several reads, so a dropped connection leaves part of it.
  writeFileSync(
    join(code, "dist", "desktop", "main.cjs"),
    `// ${version}\n${randomBytes(200_000).toString("base64")}`,
  );
  const archive = join(scratch, `Matter-${version}.tar.gz`);
  await create({ gzip: true, file: archive, cwd: code, portable: true }, ["."]);
  const bytes = readFileSync(archive);
  const archiveFile = options.test ? testArchiveName(version) : archiveName(version);
  const path = options.at?.archive ?? `/updates/${platform}/${archiveFile}`;
  files.set(path, bytes);
  const installer =
    options.installer === null
      ? undefined
      : (options.installer ??
        Buffer.from(`installer ${version} ${randomBytes(9_000).toString("hex")}`));
  const name = installerName(version, platform);
  const appPath = options.at?.app ?? (name && `/updates/${platform}/${name}`);
  if (installer && appPath) files.set(appPath, installer);
  const manifest: Manifest = {
    version,
    platform,
    electron: options.electron ?? 43,
    minLoader: options.minLoader ?? LOADER_VERSION,
    homeFormat: options.homeFormat ?? HOME_FORMAT,
    minHomeFormat: options.minHomeFormat ?? MIN_HOME_FORMAT,
    archive: {
      url: `${site}${path}`,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
  };
  const app = installer &&
    appPath && {
      url: `${site}${appPath}`,
      size: installer.length,
      sha256: createHash("sha256").update(installer).digest("hex"),
    };
  files.set(
    `/updates/${platform}/${options.test ? "test.json" : "latest.json"}`,
    Buffer.from(
      signManifest(
        {
          ...manifest,
          ...options.later,
          ...(options.test ? { channel: "test" } : {}),
          ...(app ? { app } : {}),
        },
        [options.signer ?? signer],
      ),
    ),
  );
  return { bytes, manifest, installer };
}
/** A release an Effect test makes. */
const released = (...args: Parameters<typeof release>) => Effect.promise(() => release(...args));

type SiteFetch = Parameters<typeof fetching>[0];

const plainFetch: SiteFetch = (url, init) => fetch(url, init);

/** The archive's body handed on a small piece at a time, however the
 * connection chunked it, and only as the download asks for the next: `asked`
 * hears how many bytes it had written when it did. */
const paced =
  (asked: (written: number) => void): SiteFetch =>
  async (url, init) => {
    const answered = await plainFetch(url, init);
    if (!url.endsWith(".tar.gz") || !answered.body) return answered;
    const reader = answered.body.getReader();
    let arrived = Buffer.alloc(0);
    let written = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          asked(written);
          if (arrived.length === 0) {
            const read = await reader.read();
            if (read.done) return controller.close();
            arrived = Buffer.from(read.value);
          }
          const piece = arrived.subarray(0, 16_384);
          arrived = arrived.subarray(piece.length);
          written += piece.length;
          controller.enqueue(piece);
        },
        cancel: (reason) => reader.cancel(reason),
      },
      { highWaterMark: 0 },
    );
    return new Response(body, { status: answered.status, headers: answered.headers });
  };

/** What Matter's log would hold. */
const logged = Logger.layer([
  Logger.make(({ message }) => {
    lines.push((Array.isArray(message) ? message : [message]).map(String).join(" "));
  }),
]);

/** A test on the test's clock, its log lines kept. */
const test = <E>(name: string, body: () => Effect.Effect<void, E, Scope.Scope>) =>
  it.effect(name, () => Effect.provide(body(), logged));

interface Running {
  fetch?: SiteFetch;
  running?: string;
  check?: typeof archiveCheck;
  verify?: UpdatesConfig["verify"];
  platform?: Platform;
}

/** Matter's updates as main builds them, living until the scope it is made
 * in closes, with every view it gave. */
const matter = (options: Running = {}) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      Updates.layer({
        home,
        loader: {
          version: options.running ?? "2026.11.01.10",
          electron: 43,
          loaderVersion: LOADER_VERSION,
        },
        verify: options.verify ?? ((text) => trusting(() => verifyManifest(text, keys))),
        archiveCheck: options.check ?? archiveCheck,
        platform: options.platform ?? "darwin-arm64",
        site: { address: site, fetch: fetching(options.fetch ?? plainFetch) },
      }).pipe(Layer.provide(mainPoller)),
    );
    const made = Context.get(context, Updates);
    const seen: PageUpdatesView[] = [];
    yield* Stream.runForEach(made.views, (view) => Effect.sync(() => seen.push(view))).pipe(
      Effect.forkScoped({ startImmediately: true }),
    );
    return { made, seen };
  });
type Made = typeof Updates.Service;

/** A Matter whose end is the test's to bring: Quit closes `scope`. */
const quittable = (options: Running = {}) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const { made, seen } = yield* Scope.provide(matter(options), scope);
    return { made, seen, quit: Scope.close(scope, Exit.void) };
  });

/** What the loader runs at the next start, from the app's own code. */
const next = () =>
  choose({
    home,
    bundled: {
      root: "/app",
      version: "2026.11.01.10",
      homeFormat: HOME_FORMAT,
      minHomeFormat: MIN_HOME_FORMAT,
    },
    here: { platform: "darwin-arm64", electron: 43 },
    keys,
    log: () => {},
  });

/** One check, of a Matter that has started well. */
const check = (made: Made) => Effect.andThen(made.startedWell, made.checkNow);
const RESTART_11 = { version: "2026.11.01.11", how: "restart" } as const;
const latestAsked = () => requested.filter((path) => path.endsWith("latest.json")).length;

test("a check downloads the new version, checks it, marks it ready, and the next start runs it", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11");
    const { made, seen } = yield* matter();
    yield* check(made);

    expect(yield* made.view).toEqual({
      version: "2026.11.01.10",
      status: { kind: "upToDate" },
      ready: { version: "2026.11.01.11", how: "restart" },
    });
    expect(seen.map((view) => view.status.kind)).toContain("downloading");
    expect(readFileSync(join(codeOf(home, "2026.11.01.11"), "package.json"), "utf8")).toBe(
      JSON.stringify({ version: "2026.11.01.11" }),
    );
    expect(existsSync(partialFile(home, "2026.11.01.11"))).toBe(false);
    // Checked again, it is ready without a second download.
    yield* check(made);
    expect((yield* made.view).ready).toEqual(RESTART_11);
    expect(ranges).toHaveLength(1);

    expect(next()).toMatchObject({
      root: codeOf(home, "2026.11.01.11"),
      run: { version: "2026.11.01.11" },
    });
  }));

test("Matter checks once it has started well, an hour after each check ends, and never once it has quit", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.10");
    const { made, quit } = yield* quittable();
    const settled = Stream.runHead(
      Stream.filter(made.views, (view) => view.status.kind !== "checking"),
    );
    yield* made.startedWell;
    yield* settled;
    expect(latestAsked()).toBe(1);

    yield* TestClock.adjust(CHECK_EVERY_MS - 1);
    expect(latestAsked()).toBe(1);
    yield* TestClock.adjust(1);
    // The check the hour began: asked for now, it is the one joined.
    yield* made.checkNow;
    expect(latestAsked()).toBe(2);

    yield* quit;
    yield* TestClock.adjust(CHECK_EVERY_MS * 3);
    yield* made.checkNow;
    expect(latestAsked()).toBe(2);
  }));

test("a check asked for before Matter has started well, or after it quit, ends with the quit", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11");
    const { made, quit } = yield* quittable();
    const early = yield* Effect.forkScoped(made.checkNow, { startImmediately: true });
    yield* quit;
    yield* Fiber.await(early);
    yield* made.checkNow;
    expect(requested).toEqual([]);
    expect((yield* made.view).status).toEqual({ kind: "checking" });
  }));

test("a check asked for while one runs joins it", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11");
    const { made } = yield* matter();
    yield* Effect.all([check(made), check(made), check(made)], { concurrency: "unbounded" });
    expect((yield* made.view).ready).toEqual(RESTART_11);
    expect(latestAsked()).toBe(1);
    expect(ranges).toHaveLength(1);
  }));

test("a check the person asks for after a failed one is one more check, never a faster pace: the next comes an hour after it ends", () =>
  Effect.gen(function* () {
    // Nothing released: the site answers 404, a failed check.
    const { made } = yield* quittable();
    const settled = Stream.runHead(
      Stream.filter(made.views, (view) => view.status.kind !== "checking"),
    );
    yield* made.startedWell;
    yield* settled;
    expect((yield* made.view).status).toMatchObject({ kind: "failed" });
    yield* TestClock.adjust(CHECK_EVERY_MS / 2);
    yield* made.checkNow;
    expect(latestAsked()).toBe(2);
    yield* TestClock.adjust(CHECK_EVERY_MS - 1);
    expect(latestAsked()).toBe(2);
    yield* TestClock.adjust(1);
    yield* made.checkNow;
    expect(latestAsked()).toBe(3);
  }));

test("every check says it checks from its start, not the last one's answer, and settles on every way out", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.10");
    /** The next manifest request, held until the test lets it answer. */
    let held: { asked: PromiseWithResolvers<void>; answer: PromiseWithResolvers<void> } | undefined;
    const holding = () => {
      const next = { asked: Promise.withResolvers<void>(), answer: Promise.withResolvers<void>() };
      held = next;
      return next;
    };
    const { made, quit } = yield* quittable({
      fetch: async (url, init) => {
        const now = url.endsWith("latest.json") ? held : undefined;
        if (now) {
          now.asked.resolve();
          await now.answer.promise;
        }
        return plainFetch(url, init);
      },
    });
    yield* check(made);
    expect((yield* made.view).status).toEqual({ kind: "upToDate" });

    // Answered: checking while the manifest is out, then its answer.
    const first = holding();
    const again = yield* Effect.forkScoped(made.checkNow);
    yield* Effect.promise(() => first.asked.promise);
    expect((yield* made.view).status).toEqual({ kind: "checking" });
    held = undefined;
    first.answer.resolve();
    yield* Fiber.await(again);
    expect((yield* made.view).status).toEqual({ kind: "upToDate" });

    // Cut by a quit while the manifest is out: back to what it last said.
    const second = holding();
    yield* Effect.forkScoped(made.checkNow);
    yield* Effect.promise(() => second.asked.promise);
    expect((yield* made.view).status).toEqual({ kind: "checking" });
    yield* quit;
    expect((yield* made.view).status).toEqual({ kind: "upToDate" });
    second.answer.resolve();
  }));

test("a check that ends with no desk to ask says nothing new: what it said before stays", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.10");
    let desk = true;
    const { made } = yield* matter({
      verify: (text) =>
        desk ? trusting(() => verifyManifest(text, keys)) : Effect.fail(new DeskUnavailable()),
    });
    yield* check(made);
    expect((yield* made.view).status).toEqual({ kind: "upToDate" });
    desk = false;
    yield* made.checkNow;
    expect((yield* made.view).status).toEqual({ kind: "upToDate" });
  }));

test("an interrupted download resumes where it stopped", () =>
  Effect.gen(function* () {
    const { bytes } = yield* released("2026.11.01.11");
    dropAfter = 70_000;
    const { made } = yield* matter();
    yield* check(made);
    expect((yield* made.view).status).toEqual({
      kind: "failed",
      message: "Matter 2026.11.01.11 couldn't be downloaded",
    });
    const kept = readFileSync(partialFile(home, "2026.11.01.11")).length;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(bytes.length);

    yield* check(made);
    expect((yield* made.view).ready).toEqual(RESTART_11);
    expect(ranges).toEqual([undefined, `bytes=${kept}-`]);
  }));

test("a site that sends part of the archive and then nothing fails the download after the stall bound, and the next check resumes it", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11");
    stallAfter = 70_000;
    const stalled = Promise.withResolvers<void>();
    // All the site will send is written, and the download waits for more.
    const { made } = yield* matter({
      fetch: paced((written) => {
        if (written === 70_000) stalled.resolve();
      }),
    });
    const checking = yield* Effect.forkScoped(check(made));
    yield* Effect.promise(() => stalled.promise);
    yield* TestClock.adjust(STALL_MS - 1);
    expect((yield* made.view).status).toMatchObject({ kind: "downloading" });
    yield* TestClock.adjust(1);
    yield* Fiber.await(checking);

    expect((yield* made.view).status).toEqual({
      kind: "failed",
      message: "Matter 2026.11.01.11 couldn't be downloaded",
    });
    // Why is the log's: the code, and that nothing arrived for the bound.
    expect(
      lines.some((line) => /UPDATE_DOWNLOAD_FAILED[\s\S]*nothing arrived for 30 s/.test(line)),
    ).toBe(true);
    expect(readFileSync(partialFile(home, "2026.11.01.11"))).toHaveLength(70_000);

    yield* check(made);
    expect((yield* made.view).ready).toEqual(RESTART_11);
    expect(ranges).toEqual([undefined, "bytes=70000-"]);
  }));

test("a wrong signature, sha256 or size is refused, and nothing is left in place", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11", { signer: { ...testSigner("other"), id: "release-1" } });
    const { made } = yield* matter();
    yield* check(made);
    expect((yield* made.view).status).toEqual({ kind: "upToDate" });
    expect(lines.some((line) => line.includes("signature by release-1"))).toBe(true);

    // The archive the site serves isn't the one signed for.
    const { manifest } = yield* released("2026.11.01.11");
    files.set(new URL(manifest.archive.url).pathname, Buffer.alloc(manifest.archive.size, 1));
    yield* check(made);
    expect((yield* made.view).status).toEqual({ kind: "upToDate" });
    expect(lines.some((line) => line.includes("sha256"))).toBe(true);
    expect(readdirSync(appFolder(home))).toEqual([]);

    // One shorter than signed for.
    files.set(new URL(manifest.archive.url).pathname, Buffer.alloc(manifest.archive.size - 1, 1));
    yield* check(made);
    expect((yield* made.view).ready).toBeUndefined();
    expect(readdirSync(appFolder(home)).filter((entry) => !entry.endsWith(".partial"))).toEqual([]);
  }));

test("what the check finds: up to date, another Electron, the site out of reach, a version that didn't start", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.10");
    const { made } = yield* matter();
    yield* check(made);
    expect((yield* made.view).status).toEqual({ kind: "upToDate" });

    yield* released("2026.11.01.11", { electron: 44, installer: null });
    yield* check(made);
    expect((yield* made.view).status).toEqual({ kind: "freshDownload", version: "2026.11.01.11" });
    expect(ranges).toEqual([]);

    const unreached = (yield* matter({
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    })).made;
    yield* check(unreached);
    expect((yield* unreached.view).status).toEqual({
      kind: "failed",
      message: "Matter couldn't reach its site",
    });

    yield* released("2026.11.01.12");
    mkdirSync(codeOf(home, "2026.11.01.12"), { recursive: true });
    writeStart(home, "2026.11.01.12", { state: "bad" });
    const after = (yield* matter()).made;
    yield* check(after);
    expect(yield* after.view).toEqual({
      version: "2026.11.01.10",
      status: { kind: "upToDate" },
      didntStart: "2026.11.01.12",
    });
    expect(ranges).toEqual([]);
  }));

const WEEK = 7 * 24 * 60 * 60_000;
/** The last check that read and trusted the feed, `ago` before the test's clock. */
const feedSince = (ago: number) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    Effect.sync(() =>
      writeFileSync(
        updateFeedFile(home),
        JSON.stringify({ since: new Date(now - ago).toISOString() }),
      ),
    ),
  );
const feedRecorded = () => Date.parse(JSON.parse(readFileSync(updateFeedFile(home), "utf8")).since);

test("after a week with no check that read and trusted the feed, the view says so, not before, and a good check ends it", () =>
  Effect.gen(function* () {
    // Signed by a key this Matter doesn't hold: a change of keys it slept through.
    yield* released("2026.11.01.11", { signer: testSigner("release-2") });
    const { made } = yield* matter();
    yield* feedSince(WEEK - 60_000);
    yield* check(made);
    expect(yield* made.view).toEqual({ version: "2026.11.01.10", status: { kind: "upToDate" } });
    yield* feedSince(WEEK);
    yield* made.checkNow;
    expect(yield* made.view).toEqual({
      version: "2026.11.01.10",
      status: { kind: "upToDate" },
      feedStale: true,
    });
    // A site that can't be read counts the same.
    files.clear();
    yield* made.checkNow;
    expect((yield* made.view).feedStale).toBe(true);
    yield* released("2026.11.01.11");
    yield* made.checkNow;
    expect((yield* made.view).feedStale).toBeUndefined();
    expect(feedRecorded()).toBe(yield* Clock.currentTimeMillis);
  }));

test("a record of the last good check that can't be read says the notice, and a good check writes it anew", () =>
  Effect.gen(function* () {
    writeFileSync(updateFeedFile(home), "{not json");
    const { made } = yield* matter({
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    yield* check(made);
    expect((yield* made.view).feedStale).toBe(true);
    yield* released("2026.11.01.10");
    const reached = (yield* matter()).made;
    yield* check(reached);
    expect((yield* reached.view).feedStale).toBeUndefined();
    expect(feedRecorded()).toBe(yield* Clock.currentTimeMillis);
  }));

test("a home that never read its feed counts the week from its first check", () =>
  Effect.gen(function* () {
    const { made } = yield* matter({
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    yield* check(made);
    expect((yield* made.view).feedStale).toBeUndefined();
    expect(feedRecorded()).toBe(yield* Clock.currentTimeMillis);
    yield* TestClock.adjust(WEEK - 60 * 60_000);
    yield* made.checkNow;
    expect((yield* made.view).feedStale).toBeUndefined();
    yield* TestClock.adjust(60 * 60_000);
    yield* made.checkNow;
    expect((yield* made.view).feedStale).toBe(true);
  }));

test("once started well, the version running and the one before it stay; older ones go", () =>
  Effect.gen(function* () {
    for (const version of ["2026.11.01.10", "2026.11.01.11", "2026.11.01.12", "2026.11.01.13"])
      mkdirSync(codeOf(home, version), { recursive: true });
    writeStart(home, "2026.11.01.12", { state: "bad" });
    writeFileSync(partialFile(home, "2026.11.01.10"), "old");
    mkdirSync(join(appFolder(home), "2026.11.01.14.unpacking"));
    // An installer of the version running installed it; an older one's download is done with.
    mkdirSync(installerFolder(home, "2026.11.01.13"));
    writeFileSync(join(appFolder(home), "installer-2026.11.01.12.partial"), "old");
    mkdirSync(join(appFolder(home), "installer-2026.11.01.14.unpacking"));
    yield* released("2026.11.01.13");
    const { made } = yield* matter({ running: "2026.11.01.13" });
    yield* check(made);
    expect(readdirSync(appFolder(home)).sort()).toEqual(["2026.11.01.11", "2026.11.01.13"]);
  }));

/** Every path under `folder`, recursively, its folders ending in a slash. */
const pathsIn = (folder: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name).slice(folder.length + 1);
      return entry.isDirectory() ? `${path}/` : path;
    })
    .sort();

for (const holds of ["pending", "unreadable"] as const)
  test(`while a migration's record is ${holds}, nothing in app/ before a start, a check, a download or an unpack is gone after it`, () =>
    Effect.gen(function* () {
      // A complete installer, kept by a check before the migration began.
      yield* released("2026.11.01.12", { electron: 44 });
      yield* check((yield* matter()).made);
      expect(existsSync(join(installerFolder(home, "2026.11.01.12"), "latest.json"))).toBe(true);
      for (const version of ["2026.11.01.07", "2026.11.01.08", "2026.11.01.09", "2026.11.01.11"])
        placeCode(home, version);
      writeStart(home, "2026.11.01.08", { state: "bad" });
      // An installer whose manifest never arrived, a download, an unpack.
      mkdirSync(installerFolder(home, "2026.11.01.13"));
      writeFileSync(join(installerFolder(home, "2026.11.01.13"), "Matter-2026.11.01.13.dmg"), "x");
      writeFileSync(partialFile(home, "2026.11.01.15"), "not the archive's first bytes");
      mkdirSync(join(unpackingFolder(home, "2026.11.01.16"), "code"), { recursive: true });
      writeFileSync(join(unpackingFolder(home, "2026.11.01.16"), "code", "half"), "half");
      writeFileSync(join(appFolder(home), "installer-2026.11.01.09.partial"), "old");
      if (holds === "pending") {
        mkdirSync(join(backupsFolder(home), "format-7-20261129-1819"), { recursive: true });
        writeFileSync(
          migratingFile(home),
          JSON.stringify({
            from: HOME_FORMAT,
            to: HOME_FORMAT + 1,
            by: "2026.11.01.11",
            phase: "migrating",
            snapshot: "format-7-20261129-1819",
          }),
        );
      } else writeFileSync(migratingFile(home), "{not json");
      const before = pathsIn(appFolder(home));
      const partial = readFileSync(partialFile(home, "2026.11.01.15")).length;

      // A start, and a check that finds a download it can't trust, over the old one.
      yield* released("2026.11.01.15");
      const { made } = yield* matter();
      yield* check(made);
      // A check whose download is whole and whose unpack would clear the old one.
      yield* released("2026.11.01.16");
      yield* made.checkNow;

      const after = pathsIn(appFolder(home));
      expect(before.filter((path) => !after.includes(path))).toEqual([]);
      expect(readFileSync(partialFile(home, "2026.11.01.15")).length).toBeGreaterThanOrEqual(
        partial,
      );
      expect(lines.some((line) => line.includes("migration"))).toBe(true);
    }));

/** A pending migration of the home, its snapshot there. */
const pendingMigration = () => {
  mkdirSync(join(backupsFolder(home), "format-7-20261129-1819"), { recursive: true });
  writeFileSync(
    migratingFile(home),
    JSON.stringify({
      from: HOME_FORMAT,
      to: HOME_FORMAT + 1,
      by: "2026.11.01.11",
      phase: "migrating",
      snapshot: "format-7-20261129-1819",
    }),
  );
};

test("under a pending migration, an installer's download resumed from a part kept is never renamed away", () =>
  Effect.gen(function* () {
    const { installer } = yield* released("2026.11.01.11", { electron: 44 });
    const partial = installerPartial(home, "2026.11.01.11");
    mkdirSync(appFolder(home), { recursive: true });
    writeFileSync(partial, (installer ?? Buffer.alloc(0)).subarray(0, 4));
    pendingMigration();
    const { made } = yield* matter();
    yield* check(made);
    // The part was there before the start: it stays, whole now, and nothing is offered.
    expect(readFileSync(partial)).toEqual(installer);
    expect(existsSync(join(installerFolder(home, "2026.11.01.11"), "latest.json"))).toBe(false);
    expect((yield* made.view).ready).toBeUndefined();
    expect(lines.some((line) => line.includes("migration"))).toBe(true);
  }));

test("a migration record that turns unreadable while an installer downloads keeps its download where it is", () =>
  Effect.gen(function* () {
    const { installer } = yield* released("2026.11.01.11", { electron: 44 });
    const asked = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const gated: SiteFetch = async (url, init) => {
      if (url.endsWith("Matter-2026.11.01.11.dmg")) {
        asked.resolve();
        await gate.promise;
      }
      return plainFetch(url, init);
    };
    const { made } = yield* matter({ fetch: gated });
    const checking = yield* Effect.forkScoped(check(made));
    yield* Effect.promise(() => asked.promise);
    writeFileSync(migratingFile(home), "{not json");
    gate.resolve();
    yield* Fiber.await(checking);
    expect(readFileSync(installerPartial(home, "2026.11.01.11"))).toEqual(installer);
    expect(existsSync(join(installerFolder(home, "2026.11.01.11"), "latest.json"))).toBe(false);
    expect((yield* made.view).ready).toBeUndefined();
  }));

test("an empty download kept under a pending migration is written from its start, never truncated, and nothing is placed", () =>
  Effect.gen(function* () {
    const { bytes } = yield* released("2026.11.01.11");
    mkdirSync(appFolder(home), { recursive: true });
    writeFileSync(partialFile(home, "2026.11.01.11"), "");
    pendingMigration();
    const { made } = yield* matter();
    yield* check(made);
    expect(readFileSync(partialFile(home, "2026.11.01.11"))).toEqual(bytes);
    expect(existsSync(versionFolder(home, "2026.11.01.11"))).toBe(false);
    expect((yield* made.view).ready).toBeUndefined();
  }));

test("a download whose code isn't all there is never offered, nor restarted into", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11");
    const { made } = yield* matter();
    yield* check(made);
    expect((yield* made.view).ready).toEqual(RESTART_11);
    rmSync(join(codeOf(home, "2026.11.01.11"), "dist"), { recursive: true });
    // Started again, and checked with the same release on the site.
    const again = (yield* matter()).made;
    yield* check(again);
    expect((yield* again.view).ready).toBeUndefined();
    const refused = yield* Effect.flip(again.restartsInto("2026.11.01.11"));
    expect(refused.code).toBe("UPDATE_NOT_READY");
    expect(next()).toMatchObject({ run: { kind: "bundled" } });
  }));

test("an Install offer the home moved past goes once Install refuses it, and one is never published past it", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11", { electron: 44 });
    const { made } = yield* matter();
    yield* check(made);
    expect((yield* made.view).ready).toEqual(INSTALL_11);
    writeFileSync(join(home, "home.json"), JSON.stringify({ format: HOME_FORMAT + 1 }));
    expect((yield* Effect.flip(made.take(INSTALL_11))).code).toBe("UPDATE_OTHER_HOME");
    expect((yield* made.view).ready).toBeUndefined();

    // The home moves while a newer installer downloads.
    writeFileSync(join(home, "home.json"), JSON.stringify({ format: HOME_FORMAT }));
    rmSync(installerFolder(home, "2026.11.01.11"), { recursive: true });
    yield* released("2026.11.01.12", { electron: 44 });
    const fetched = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const gated: SiteFetch = async (url, init) => {
      if (url.endsWith("Matter-2026.11.01.12.dmg")) {
        fetched.resolve();
        await gate.promise;
      }
      return plainFetch(url, init);
    };
    const moving = (yield* matter({ fetch: gated })).made;
    const checking = yield* Effect.forkScoped(check(moving));
    yield* Effect.promise(() => fetched.promise);
    writeFileSync(join(home, "home.json"), JSON.stringify({ format: HOME_FORMAT + 1 }));
    gate.resolve();
    yield* Fiber.await(checking);
    expect((yield* moving.view).ready).toBeUndefined();
  }));

test("while a migration of the home is pending, or its record can't be read, no older version goes; once it commits, they do", () =>
  Effect.gen(function* () {
    const versions = ["2026.11.01.10", "2026.11.01.11", "2026.11.01.12", "2026.11.01.13"];
    for (const version of versions) mkdirSync(codeOf(home, version), { recursive: true });
    // What else a recovery may need: an older installer, a download, an unpack.
    mkdirSync(installerFolder(home, "2026.11.01.12"));
    writeFileSync(partialFile(home, "2026.11.01.10"), "old");
    mkdirSync(join(appFolder(home), "2026.11.01.11.unpacking"));
    const everything = [
      ...versions,
      "2026.11.01.10.partial",
      "2026.11.01.11.unpacking",
      "installer-2026.11.01.12",
    ].sort();
    yield* released("2026.11.01.13");
    mkdirSync(join(backupsFolder(home), "format-7-20261129-1819"), { recursive: true });
    const record = (phase: string) =>
      writeFileSync(
        migratingFile(home),
        JSON.stringify({
          from: HOME_FORMAT,
          to: HOME_FORMAT + 1,
          by: "2026.11.01.13",
          phase,
          snapshot: "format-7-20261129-1819",
        }),
      );
    const started = () =>
      Effect.flatMap(matter({ running: "2026.11.01.13" }), ({ made }) => check(made));
    record("migrating");
    yield* started();
    expect(readdirSync(appFolder(home)).sort()).toEqual(everything);
    writeFileSync(migratingFile(home), "{not json");
    yield* started();
    expect(readdirSync(appFolder(home)).sort()).toEqual(everything);
    // Committed, the home is at its to.
    writeFileSync(join(home, "home.json"), JSON.stringify({ format: HOME_FORMAT + 1 }));
    record("committed");
    yield* started();
    expect(readdirSync(appFolder(home)).sort()).toEqual(["2026.11.01.12", "2026.11.01.13"]);
  }));

test("what is unpacked is the bytes checked, though the file is replaced as it is read", () =>
  Effect.gen(function* () {
    // Another archive, valid on its own, put in the download's place mid-check.
    const decoy = yield* released("2026.11.01.12");
    yield* released("2026.11.01.11");
    let swapped = false;
    const swapping: typeof archiveCheck = (manifest) => {
      const real = archiveCheck(manifest);
      return {
        update(chunk) {
          if (!swapped) {
            swapped = true;
            const file = join(scratch, "decoy");
            writeFileSync(file, decoy.bytes);
            const swap = () => renameSync(file, partialFile(home, "2026.11.01.11"));
            // Windows replaces no file a program has open, and Matter holds the
            // download open from its check to its unpacking.
            if (process.platform === "win32") expect(swap).toThrow(/EPERM|EACCES|EBUSY/);
            else swap();
          }
          real.update(chunk);
        },
        finish: () => real.finish(),
      };
    };
    const { made } = yield* matter({ check: swapping });
    yield* check(made);
    expect(swapped).toBe(true);
    expect((yield* made.view).ready).toEqual(RESTART_11);
    expect(readFileSync(join(codeOf(home, "2026.11.01.11"), "package.json"), "utf8")).toBe(
      JSON.stringify({ version: "2026.11.01.11" }),
    );
  }));

test("a version ready to run stays ready whatever later checks find, and Matter starting again finds it", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11");
    const { made } = yield* matter();
    yield* check(made);
    expect((yield* made.view).ready).toEqual(RESTART_11);
    // The site goes away, then serves something it can't trust.
    files.clear();
    yield* check(made);
    expect(yield* made.view).toMatchObject({ status: { kind: "failed" }, ready: RESTART_11 });
    yield* released("2026.11.01.12", { signer: testSigner("unknown-1") });
    yield* check(made);
    expect(yield* made.view).toMatchObject({ status: { kind: "upToDate" }, ready: RESTART_11 });
    // A Matter started again before restarting into it still offers it,
    // once it started well and its loader could be asked.
    const again = (yield* matter()).made;
    expect((yield* again.view).ready).toBeUndefined();
    yield* again.startedWell;
    const offered = yield* Stream.runHead(
      Stream.filter(again.views, (view) => view.ready !== undefined),
    );
    expect(offered.pipe(Option.map((view) => view.ready))).toEqual(Option.some(RESTART_11));
  }));

const INSTALL_11 = { version: "2026.11.01.11", how: "install" } as const;
const dmgs = () => requested.filter((path) => path.endsWith(".dmg"));
test("a version for another Electron comes as its platform's installer, checked and kept with its signed manifest", () =>
  Effect.gen(function* () {
    const { installer } = yield* released("2026.11.01.11", { electron: 44 });
    const { made, seen } = yield* matter();
    yield* check(made);

    expect(yield* made.view).toEqual({
      version: "2026.11.01.10",
      status: { kind: "upToDate" },
      ready: INSTALL_11,
    });
    expect(seen.map((view) => view.status.kind)).toContain("downloading");
    const folder = installerFolder(home, "2026.11.01.11");
    const file = join(folder, "Matter-2026.11.01.11.dmg");
    expect(readdirSync(appFolder(home))).toEqual(["installer-2026.11.01.11"]);
    expect(readdirSync(folder).sort()).toEqual(["Matter-2026.11.01.11.dmg", "latest.json"]);
    expect(readFileSync(file)).toEqual(installer);
    expect(readFileSync(join(folder, "latest.json"))).toEqual(
      files.get("/updates/darwin-arm64/latest.json"),
    );
    // This app can't run the version's code, so its archive isn't fetched.
    expect(ranges).toEqual([]);

    // Checked again, nothing is downloaded again; a newer one replaces it.
    yield* check(made);
    expect(dmgs()).toEqual(["/updates/darwin-arm64/Matter-2026.11.01.11.dmg"]);
    yield* released("2026.11.01.12", { electron: 44 });
    yield* check(made);
    expect((yield* made.view).ready).toEqual({ version: "2026.11.01.12", how: "install" });
    expect(readdirSync(appFolder(home))).toEqual(["installer-2026.11.01.12"]);
    // On a Mac Install opens the file kept, and it checks once more.
    const newer = join(installerFolder(home, "2026.11.01.12"), "Matter-2026.11.01.12.dmg");
    const taken = yield* opened(made, { version: "2026.11.01.12", how: "install" });
    expect(taken.file).toBe(newer);
    yield* checkToOpen(newer, taken);
  }));

test("Matter started again offers an installer only once it checks whole: manifest, path, size and sha256", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11", { electron: 44 });
    yield* check((yield* matter()).made);
    files.clear();
    // Started again, with no site: what is on disk is checked on its own.
    const again = (yield* matter()).made;
    expect((yield* again.view).ready).toBeUndefined();
    yield* check(again);
    expect((yield* again.view).ready).toEqual(INSTALL_11);

    const folder = installerFolder(home, "2026.11.01.11");
    const latest = readFileSync(join(folder, "latest.json"), "utf8");
    const original = readFileSync(join(folder, "Matter-2026.11.01.11.dmg"));
    const intel = yield* released("2026.11.01.11", { electron: 44, platform: "darwin-x64" });
    const tamperings: [string, () => void][] = [
      ["the file", () => writeFileSync(join(folder, "Matter-2026.11.01.11.dmg"), "changed")],
      [
        "its manifest",
        () =>
          writeFileSync(
            join(folder, "latest.json"),
            JSON.stringify({ ...JSON.parse(latest), version: "2026.11.01.12" }),
          ),
      ],
      [
        "another platform's manifest",
        () => {
          writeFileSync(
            join(folder, "latest.json"),
            files.get("/updates/darwin-x64/latest.json") ?? "",
          );
          writeFileSync(join(folder, "Matter-2026.11.01.11.dmg"), intel.installer ?? "");
        },
      ],
    ];
    for (const [what, tamper] of tamperings) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "latest.json"), latest);
      writeFileSync(join(folder, "Matter-2026.11.01.11.dmg"), original);
      tamper();
      lines.length = 0;
      const restarted = (yield* matter()).made;
      yield* check(restarted);
      expect([what, (yield* restarted.view).ready]).toEqual([what, undefined]);
      expect([what, existsSync(folder)]).toEqual([what, false]);
      expect(lines.some((line) => line.includes("installer isn't offered"))).toBe(true);
    }
  }));

test("a manifest whose files aren't where a release for this platform and version puts them is refused", () =>
  Effect.gen(function* () {
    const { made } = yield* matter();
    // Signed, but for an Intel Mac: as if the site served another platform's manifest.
    yield* released("2026.11.01.11", {
      at: { archive: "/updates/darwin-x64/Matter-2026.11.01.11.tar.gz" },
    });
    yield* check(made);
    // Another version's archive.
    yield* released("2026.11.01.11", {
      at: { archive: "/updates/darwin-arm64/Matter-2026.11.01.09.tar.gz" },
    });
    yield* check(made);
    expect(yield* made.view).toEqual({ version: "2026.11.01.10", status: { kind: "upToDate" } });
    expect(ranges).toEqual([]);

    // Another platform's installer, for a version built for another Electron.
    yield* released("2026.11.01.12", {
      electron: 44,
      at: { app: "/updates/darwin-x64/Matter-2026.11.01.12.dmg" },
    });
    yield* check(made);
    expect(yield* made.view).toEqual({ version: "2026.11.01.10", status: { kind: "upToDate" } });
    expect(dmgs()).toEqual([]);
    expect(lines.filter((line) => line.includes("refused"))).toHaveLength(3);
  }));

/** The installer an Install answers, with the size and sha256 it must still have. */
const opened = (made: Made, shown: UpdateReady) =>
  Effect.map(made.take(shown), (taken) => {
    if (taken.how !== "install") throw new Error("Restart was taken, not Install");
    return taken;
  });

test("Install takes only the installer the person saw, Restart compares nothing, and an installer that changed isn't opened", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11");
    const { made } = yield* matter();
    const taken = (shown: UpdateReady) =>
      Effect.match(made.take(shown), {
        onSuccess: (took) => took.how,
        onFailure: (failure) => failure.code,
      });
    expect(yield* taken(INSTALL_11)).toBe("UPDATE_NOT_READY");
    // Restart starts Matter again, where the loader runs the newest it has.
    expect(yield* taken(RESTART_11)).toBe("restart");
    yield* check(made);
    expect(yield* taken(INSTALL_11)).toBe("UPDATE_CHANGED");
    expect(yield* taken({ version: "2026.11.01.12", how: "restart" })).toBe("restart");

    yield* released("2026.11.01.12", { electron: 44 });
    yield* check(made);
    expect(yield* taken(INSTALL_11)).toBe("UPDATE_CHANGED");
    expect(yield* taken({ version: "2026.11.01.13", how: "install" })).toBe("UPDATE_CHANGED");
    // What the window reads of it, as it always did.
    expect(problemOf(yield* Effect.flip(made.take(INSTALL_11)))).toEqual({
      code: "UPDATE_CHANGED",
      message: "Matter 2026.11.01.12 is what's ready now, not 2026.11.01.11",
      guidance: "Choose it again.",
    });

    // Changed on disk after it was taken: refused as it would open.
    const handoff = yield* opened(made, { version: "2026.11.01.12", how: "install" });
    writeFileSync(handoff.file, "changed");
    const refused = problemOf(yield* Effect.flip(checkToOpen(handoff.file, handoff)));
    expect(refused.code).toBe("UPDATE_UNTRUSTED");
    expect(refused.report).toMatch(/bytes/);
  }));

test("a restart another computer asks runs only the exact version ready to restart into, and none that would refuse this home as it is on disk", () =>
  Effect.gen(function* () {
    const { made } = yield* matter();
    expect(made.release).toBe("2026.11.01.10");
    const into = (version: string) =>
      Effect.match(made.restartsInto(version), {
        onSuccess: () => "restarts",
        onFailure: (failure) => failure.code,
      });
    expect(yield* into("2026.11.01.11")).toBe("UPDATE_NOT_READY");
    yield* released("2026.11.01.11");
    yield* check(made);
    expect(yield* into("2026.11.01.11")).toBe("restarts");
    expect(yield* into("2026.11.01.12")).toBe("UPDATE_CHANGED");
    // It opens this home's format and the next one.
    yield* released("2026.11.01.12", { homeFormat: HOME_FORMAT + 1 });
    yield* check(made);
    expect((yield* made.view).ready).toEqual({ version: "2026.11.01.12", how: "restart" });
    expect(yield* into("2026.11.01.12")).toBe("restarts");
    // The home on disk is what counts, never the format this code writes.
    writeFileSync(join(home, "home.json"), `${JSON.stringify({ format: HOME_FORMAT + 2 })}\n`);
    expect(yield* into("2026.11.01.12")).toBe("UPDATE_OTHER_HOME");
    writeFileSync(join(home, "home.json"), "{not json");
    expect(yield* into("2026.11.01.12")).toBe("UPDATE_OTHER_HOME");
  }));

test("a release from a later loader's time: unknown fields are signed and passed over, and one that needs a newer loader or a newer home never runs, nor crashes the check", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11", { later: { track: "alpha", steps: [{ to: 9 }] } });
    const { made } = yield* matter();
    yield* check(made);
    expect((yield* made.view).ready).toEqual(RESTART_11);
    expect(next()).toMatchObject({ run: { version: "2026.11.01.11" } });

    // A newer loader: offered as its installer, and its code is never fetched.
    yield* released("2026.11.01.12", { minLoader: LOADER_VERSION + 1 });
    yield* check(made);
    expect((yield* made.view).ready).toEqual({ version: "2026.11.01.12", how: "install" });
    expect(requested).not.toContain("/updates/darwin-arm64/Matter-2026.11.01.12.tar.gz");
    expect(existsSync(versionFolder(home, "2026.11.01.12"))).toBe(false);

    // A home floor above this home: nothing is fetched and no installer
    // offered, as no app of it would open this home; the view says where the
    // Matter that bridges is.
    yield* released("2026.11.01.13", {
      minLoader: LOADER_VERSION + 1,
      minHomeFormat: HOME_FORMAT + 1,
      homeFormat: HOME_FORMAT + 1,
    });
    yield* check(made);
    expect(yield* made.view).toMatchObject({
      status: { kind: "outOfReach", version: "2026.11.01.13" },
      ready: { version: "2026.11.01.12", how: "install" },
    });
    expect(requested.filter((path) => path.includes("2026.11.01.13"))).toEqual([]);
    expect(lines.some((line) => line.includes("2026.11.01.13") && line.includes("home"))).toBe(
      true,
    );
    yield* released("2026.11.01.14", {
      minHomeFormat: HOME_FORMAT + 1,
      homeFormat: HOME_FORMAT + 1,
    });
    yield* check(made);
    expect(requested.filter((path) => path.includes("2026.11.01.14"))).toEqual([]);

    // Placed by hand all the same, the loader runs neither.
    for (const [version, fields] of [
      ["2026.11.01.12", { minLoader: LOADER_VERSION + 1 }],
      ["2026.11.01.14", { minHomeFormat: HOME_FORMAT + 1, homeFormat: HOME_FORMAT + 1 }],
    ] as const) {
      const { manifest } = yield* released(version, fields);
      placeCode(home, version);
      writeFileSync(
        join(versionFolder(home, version), "latest.json"),
        signManifest(manifest, [signer]),
      );
    }
    expect(next()).toMatchObject({ run: { version: "2026.11.01.11" } });
  }));

test("on Linux a release that needs a newer loader offers the download page", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11", { minLoader: LOADER_VERSION + 1, platform: "linux-x64" });
    const { made } = yield* matter({ platform: "linux-x64" });
    yield* check(made);
    expect(yield* made.view).toEqual({
      version: "2026.11.01.10",
      status: { kind: "freshDownload", version: "2026.11.01.11" },
    });
  }));

test("a release that can't open this home because it is newer says nothing to the person, and is logged", () =>
  Effect.gen(function* () {
    writeFileSync(join(home, "home.json"), JSON.stringify({ format: HOME_FORMAT + 1 }));
    yield* released("2026.11.01.11");
    const { made } = yield* matter();
    yield* check(made);
    expect(yield* made.view).toEqual({ version: "2026.11.01.10", status: { kind: "upToDate" } });
    expect(lines.some((line) => line.includes("2026.11.01.11") && line.includes("home"))).toBe(
      true,
    );
  }));

test("a manifest older than the version ready, or the installer kept, is taken as old: nothing is fetched", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.12");
    const { made } = yield* matter();
    yield* check(made);
    expect((yield* made.view).ready).toEqual({ version: "2026.11.01.12", how: "restart" });
    // The site serves a version between this one and the one ready, signed.
    yield* released("2026.11.01.11");
    yield* check(made);
    expect(yield* made.view).toMatchObject({
      status: { kind: "upToDate" },
      ready: { version: "2026.11.01.12", how: "restart" },
    });
    expect(requested).not.toContain("/updates/darwin-arm64/Matter-2026.11.01.11.tar.gz");

    yield* released("2026.11.01.14", { electron: 44 });
    yield* check(made);
    expect((yield* made.view).ready).toEqual({ version: "2026.11.01.14", how: "install" });
    yield* released("2026.11.01.13");
    yield* check(made);
    expect(requested).not.toContain("/updates/darwin-arm64/Matter-2026.11.01.13.tar.gz");
  }));

test("a signed manifest older than the version running doesn't count as a good check of the feed", () =>
  Effect.gen(function* () {
    yield* feedSince(WEEK);
    yield* released("2026.11.01.09");
    const { made } = yield* matter();
    yield* check(made);
    expect((yield* made.view).feedStale).toBe(true);
    yield* released("2026.11.01.10");
    yield* made.checkNow;
    expect((yield* made.view).feedStale).toBeUndefined();
  }));

test("an installer kept on disk is offered, and taken, only while its code opens this home as it is", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11", { electron: 44 });
    const { made } = yield* matter();
    yield* check(made);
    expect((yield* made.view).ready).toEqual(INSTALL_11);
    // Another Matter moved the home past what that release opens.
    writeFileSync(join(home, "home.json"), JSON.stringify({ format: HOME_FORMAT + 1 }));
    const refused = yield* Effect.flip(made.take(INSTALL_11));
    expect(refused.code).toBe("UPDATE_OTHER_HOME");
    // Started again, it isn't offered, and stays on disk.
    files.clear();
    const again = (yield* matter()).made;
    yield* check(again);
    expect((yield* again.view).ready).toBeUndefined();
    expect(existsSync(installerFolder(home, "2026.11.01.11"))).toBe(true);
    expect(lines.some((line) => line.includes("2026.11.01.11") && line.includes("home"))).toBe(
      true,
    );
  }));

test("a release whose archive is larger than Matter downloads comes as its installer; one whose installer is too, as the download page", () =>
  Effect.gen(function* () {
    const { manifest, installer } = yield* released("2026.11.01.11");
    const big = 3 * 1024 ** 3;
    const app = installer && {
      url: `${site}/updates/darwin-arm64/Matter-2026.11.01.11.dmg`,
      size: installer.length,
      sha256: createHash("sha256").update(installer).digest("hex"),
    };
    files.set(
      "/updates/darwin-arm64/latest.json",
      Buffer.from(
        signManifest({ ...manifest, archive: { ...manifest.archive, size: big }, app }, [signer]),
      ),
    );
    const { made } = yield* matter();
    yield* check(made);
    expect((yield* made.view).ready).toEqual(INSTALL_11);
    expect(ranges).toEqual([]);

    files.set(
      "/updates/darwin-arm64/latest.json",
      Buffer.from(
        signManifest(
          {
            ...manifest,
            version: "2026.11.01.12",
            archive: {
              ...manifest.archive,
              url: `${site}/updates/darwin-arm64/Matter-2026.11.01.12.tar.gz`,
              size: big,
            },
            app: app && {
              ...app,
              url: `${site}/updates/darwin-arm64/Matter-2026.11.01.12.dmg`,
              size: big,
            },
          },
          [signer],
        ),
      ),
    );
    yield* check(made);
    expect((yield* made.view).status).toEqual({ kind: "freshDownload", version: "2026.11.01.12" });
  }));

/** A version on disk as a check places it: its code, and the manifest it
 * came with, a test build's when `test`. */
const placeSigned = (version: string, test = false) => {
  placeCode(home, version);
  writeFileSync(
    manifestFile(home, version),
    signManifest(
      {
        version,
        platform: "darwin-arm64",
        electron: 43,
        minLoader: LOADER_VERSION,
        homeFormat: HOME_FORMAT,
        minHomeFormat: MIN_HOME_FORMAT,
        archive: { url: `${site}/a`, size: 1, sha256: "a".repeat(64) },
        ...(test ? { channel: "test" } : {}),
      },
      [signer],
    ),
  );
};
const follow = (follow: boolean) =>
  Effect.sync(() => writeFileSync(testBuildsFile(home), JSON.stringify({ follow })));

test("Stable's feed takes no test build; one that follows test builds reads test.json too and takes the newer, a missing one quietly", () =>
  Effect.gen(function* () {
    // Signed with the release keys, but for the test channel.
    yield* released("2026.11.01.11", { later: { channel: "test" } });
    const { made } = yield* matter();
    yield* check(made);
    expect((yield* made.view).ready).toBeUndefined();
    expect(lines.some((line) => line.includes("isn't signed for the stable channel"))).toBe(true);
    expect(existsSync(appFolder(home))).toBe(false);
    expect(requested.filter((path) => path.endsWith("/test.json"))).toEqual([]);

    // Following, with no test build out: Stable's update comes, and nothing fails.
    yield* released("2026.11.01.11");
    yield* follow(true);
    yield* check(made);
    expect(requested).toContain("/updates/darwin-arm64/test.json");
    expect(yield* made.view).toEqual({
      version: "2026.11.01.10",
      status: { kind: "upToDate" },
      ready: RESTART_11,
      testBuilds: { following: true, runningTest: false },
    });

    // A newer test build is taken, placed with its own manifest.
    yield* released("2026.11.01.13", { test: true });
    yield* check(made);
    expect((yield* made.view).ready).toEqual({ version: "2026.11.01.13", how: "restart" });
    expect(readFileSync(manifestFile(home, "2026.11.01.13"), "utf8")).toContain(
      '"channel": "test"',
    );

    // A newer release over it is taken in its turn.
    yield* released("2026.11.01.14");
    yield* check(made);
    expect((yield* made.view).ready).toEqual({ version: "2026.11.01.14", how: "restart" });

    // A Stable release served at test.json is passed over, Stable's own update standing.
    const latest14 = files.get("/updates/darwin-arm64/latest.json");
    yield* released("2026.11.01.15");
    files.set(
      "/updates/darwin-arm64/test.json",
      files.get("/updates/darwin-arm64/latest.json") ?? Buffer.alloc(0),
    );
    if (latest14) files.set("/updates/darwin-arm64/latest.json", latest14);
    yield* check(made);
    expect(lines.some((line) => line.includes("isn't signed for the test channel"))).toBe(true);
    // A newer test build already marked bad never hides an available Stable update.
    yield* released("2026.11.01.17", { test: true });
    placeSigned("2026.11.01.17", true);
    writeStart(home, "2026.11.01.17", { state: "bad" });
    yield* released("2026.11.01.16");
    yield* check(made);
    expect((yield* made.view).ready).toEqual({ version: "2026.11.01.16", how: "restart" });
  }));

test("Leave test builds stops following and marks only test builds bad, never while a migration holds, and the next start runs Stable with nothing said", () =>
  Effect.gen(function* () {
    placeSigned("2026.11.01.10");
    placeSigned("2026.11.01.11");
    placeSigned("2026.11.01.12", true);
    placeSigned("2026.11.01.13", true);
    placeSigned("2026.11.01.14", true);
    yield* follow(true);
    yield* released("2026.11.01.11");
    const { made } = yield* matter({ running: "2026.11.01.13" });
    yield* check(made);
    // The one before is a test build: the newest Stable one before it stays too.
    expect(readdirSync(appFolder(home)).sort()).toEqual([
      "2026.11.01.11",
      "2026.11.01.12",
      "2026.11.01.13",
      "2026.11.01.14",
    ]);
    expect(yield* made.view).toMatchObject({
      ready: { version: "2026.11.01.14", how: "restart" },
      testBuilds: { following: true, runningTest: true },
    });

    pendingMigration();
    const refused = yield* Effect.flip(made.leaveTestBuilds);
    expect(refused.code).toBe("TEST_BUILDS_NOT_LEFT");
    // Leaving failed before any mark: test-builds.json and UI stay retryable.
    expect(JSON.parse(readFileSync(testBuildsFile(home), "utf8"))).toEqual({ follow: true });
    expect((yield* made.view).testBuilds).toEqual({ following: true, runningTest: true });
    for (const version of ["2026.11.01.12", "2026.11.01.13", "2026.11.01.14"])
      expect(readStart(home, version)).toBeUndefined();

    rmSync(migratingFile(home));
    writeFileSync(partialFile(home, "2026.11.01.15"), "a test build's first bytes");
    yield* made.leaveTestBuilds;
    expect(JSON.parse(readFileSync(testBuildsFile(home), "utf8"))).toEqual({ follow: false });
    expect(
      ["2026.11.01.11", "2026.11.01.12", "2026.11.01.13", "2026.11.01.14"].map((version) =>
        readStart(home, version),
      ),
    ).toEqual([undefined, { state: "bad" }, { state: "bad" }, { state: "bad" }]);
    expect(existsSync(partialFile(home, "2026.11.01.15"))).toBe(false);
    const left = yield* made.view;
    expect(left.ready).toBeUndefined();
    expect(left.testBuilds).toEqual({ following: false, runningTest: true });

    // Restarted: the loader runs the Stable version, and no test build left
    // behind is said to have not started.
    expect(next()).toMatchObject({ run: { version: "2026.11.01.11" } });
    const after = (yield* matter({ running: "2026.11.01.11" })).made;
    yield* check(after);
    expect(yield* after.view).toEqual({ version: "2026.11.01.11", status: { kind: "upToDate" } });
  }));

test("a manifest the feed serves for another platform is refused", () =>
  Effect.gen(function* () {
    const { manifest } = yield* released("2026.11.01.11");
    files.set(
      "/updates/darwin-arm64/latest.json",
      Buffer.from(signManifest({ ...manifest, platform: "darwin-x64" }, [signer])),
    );
    const { made } = yield* matter();
    yield* check(made);
    expect(yield* made.view).toEqual({ version: "2026.11.01.10", status: { kind: "upToDate" } });
    expect(lines.some((line) => line.includes("darwin-x64"))).toBe(true);
  }));

test("once Install has taken an installer, a check that finishes meanwhile neither replaces nor removes it", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11", { electron: 44 });
    const reached = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    // The next installer's download waits until Install has taken this one.
    const gated: SiteFetch = async (url, init) => {
      if (url.endsWith("Matter-2026.11.01.12.dmg")) {
        reached.resolve();
        await gate.promise;
      }
      return plainFetch(url, init);
    };
    const { made } = yield* matter({ fetch: gated });
    yield* check(made);
    expect((yield* made.view).ready).toEqual(INSTALL_11);
    yield* released("2026.11.01.12", { electron: 44 });
    const checking = yield* Effect.forkScoped(check(made));
    yield* Effect.promise(() => reached.promise);
    const handoff = yield* opened(made, INSTALL_11);
    gate.resolve();
    yield* Fiber.await(checking);

    expect((yield* made.view).ready).toEqual(INSTALL_11);
    expect(existsSync(installerFolder(home, "2026.11.01.11"))).toBe(true);
    yield* checkToOpen(handoff.file, handoff);
    // A check after it doesn't fetch the next one again either.
    yield* check(made);
    expect(dmgs().filter((path) => path.endsWith("Matter-2026.11.01.12.dmg"))).toHaveLength(1);
  }));

test("on Linux a version for another Electron offers the download page, and no installer is fetched, even one named", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11", {
      electron: 44,
      platform: "linux-x64",
      at: { app: "/updates/linux-x64/Matter-2026.11.01.11.deb" },
    });
    const { made } = yield* matter({ platform: "linux-x64" });
    yield* check(made);
    expect(yield* made.view).toEqual({
      version: "2026.11.01.10",
      status: { kind: "freshDownload", version: "2026.11.01.11" },
    });
    expect(requested.filter((path) => path.endsWith(".deb") || path.endsWith(".tar.gz"))).toEqual(
      [],
    );
  }));

test("an older version's installer never replaces a newer one kept", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.12", { electron: 44 });
    const { made } = yield* matter();
    yield* check(made);
    yield* released("2026.11.01.11", { electron: 44 });
    yield* check(made);
    expect((yield* made.view).ready).toEqual({ version: "2026.11.01.12", how: "install" });
    expect(dmgs()).toEqual(["/updates/darwin-arm64/Matter-2026.11.01.12.dmg"]);
    expect(readdirSync(appFolder(home))).toEqual(["installer-2026.11.01.12"]);
  }));

it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "an app folder that can't be read fails the check visibly, rather than leaving it checking",
  () =>
    Effect.gen(function* () {
      yield* released("2026.11.01.11");
      mkdirSync(appFolder(home), { recursive: true });
      chmodSync(appFolder(home), 0o000);
      yield* Effect.addFinalizer(() => Effect.sync(() => chmodSync(appFolder(home), 0o700)));
      const { made } = yield* matter();
      yield* check(made);
      expect((yield* made.view).status).toEqual({
        kind: "failed",
        message: "Matter couldn't check for updates",
      });
    }).pipe(Effect.provide(logged)),
);

test("Quit during an unpack ends it at once: nothing placed, and the next start unpacks the download it kept and offers it", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11");
    const checked = Promise.withResolvers<void>();
    // Matter quits as the checked download goes to tar.
    const quitting: typeof archiveCheck = (manifest) => {
      const real = archiveCheck(manifest);
      return {
        update: (chunk) => real.update(chunk),
        finish() {
          real.finish();
          checked.resolve();
        },
      };
    };
    const { made, quit } = yield* quittable({ check: quitting });
    yield* Effect.forkScoped(check(made));
    yield* Effect.promise(() => checked.promise);
    yield* quit;
    // Ended where it was: nothing runnable placed, nothing offered.
    expect(existsSync(versionFolder(home, "2026.11.01.11"))).toBe(false);
    expect((yield* made.view).ready).toBeUndefined();
    expect(existsSync(partialFile(home, "2026.11.01.11"))).toBe(true);

    // The next start: what the cut unpack left goes, and the download kept is
    // unpacked without asking the site for it again.
    const asked = ranges.length;
    const next = (yield* matter()).made;
    yield* check(next);
    expect((yield* next.view).ready).toEqual(RESTART_11);
    expect(ranges).toHaveLength(asked);
    const main = join("dist", "desktop", "main.cjs");
    expect(readFileSync(join(codeOf(home, "2026.11.01.11"), main))).toEqual(
      readFileSync(join(scratch, "code-2026.11.01.11", main)),
    );
    expect(readdirSync(appFolder(home)).filter((entry) => entry.endsWith(".unpacking"))).toEqual(
      [],
    );
  }));

it.effect.skipIf(process.platform === "win32")(
  "a version placed is ready to run even when its download can't be removed yet",
  () =>
    Effect.gen(function* () {
      yield* released("2026.11.01.11");
      // As antivirus holding it on Windows: once unpacked, the download's name can't be removed.
      const held: typeof archiveCheck = (manifest) => {
        const real = archiveCheck(manifest);
        return {
          update: (chunk) => real.update(chunk),
          finish() {
            real.finish();
            const partial = partialFile(home, "2026.11.01.11");
            rmSync(partial);
            mkdirSync(join(partial, "held"), { recursive: true });
          },
        };
      };
      const { made } = yield* matter({ check: held });
      yield* check(made);
      expect(yield* made.view).toEqual({
        version: "2026.11.01.10",
        status: { kind: "upToDate" },
        ready: RESTART_11,
      });
      expect(
        lines.some((line) => line.includes("Removing Matter 2026.11.01.11's download failed")),
      ).toBe(true);
    }).pipe(Effect.provide(logged)),
);

test("a Quit partway through a download keeps what came, and the next check resumes from there", () =>
  Effect.gen(function* () {
    const { bytes } = yield* released("2026.11.01.11");
    const begun = Promise.withResolvers<void>();
    // Matter quits once the archive's first bytes are written.
    const { made, quit } = yield* quittable({
      fetch: paced((written) => {
        if (written > 0) begun.resolve();
      }),
    });
    const checking = yield* Effect.forkScoped(check(made));
    yield* Effect.promise(() => begun.promise);
    const before = yield* made.view;
    yield* quit;
    yield* Fiber.await(checking);
    const kept = readFileSync(partialFile(home, "2026.11.01.11")).length;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(bytes.length);
    expect(yield* made.view).toEqual(before);
    expect(lines.filter((line) => line.includes("failed"))).toEqual([]);

    const next = (yield* matter()).made;
    yield* check(next);
    expect((yield* next.view).ready).toEqual(RESTART_11);
    expect(ranges).toEqual([undefined, `bytes=${kept}-`]);
  }));

test("a download that doesn't check reaches no tar: it is refused before anything is unpacked", () =>
  Effect.gen(function* () {
    const { manifest } = yield* released("2026.11.01.11");
    const path = new URL(manifest.archive.url).pathname;
    // The same size, its middle spoiled.
    const served = Buffer.from(files.get(path) ?? "");
    const middle = Math.floor(served.length / 2);
    served.set(
      served.subarray(middle, middle + 4096).map((byte) => byte ^ 0xa5),
      middle,
    );
    files.set(path, served);
    let unpackedAsChecked: string[] | undefined;
    const watching: typeof archiveCheck = (manifest) => {
      const real = archiveCheck(manifest);
      return {
        update: (chunk) => real.update(chunk),
        finish() {
          unpackedAsChecked = readdirSync(join(unpackingFolder(home, "2026.11.01.11"), "code"));
          real.finish();
        },
      };
    };
    const { made } = yield* matter({ check: watching });
    yield* check(made);
    expect(unpackedAsChecked).toEqual([]);
    expect((yield* made.view).status).toEqual({ kind: "upToDate" });
    expect(lines.some((line) => line.includes("sha256"))).toBe(true);
    expect(readdirSync(appFolder(home))).toEqual([]);
  }));

test("an unpack that fails, its folder gone from under it, settles and places nothing", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11");
    // The checked download goes to tar, and its folder is removed.
    const removing: typeof archiveCheck = (manifest) => {
      const real = archiveCheck(manifest);
      return {
        update: (chunk) => real.update(chunk),
        finish() {
          real.finish();
          rmSync(unpackingFolder(home, "2026.11.01.11"), { recursive: true, force: true });
        },
      };
    };
    const { made } = yield* matter({ check: removing });
    yield* check(made);
    expect(yield* made.view).toEqual({
      version: "2026.11.01.10",
      status: { kind: "failed", message: "Matter 2026.11.01.11 couldn't be unpacked" },
    });
    expect(existsSync(versionFolder(home, "2026.11.01.11"))).toBe(false);
  }));

test("a bug in a check shows it failed rather than leaving it checking, and the next check runs", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11");
    let broken = true;
    const { made } = yield* matter({
      check: (manifest) => {
        if (broken) throw new Error("a bug");
        return archiveCheck(manifest);
      },
    });
    yield* check(made);
    expect((yield* made.view).status).toEqual({
      kind: "failed",
      message: "Matter couldn't check for updates",
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("a bug");
    broken = false;
    yield* check(made);
    expect((yield* made.view).ready).toEqual(RESTART_11);
  }));

test("a Matter that takes no updates says so, checks nothing and has nothing to take", () =>
  Effect.gen(function* () {
    yield* released("2026.11.01.11");
    const context = yield* Layer.build(Updates.layerOff("2026.11.01.10", true));
    const off = Context.get(context, Updates);
    yield* check(off);
    expect(yield* off.view).toEqual({ version: "2026.11.01.10", status: { kind: "off" } });
    expect(off.release).toBe("2026.11.01.10");
    expect((yield* Effect.flip(off.restartsInto("2026.11.01.11"))).code).toBe("UPDATE_NOT_READY");
    expect(requested).toEqual([]);
    expect((yield* Effect.flip(off.take(RESTART_11))).code).toBe("UPDATE_NOT_READY");
  }));
