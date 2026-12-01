import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { access, mkdir, open, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vitest";
import { makeGitTransport } from "../src/installer/git-transport.ts";
import { makeSiteTransport, type Site } from "../src/installer/site-transport.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { officialRepositoryUrl } from "../src/sdk/marketplace.ts";
import { pinOf, signedListing, TEST_KEYS } from "./official-listing.ts";
import { tempFolder } from "./temp-folder.ts";

// Matter's copies of the repositories it reads are caches every reader
// shares: one goes only when what it holds is wrong, never because a reader
// gave up or a host was out of reach.

const hashed = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);
const copyOf = (home: string, url: string) => join(home, "cache", "repositories", hashed(url));
const present = (path: string) =>
  Effect.promise(() =>
    access(path).then(
      () => true,
      () => false,
    ),
  );
/** A test ends what it starts: no process is recorded. */
const unrecorded = Effect.provideService(
  ProcessLedger,
  ledgerOf(() => () => {}),
);

/** A repository with a commit on main, and a second commit the copy lacks. */
const repository = Effect.promise(async () => {
  const root = await tempFolder("copies");
  const work = join(root, "work");
  const remote = join(root, "quarks.git");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
    }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  git("commit", "-q", "--allow-empty", "-m", "first");
  const first = git("rev-parse", "HEAD");
  git("commit", "-q", "--allow-empty", "-m", "second");
  const second = git("rev-parse", "HEAD");
  git("push", "-q", remote, `${first}:refs/heads/main`);
  const publishSecond = () => git("push", "-q", remote, `${second}:refs/heads/main`);
  return { home: join(root, "home"), remote, first, second, publishSecond };
});

/** A Git host that answers nothing, telling the test when git asks it. */
const silentHost = Effect.acquireRelease(
  Effect.gen(function* () {
    const asked = yield* Deferred.make<void>();
    const server = createServer(() => Deferred.doneUnsafe(asked, Exit.void));
    server.listen(0, "127.0.0.1");
    yield* Effect.promise(() => once(server, "listening"));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    return { server, asked, url: `http://127.0.0.1:${port}/quarks.git` };
  }),
  ({ server }) =>
    Effect.sync(() => {
      server.closeAllConnections();
      server.close();
    }),
);

describe("Matter's copy of a Git repository", () => {
  it.live("stays when a fetch into it is cut short", () =>
    Effect.gen(function* () {
      const host = yield* silentHost;
      const { copy, first, asking } = yield* heldThenAsked(host.url);
      yield* Deferred.await(host.asked);
      yield* Fiber.interrupt(asking);
      expect(yield* present(copy)).toBe(true);
      expect(execFileSync("git", ["-C", copy, "cat-file", "-t", first], { encoding: "utf8" })).toBe(
        "commit\n",
      );
    }).pipe(Effect.scoped, unrecorded),
  );

  it.live("stays when its host takes too long", () =>
    Effect.gen(function* () {
      const host = yield* silentHost;
      const { copy, asking } = yield* heldThenAsked(host.url);
      yield* Deferred.await(host.asked);
      yield* TestClock.adjust("60 seconds");
      const failed = yield* Fiber.join(asking).pipe(Effect.flip);
      expect(failed).toMatchObject({ code: "GIT_TIMEOUT" });
      expect(yield* present(copy)).toBe(true);
    }).pipe(Effect.scoped, unrecorded, Effect.provide(TestClock.layer())),
  );

  it.live("goes when what it holds is damaged, and the next read fetches it again", () =>
    Effect.gen(function* () {
      const { home, remote, first } = yield* repository;
      const { transport } = yield* makeGitTransport(home);
      const source = { url: remote, ref: "main" };
      const resolved = { ref: "main", commit: first, pinned: false };
      yield* transport.at(source, resolved);
      const copy = copyOf(home, remote);
      yield* Effect.promise(() => writeFile(join(copy, "config"), "this is no config\n"));
      const exit = yield* Effect.exit(transport.at(source, resolved));
      expect(exit).toMatchObject({ _tag: "Failure" });
      expect(yield* present(copy)).toBe(false);
      yield* transport.at(source, resolved);
      expect(yield* present(copy)).toBe(true);
    }).pipe(Effect.scoped, unrecorded),
  );

  it.live("takes a newer commit past a lock that a git ended mid-fetch left", () =>
    Effect.gen(function* () {
      const { home, remote, first, second, publishSecond } = yield* repository;
      const { transport } = yield* makeGitTransport(home);
      const source = { url: remote, ref: "main" };
      yield* transport.at(source, { ref: "main", commit: first, pinned: false });
      const copy = copyOf(home, remote);
      yield* Effect.promise(() => writeFile(join(copy, "shallow.lock"), ""));
      publishSecond();
      const snapshot = yield* transport.at(source, { ref: "main", commit: second, pinned: false });
      expect(snapshot.commit).toBe(second);
    }).pipe(Effect.scoped, unrecorded),
  );

  it.live("holds a lane for a URL only while something uses it", () =>
    Effect.gen(function* () {
      const { home, remote, first } = yield* repository;
      const { transport, lanes } = yield* makeGitTransport(home);
      const resolved = { ref: "main", commit: first, pinned: false };
      yield* transport.at({ url: remote, ref: "main" }, resolved);
      yield* Effect.exit(transport.at({ url: join(home, "nowhere.git"), ref: "main" }, resolved));
      expect(yield* lanes).toBe(0);
    }).pipe(Effect.scoped, unrecorded),
  );

  it.live("lends a quark's files for as long as the scope that fetched them", () =>
    Effect.gen(function* () {
      const { home, remote, first } = yield* repository;
      const { transport } = yield* makeGitTransport(home);
      const scope = yield* Scope.make();
      const fetched = yield* transport
        .fetchQuark({ url: remote, ref: "main" }, { ref: "main", commit: first, pinned: false })
        .pipe(Scope.provide(scope));
      expect(yield* present(fetched.files)).toBe(true);
      yield* Scope.close(scope, Exit.void);
      expect(yield* present(fetched.files)).toBe(false);
    }).pipe(Effect.scoped, unrecorded),
  );
});

/** Matter's copy of `url`, holding the repository's first commit, then
 * asked for its second, which only `url`'s host can send. */
const heldThenAsked = (url: string) =>
  Effect.gen(function* () {
    const { home, remote, first, second } = yield* repository;
    const { transport } = yield* makeGitTransport(home);
    const copy = copyOf(home, url);
    yield* Effect.promise(async () => {
      await mkdir(copy, { recursive: true });
      execFileSync("git", ["init", "-q", "--bare", copy]);
      execFileSync("git", ["-C", copy, "fetch", "-q", remote, first]);
    });
    const asking = yield* transport
      .at({ url, ref: "main" }, { ref: "main", commit: second, pinned: false })
      .pipe(Effect.forkScoped);
    return { copy, first, asking };
  });

describe("Matter's copy of its own marketplace's archive", () => {
  const commit = "a".repeat(40);
  const url = officialRepositoryUrl("quark-greeter");
  const address = "https://site.test";
  const pin = pinOf({
    address,
    repository: "quark-greeter",
    commit,
    tree: "b".repeat(40),
    archive: new Uint8Array([1]),
  });
  const site: Site = {
    address,
    fetch: () =>
      Effect.succeed(
        new Response(signedListing({ name: "Matter", commit: "c".repeat(40), quarks: [pin] })),
      ),
  };
  const archivesOf = (home: string, url: string) => join(home, "cache", "archives", hashed(url));
  const archiveOf = (home: string, url: string) => join(archivesOf(home, url), `${commit}.tar.gz`);

  // A named pipe stands in for the archive: its read can't end until the
  // test writes to it, so the reader is cut short mid-read.
  it.live.skipIf(process.platform === "win32")(
    "stays for the next reader when one reader gives up mid-read",
    () =>
      Effect.gen(function* () {
        const home = yield* Effect.promise(() => tempFolder("archive"));
        const archive = archiveOf(home, url);
        yield* Effect.promise(() => mkdir(archivesOf(home, url), { recursive: true }));
        execFileSync("mkfifo", [archive]);
        const { transport } = yield* makeSiteTransport(home, site, TEST_KEYS);
        const snapshot = yield* transport.at({ url }, { commit, pinned: false });
        const listing = yield* Effect.forkScoped(snapshot.entries);
        // The writer's open answers once the reader has the archive open.
        const writer = yield* Effect.promise(() => open(archive, "w"));
        yield* Fiber.interrupt(listing);
        yield* Effect.promise(() => writer.close());
        expect(yield* present(archive)).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.live("goes when it can't be read, so the next try downloads it again", () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("archive"));
      const archive = archiveOf(home, url);
      yield* Effect.promise(async () => {
        await mkdir(archivesOf(home, url), { recursive: true });
        await writeFile(archive, "not an archive at all");
      });
      const { transport } = yield* makeSiteTransport(home, site, TEST_KEYS);
      const snapshot = yield* transport.at({ url }, { commit, pinned: false });
      expect(yield* Effect.exit(snapshot.entries)).toMatchObject({ _tag: "Failure" });
      expect(yield* present(archive)).toBe(false);
    }),
  );
});
