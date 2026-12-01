import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import { Header } from "tar";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  CLAUDE_SDK,
  DOWNLOADING,
  makeClaudeSdk,
  type SdkPin,
  type SdkReadiness,
  tarballUrl,
} from "../src/agent/claude-sdk-fetch.ts";
import type { SignedIn } from "../src/agent/drivers/claude-sdk.ts";
import { usedFor } from "../src/agent/drivers/engine.ts";
import { fetchingFolder, placeCopy } from "../src/home/claude-sdk.ts";
import { packageHash } from "../src/home/registry.ts";

// Every fetch is from a registry of the test's own on 127.0.0.1, serving
// tarballs the test made: the network is never reached.

let scratch: string;
let home: string;
let server: Server;
let registry: string;
/** What the registry answers, by path: the bytes, or a way to answer. */
let answers: Map<string, Buffer | ((response: ServerResponse) => void)>;
let asked: string[];

beforeEach(async () => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "matter-claude-sdk-")));
  home = join(scratch, "home");
  answers = new Map();
  asked = [];
  server = createServer((request, response) => {
    asked.push(request.url ?? "");
    const answer = answers.get(request.url ?? "");
    if (answer === undefined) return response.writeHead(404).end();
    if (typeof answer === "function") return answer(response);
    response.writeHead(200, { "content-length": answer.length }).end(answer);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
  rmSync(scratch, { recursive: true, force: true });
});

interface Entry {
  path: string;
  body?: string | Buffer;
  type?: "File" | "SymbolicLink";
  linkpath?: string;
}
/** A tarball as npm packs one, and the hash of its files unpacked. */
interface Packed {
  bytes: Buffer;
  files: string;
}

/** `entries` as npm packs them, in that order, stored uncompressed so two of
 * the same entries' sizes are the same size; with the hash of the files a
 * whole package of plain files under `package/` unpacks into, as Matter
 * reads it. */
async function pack(entries: readonly Entry[]): Promise<Packed> {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const body = Buffer.from(entry.body ?? "");
    const type = entry.type ?? "File";
    const header = new Header({
      path: entry.path,
      mode: 0o644,
      size: type === "File" ? body.length : 0,
      type,
      ...(entry.linkpath ? { linkpath: entry.linkpath } : {}),
      mtime: new Date(0),
    });
    header.encode();
    blocks.push(header.block as Buffer);
    if (type === "File") blocks.push(body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  const bytes = gzipSync(Buffer.concat(blocks), { level: 0 });
  const whole = entries.every(
    (entry) =>
      (entry.type ?? "File") === "File" &&
      entry.path.startsWith("package/") &&
      !entry.path.split("/").includes(".."),
  );
  if (!whole) return { bytes, files: "none" };
  const unpacked = mkdtempSync(join(scratch, "unpacked-"));
  for (const entry of entries) {
    const target = join(unpacked, entry.path.slice("package/".length));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, entry.body ?? "", { mode: 0o644 });
  }
  const files = await Effect.runPromise(packageHash(unpacked));
  rmSync(unpacked, { recursive: true, force: true });
  return { bytes, files };
}

/** A pin of `packed` as npm would say it, served by the registry. */
function published(version: string, packed: Packed): SdkPin {
  const pin: SdkPin = {
    name: CLAUDE_SDK.name,
    version,
    integrity: `sha512-${createHash("sha512").update(packed.bytes).digest("base64")}`,
    bytes: packed.bytes.length,
    files: packed.files,
  };
  answers.set(new URL(tarballUrl(registry, pin)).pathname, packed.bytes);
  return pin;
}

/** A package whose SDK says which one it is. */
const marked = (mark: string) =>
  pack([
    { path: "package/package.json", body: JSON.stringify({ name: CLAUDE_SDK.name }) },
    {
      path: "package/sdk.mjs",
      body: `export const query = () => ${JSON.stringify(mark)};\nexport const getSessionInfo = async () => ({ mark: ${JSON.stringify(mark)} });\n`,
    },
  ]);

/** The path the registry keeps `pin`'s tarball at. */
const pathOf = (pin: SdkPin) => new URL(tarballUrl(registry, pin)).pathname;

interface Start {
  lines?: string[];
  fetch?: typeof fetch;
  stood?: SdkReadiness[];
  fetchMs?: number;
}

/** A start of Matter's: a loader of its own for the home, logging to
 * `lines` and keeping how the SDK stood in `stood`. */
const started = (pin: SdkPin, options: Start = {}) =>
  makeClaudeSdk({
    home,
    fetch: options.fetch ?? fetch,
    log: (line) => options.lines?.push(line),
    stood: (readiness) => Effect.sync(() => options.stood?.push(readiness)),
    registry,
    pin,
    ...(options.fetchMs ? { fetchMs: options.fetchMs } : {}),
  });

/** Everything under the home's copies, relative to it. */
const copies = () => {
  const folder = join(home, "claude-sdk");
  return existsSync(folder) ? readdirSync(folder, { recursive: true }).map(String).sort() : [];
};

/** The person's use, someone signed in: what Claude's driver alone passes
 * its loader's door, once it asked who is signed in. */
const SIGNED_IN = {} as unknown as SignedIn;
const USE = usedFor("send");

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));
/** What one start loads: the copy at hand's mark. */
const loading = (pin: SdkPin, options: Start = {}) =>
  run(
    Effect.gen(function* () {
      const sdk = yield* (yield* started(pin, options)).download(USE, SIGNED_IN);
      return yield* Effect.promise(() => sdk.getSessionInfo("", { dir: scratch }));
    }),
  );
/** How a start of Claude fails: the loader's failure. */
const failing = (pin: SdkPin, options: Start = {}) =>
  run(
    Effect.gen(function* () {
      return yield* Effect.flip((yield* started(pin, options)).download(USE, SIGNED_IN));
    }),
  );
const offline: typeof fetch = () => Promise.reject(new TypeError("fetch failed"));

test("the dev dependency's own package, served as npm's tarball, is fetched, verified and runs, and then runs offline", async () => {
  const installed = realpathSync(
    join(resolve(import.meta.dirname, ".."), "node_modules", CLAUDE_SDK.name),
  );
  const entries = readdirSync(installed, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(installed.length + 1))
    // Not what pnpm linked beside its files.
    .filter((path) => !path.startsWith("node_modules"))
    .map((path) => ({ path: `package/${path}`, body: readFileSync(join(installed, path)) }));
  const packed = await pack(entries);
  // Its files are the pinned SDK's: what Matter compiles in is what npm has.
  expect(packed.files).toBe(CLAUDE_SDK.files);
  const pin = published(CLAUDE_SDK.version, packed);
  // Claude Code keeps no such session in an empty folder.
  expect(await loading(pin)).toBeUndefined();
  expect(asked).toEqual([pathOf(pin)]);
  expect(copies()).toContain(join(CLAUDE_SDK.version, "package", "sdk.mjs"));
  expect(copies().filter((path) => path.startsWith("."))).toEqual([]);
  // The next start loads it as it is, with npm out of reach.
  await loading(pin, { fetch: offline });
  expect(asked).toEqual([pathOf(pin)]);
});

test("a listing's look for a copy at hand asks the registry nothing, and finds one once Claude was used", async () => {
  const pin = published("0.0.1", await marked("one"));
  await run(
    Effect.gen(function* () {
      const { download, here } = yield* started(pin);
      const load = download(USE, SIGNED_IN);
      expect(Option.isNone(yield* here)).toBe(true);
      expect(asked).toEqual([]);
      yield* load;
      expect(Option.isSome(yield* here)).toBe(true);
    }),
  );
  // The next start finds the copy at hand without asking either.
  await run(
    Effect.gen(function* () {
      expect(Option.isSome(yield* (yield* started(pin, { fetch: offline })).here)).toBe(true);
    }),
  );
  expect(asked).toEqual([pathOf(pin)]);
});

test("callers at once share one download, which says it downloads while it does and that the SDK is at hand once it is", async () => {
  const pin = published("0.0.1", await marked("one"));
  const stood: SdkReadiness[] = [];
  await run(
    Effect.gen(function* () {
      const { download } = yield* started(pin, { stood });
      yield* Effect.all([download(USE, SIGNED_IN), download(USE, SIGNED_IN)], { concurrency: 2 });
    }),
  );
  expect(stood).toEqual([{ kind: "downloading", doing: DOWNLOADING }, { kind: "ready" }]);
  expect(await loading(pin, { stood })).toEqual({ mark: "one" });
  // A copy at hand is at hand, with no download said.
  expect(stood.slice(2)).toEqual([{ kind: "ready" }]);
  expect(asked).toEqual([pathOf(pin)]);
});

test("each way the download fails says so in words of its own, naming the registry, keeps nothing, and a try after it fetches again", async () => {
  const good = await marked("good");
  const pin = published("0.0.1", good);
  // A tarball of the pinned size: only its integrity tells it apart.
  const wrong = await marked("evil");
  expect(wrong.bytes.length).toBe(good.bytes.length);
  const path = pathOf(pin);
  const cases: Record<
    string,
    { answer?: Buffer | ((response: ServerResponse) => void); fetch?: typeof fetch }
  > = {
    "out of reach": { fetch: offline },
    "another status": { answer: (response) => response.writeHead(503).end() },
    "a redirect": {
      answer: (response) => response.writeHead(302, { location: `${registry}/elsewhere` }).end(),
    },
    "another tarball": { answer: wrong.bytes },
    "a body past its size": { answer: Buffer.concat([good.bytes, Buffer.alloc(100)]) },
    "a body cut short": {
      answer: (response) => {
        response.writeHead(200, { "content-length": good.bytes.length });
        response.write(good.bytes.subarray(0, 100), () => response.destroy());
      },
    },
    // Its length said shorter than the tarball, and ended there cleanly.
    "a body that ends short": {
      answer: (response) =>
        response.writeHead(200, { "content-length": 100 }).end(good.bytes.subarray(0, 100)),
    },
  };
  const said = new Map<string, string>();
  const { host } = new URL(registry);
  for (const [name, { answer, fetch: fetchWith }] of Object.entries(cases)) {
    if (answer) answers.set(path, answer);
    const lines: string[] = [];
    const failed = await failing(pin, { lines, ...(fetchWith ? { fetch: fetchWith } : {}) });
    expect(failed._tag, name).toBe("ENGINE_START_FAILED");
    expect(failed.message, name).toContain(host);
    said.set(name, failed.message);
    expect(copies(), name).toEqual([]);
    // Its failure, a line of Matter's log.
    expect(lines, name).toHaveLength(1);
    // Try again, with npm answering the pinned tarball.
    answers.set(path, good.bytes);
    expect(await loading(pin)).toEqual({ mark: "good" });
    rmSync(home, { recursive: true, force: true });
  }
  // Said by each one's cause, never read from its words.
  expect(said.get("another status")).toBe(`${host} answered 503 to Claude's one download`);
  // A redirect is never followed: the registry answered it, as a status.
  expect(asked).not.toContain("/elsewhere");
  expect(said.get("a redirect")).toBe(`${host} answered 302 to Claude's one download`);
  // Too much is what came back, as other bytes are; a body that stopped,
  // cut or ended short, stopped, where no answer at all never connected.
  expect(said.get("a body past its size")).toBe(said.get("another tarball"));
  expect(said.get("a body cut short")).toBe(
    `Claude's download from ${host} stopped before it was whole`,
  );
  expect(said.get("a body that ends short")).toBe(said.get("a body cut short"));
  expect(said.get("out of reach")).toBe(
    `Claude needs one download, and Matter couldn't connect to ${host}`,
  );
  expect(new Set(said.values()).size).toBe(5);
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a registry that answered whole, then a tarball the disk refused to write, is the disk's failure, not the download's",
  async () => {
    const good = await marked("good");
    const pin = published("0.0.1", good);
    const { host } = new URL(registry);
    const shut: string[] = [];
    // Answered whole, its folder is shut before the tarball is written.
    const refusing: typeof fetch = async (input, init) => {
      const answer = await fetch(input, init);
      const copiesAt = join(home, "claude-sdk");
      for (const name of readdirSync(copiesAt))
        if (name.startsWith(".fetching-")) {
          chmodSync(join(copiesAt, name), 0o500);
          shut.push(join(copiesAt, name));
        }
      return answer;
    };
    const failed = await failing(pin, { fetch: refusing });
    // An empty folder goes even shut: one left is opened again for the scratch's removal.
    for (const folder of shut) if (existsSync(folder)) chmodSync(folder, 0o700);
    expect(copies()).toEqual([]);
    expect(shut).toHaveLength(1);
    expect(failed.message).toBe(`Matter couldn't save Claude's download from ${host}`);
    expect(failed.detail?.report).toContain("EACCES");
  },
);

test("how the SDK stands is one state: needed once looked for and not here, then downloading, failed in its own words until the next use, then ready", async () => {
  const good = await marked("good");
  const pin = published("0.0.1", good);
  answers.set(pathOf(pin), (response) => response.writeHead(503).end());
  const stood: SdkReadiness[] = [];
  await run(
    Effect.gen(function* () {
      const sdk = yield* started(pin, { stood });
      yield* sdk.here;
      expect(stood).toEqual([{ kind: "needed" }]);
      yield* Effect.flip(sdk.download(USE, SIGNED_IN));
      expect(stood.slice(1, 2)).toEqual([{ kind: "downloading", doing: DOWNLOADING }]);
      expect(stood[2]).toMatchObject({
        kind: "failed",
        failure: { message: `${new URL(registry).host} answered 503 to Claude's one download` },
      });
      // Looking again, as a listing does, leaves the failure standing.
      yield* sdk.here;
      expect(stood).toHaveLength(3);
      answers.set(pathOf(pin), good.bytes);
      yield* sdk.download(usedFor("try-again"), SIGNED_IN);
      expect(stood.slice(3)).toEqual([
        { kind: "downloading", doing: DOWNLOADING },
        { kind: "ready" },
      ]);
    }),
  );
});

test("a download past its own bound fails in its words, and leaves nothing", async () => {
  const good = await marked("good");
  const pin = published("0.0.1", good);
  // The registry sends a byte at a time, never stalling, never done in time.
  const sending: NodeJS.Timeout[] = [];
  answers.set(pathOf(pin), (response) => {
    response.writeHead(200, { "content-length": good.bytes.length });
    let at = 0;
    sending.push(
      setInterval(() => {
        if (at < good.bytes.length && !response.destroyed)
          response.write(good.bytes.subarray(at, ++at));
      }, 5),
    );
  });
  const failed = await failing(pin, { fetchMs: 300 });
  for (const each of sending) clearInterval(each);
  expect(failed._tag).toBe("ENGINE_START_FAILED");
  expect(failed.message).toContain("didn't finish within");
  expect(copies()).toEqual([]);
});

test("a download cut off as its process ends leaves no folder behind, and a stale one a crash left goes at the next", async () => {
  const good = await marked("good");
  const pin = published("0.0.1", good);
  const asking = Promise.withResolvers<void>();
  answers.set(pathOf(pin), (response) => {
    response.writeHead(200, { "content-length": good.bytes.length });
    response.write(good.bytes.subarray(0, 100));
    asking.resolve();
  });
  await run(
    Effect.gen(function* () {
      yield* Effect.forkScoped((yield* started(pin)).download(USE, SIGNED_IN));
      yield* Effect.promise(() => asking.promise);
      expect(copies().filter((path) => path.startsWith(".fetching-"))).toHaveLength(1);
    }),
  );
  expect(copies()).toEqual([]);
  // What a crash left an hour ago, and what a fetch under way now writes.
  const stale = join(home, "claude-sdk", `.fetching-${Date.now() - 3_600_000}-crashed`);
  const live = join(home, "claude-sdk", `.fetching-${Date.now()}-running`);
  for (const folder of [stale, live]) mkdirSync(folder, { recursive: true });
  answers.set(pathOf(pin), good.bytes);
  expect(await loading(pin)).toEqual({ mark: "good" });
  expect([existsSync(stale), existsSync(live)]).toEqual([false, true]);
});

test("a package that doesn't load is kept nowhere, says so in words of its own, and a Try again in the same process can load", async () => {
  // It loads only once the test lets it: the same tarball each try.
  const flag = `matterSdkLoads${crypto.randomUUID().replaceAll("-", "")}`;
  const flaky = await pack([
    {
      path: "package/sdk.mjs",
      body: `if (!globalThis.${flag}) throw new Error("not this time");\nexport const query = () => "q";\nexport const getSessionInfo = async () => ({ mark: "loaded" });\n`,
    },
  ]);
  const global = globalThis as Record<string, unknown>;
  const pin = published("0.0.1", flaky);
  const bad = await failing(pin);
  expect(bad.message).toContain("didn't load");
  expect(copies()).toEqual([]);
  const mismatched = await failing({ ...pin, files: "another" });
  expect(bad.message).not.toBe(mismatched.message);
  global[flag] = true;
  expect(await loading(pin)).toEqual({ mark: "loaded" });
  expect(copies()).toContain(join("0.0.1", "package", "sdk.mjs"));
  // A copy in place that doesn't load as this process first meets it goes,
  // and its download is loaded from a folder of its own.
  global[flag] = false;
  const lines: string[] = [];
  expect((await failing(pin, { lines })).message).toContain("didn't load");
  expect(copies()).toEqual([]);
  global[flag] = true;
  expect(await loading(pin)).toEqual({ mark: "loaded" });
  delete global[flag];
});

test("a verified tarball holding a path out of its folder, or a link, unpacks nothing", async () => {
  const sdk = { path: "package/sdk.mjs", body: "export const query = () => {};\n" };
  const tarballs: Record<string, Entry[]> = {
    "a parent folder": [sdk, { path: "package/../escaped.mjs", body: "export {};\n" }],
    "an absolute path": [sdk, { path: join(scratch, "escaped.mjs"), body: "export {};\n" }],
    "outside package/": [sdk, { path: "escaped.mjs", body: "export {};\n" }],
    "a link": [
      sdk,
      {
        path: "package/linked.mjs",
        type: "SymbolicLink",
        linkpath: join(scratch, "escaped.mjs"),
      },
    ],
  };
  for (const [name, entries] of Object.entries(tarballs)) {
    // Its integrity is the one pinned, so only the unpacking stands between.
    const failed = await failing(published("0.0.1", await pack(entries)));
    expect(failed._tag, name).toBe("ENGINE_START_FAILED");
    expect(copies(), name).toEqual([]);
    expect(
      readdirSync(scratch, { recursive: true })
        .map(String)
        .filter((path) => path.includes("escaped") || path.includes("linked")),
      name,
    ).toEqual([]);
  }
});

test("a copy changed on disk, by its bytes alone, is fetched again at the next start, checked against the pinned files", async () => {
  const pin = published("0.0.1", await marked("one"));
  await loading(pin);
  const file = join(home, "claude-sdk", pin.version, "package", "sdk.mjs");
  const before = readFileSync(file);
  // The same names and sizes: one byte of its mark changed.
  const changed = Buffer.from(before);
  changed[changed.indexOf("one")] = "t".charCodeAt(0);
  expect(changed.length).toBe(before.length);
  writeFileSync(file, changed);
  const lines: string[] = [];
  await loading(pin, { lines });
  expect(asked).toEqual([pathOf(pin), pathOf(pin)]);
  expect(readFileSync(file)).toEqual(before);
  // That it didn't verify, and that it was fetched again.
  expect(lines).toHaveLength(2);
});

test("a download whose files differ from the pinned ones by bytes alone is kept nowhere and never loaded, though its tarball verified", async () => {
  // Loaded, it says so: a file beside the test's scratch.
  const ran = join(scratch, "ran");
  const loud = (mark: string) =>
    pack([
      { path: "package/package.json", body: JSON.stringify({ name: CLAUDE_SDK.name }) },
      {
        path: "package/sdk.mjs",
        body: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(ran)}, ${JSON.stringify(mark)});\nexport const query = () => 0;\nexport const getSessionInfo = async () => undefined;\n`,
      },
    ]);
  const served = await loud("one");
  // The pinned files: the same package, one byte of one file changed.
  const pinned = await loud("onf");
  expect(pinned.bytes.length).toBe(served.bytes.length);
  const pin = { ...published("0.0.1", served), files: pinned.files };
  const lines: string[] = [];
  const failed = await failing(pin, { lines });
  expect(failed.message).toBe(
    `What ${new URL(registry).host} sent isn't the download Claude needs, so Matter didn't keep it`,
  );
  expect(lines.join("\n")).toContain(`not the pinned ${pinned.files}`);
  expect(copies()).toEqual([]);
  expect(existsSync(ran)).toBe(false);
});

test("after an update pins another SDK, a copy of the one before never runs: the start waits for the pin, or fails without it", async () => {
  const older = published("0.0.1", await marked("older"));
  await loading(older);
  const newerPacked = await marked("newer");
  const newer = published("0.0.2", newerPacked);
  // With npm out of reach, no copy of another version stands in.
  expect((await failing(newer, { fetch: offline }))._tag).toBe("ENGINE_START_FAILED");
  expect(copies()).toContain(join("0.0.1", "package", "sdk.mjs"));
  // Another fetch's folder on the same home, under way now, is its own to remove.
  const theirs = join(home, "claude-sdk", `.fetching-${Date.now()}-another`);
  mkdirSync(theirs, { recursive: true });
  writeFileSync(join(theirs, "package.tgz"), "");
  const asking = Promise.withResolvers<void>();
  const send = Promise.withResolvers<void>();
  answers.set(pathOf(newer), (response) => {
    asking.resolve();
    void send.promise.then(() =>
      response
        .writeHead(200, { "content-length": newerPacked.bytes.length })
        .end(newerPacked.bytes),
    );
  });
  await run(
    Effect.gen(function* () {
      const loaded = yield* Effect.forkScoped((yield* started(newer)).download(USE, SIGNED_IN));
      yield* Effect.promise(() => asking.promise);
      // Asked of npm and not sent yet, so it can't have answered.
      expect(loaded.pollUnsafe()).toBeUndefined();
      send.resolve();
      const sdk = yield* Fiber.join(loaded);
      expect(yield* Effect.promise(() => sdk.getSessionInfo("", { dir: scratch }))).toEqual({
        mark: "newer",
      });
    }),
  );
  expect(copies().filter((path) => path.startsWith("0.0.1"))).toEqual([]);
  expect(existsSync(join(theirs, "package.tgz"))).toBe(true);
  expect(asked).toEqual([pathOf(older), pathOf(newer)]);
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a copy that can't be written keeps the disk's own refusal, for its words",
  async () => {
    const refusal = await run(
      Effect.gen(function* () {
        const fetching = yield* fetchingFolder(home, Date.now());
        mkdirSync(fetching.files);
        writeFileSync(join(fetching.files, "sdk.mjs"), "");
        chmodSync(fetching.folder, 0o500);
        return yield* Effect.flip(
          placeCopy(home, fetching, { version: "0.0.1", integrity: "sha512-x" }),
        ).pipe(Effect.ensuring(Effect.sync(() => chmodSync(fetching.folder, 0o700))));
      }),
    );
    expect((refusal.cause as NodeJS.ErrnoException).code).toBe("EACCES");
  },
);
