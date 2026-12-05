import { execFileSync } from "node:child_process";
import { chmod, mkdir, readdir, readFile, readlink, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { gzipSync } from "node:zlib";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { Header, Pax } from "tar";
import { describe, expect, test } from "vitest";
import { drained, eachEntry, QuarkTar, unpackQuark } from "../src/installer/quark-files.ts";
import { tempFolder } from "./temp-folder.ts";

/** Files that test Git's tree format: an executable, folders nested and
 * named so Git's order (a folder sorts as its name and "/") differs from a
 * plain one, an empty file, and names beyond ASCII. */
const FILES: Record<string, { text: string; executable?: boolean }> = {
  "quark.json": { text: "{}\n" },
  "run.sh": { text: "#!/bin/sh\necho ran\n", executable: true },
  "empty.txt": { text: "" },
  "lib/index.ts": { text: "export {};\n" },
  "lib.ts": { text: "export const lib = 1;\n" },
  "lib-x.ts": { text: "export const x = 1;\n" },
  "src/deep/nested/a.ts": { text: "export const deep = 1;\n" },
  "café/naïve.md": { text: "Ünïcode\n" },
  "z.txt": { text: "last\n" },
};

/** The files in a Git repository of their own, and Git's ID of their tree. */
async function gitTree(dir: string): Promise<string> {
  const work = join(dir, "work");
  for (const [path, { text, executable }] of Object.entries(FILES)) {
    await mkdir(dirname(join(work, path)), { recursive: true });
    await writeFile(join(work, path), text);
    if (executable) await chmod(join(work, path), 0o755);
  }
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", work, "-c", "core.precomposeunicode=true", ...args], {
      encoding: "utf8",
    }).trim();
  git("init", "-q");
  git("add", "-A");
  return git("write-tree");
}

async function quarkTar(path: string) {
  const tar = await Effect.runPromise(QuarkTar.create(path));
  for (const [name, { text, executable }] of Object.entries(FILES))
    await Effect.runPromise(
      tar.add(name, executable === true, Buffer.byteLength(text), [Buffer.from(text)]),
    );
  await Effect.runPromise(tar.close);
}

/** A tar of the entries given, as any archive may hold them. */
function rawTar(
  entries: { path: string; type?: "File" | "SymbolicLink"; text?: string; size?: number }[],
) {
  const blocks = entries.flatMap(({ path, type = "File", text = "", size }) => {
    const data = Buffer.from(text);
    const header = new Header({
      path,
      type,
      mode: 0o644,
      size: type === "File" ? (size ?? data.length) : 0,
      mtime: new Date(0),
      ...(type === "SymbolicLink" ? { linkpath: "/etc/hosts" } : {}),
    });
    header.encode();
    return type === "File"
      ? [header.block as Buffer, data, Buffer.alloc((512 - (data.length % 512)) % 512)]
      : [header.block as Buffer];
  });
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

describe("a quark's files", () => {
  test.skipIf(process.platform === "win32")(
    "unpack to the tree Git makes of them, with each file's bytes and executable bit",
    async () => {
      const dir = await tempFolder("quark-tar");
      const expected = await gitTree(dir);
      await quarkTar(join(dir, "files.tar"));
      const folder = join(dir, "quark");
      expect(await Effect.runPromise(unpackQuark(join(dir, "files.tar"), folder, "sha1"))).toBe(
        expected,
      );
      for (const [path, { text }] of Object.entries(FILES))
        expect(await readFile(join(folder, path), "utf8")).toBe(text);
      expect((await stat(join(folder, "run.sh"))).mode & 0o111).not.toBe(0);
      expect((await stat(join(folder, "lib.ts"))).mode & 0o111).toBe(0);
    },
  );

  test("an empty quark is Git's empty tree", async () => {
    const dir = await tempFolder("quark-tar-empty");
    const tar = await Effect.runPromise(QuarkTar.create(join(dir, "files.tar")));
    await Effect.runPromise(tar.close);
    expect(
      await Effect.runPromise(unpackQuark(join(dir, "files.tar"), join(dir, "quark"), "sha1")),
    ).toBe("4b825dc642cb6eb9a060e54bf8d69288fbee4904");
  });

  test.each([
    ["a path out of its folder", [{ path: "../outside.txt", text: "x" }], "QUARK_CONTENT_REFUSED"],
    ["a planted .git folder", [{ path: ".GIT/config", text: "x" }], "QUARK_CONTENT_REFUSED"],
    [
      "names that differ only by case",
      [
        { path: "Notes.md", text: "one" },
        { path: "notes.md", text: "two" },
      ],
      "QUARK_CONTENT_REFUSED",
    ],
    ["a link", [{ path: "hosts", type: "SymbolicLink" as const }], "QUARK_NOT_SELF_CONTAINED"],
    // Refused from its header, before any of its bytes are read.
    ["an entry past the limit", [{ path: "big.bin", size: 300 * 1024 * 1024 }], "QUARK_TOO_LARGE"],
  ])("refuse %s, and write nothing outside the folder", async (_, entries, code) => {
    const dir = await tempFolder("quark-tar-refused");
    await writeFile(join(dir, "files.tar"), rawTar(entries));
    const folder = join(dir, "quark", "inner");
    await expect(
      Effect.runPromise(unpackQuark(join(dir, "files.tar"), folder, "sha1")),
    ).rejects.toMatchObject({
      code,
    });
    expect(await readdir(dir)).toEqual(["files.tar", "quark"]);
    expect(await readdir(join(dir, "quark"))).toEqual(["inner"]);
  });

  test.skipIf(process.platform !== "linux")(
    "a tar cut short mid-file leaves no file open in the folder its caller deletes",
    async () => {
      const dir = await tempFolder("quark-tar-cut");
      // A file announced as 8 KB, of which the tar holds the first 1 KB.
      const whole = rawTar([{ path: "big.bin", text: "x".repeat(8192) }]);
      await writeFile(join(dir, "files.tar"), whole.subarray(0, 512 + 1024));
      const folder = join(dir, "quark");
      await expect(
        Effect.runPromise(unpackQuark(join(dir, "files.tar"), folder, "sha1")),
      ).rejects.toThrow();
      const open = await Promise.all(
        (await readdir("/proc/self/fd")).map((fd) =>
          readlink(join("/proc/self/fd", fd)).catch(() => ""),
        ),
      );
      expect(open.filter((path) => path.startsWith(dir))).toEqual([]);
    },
  );

  test("a quark tar refuses a path it would refuse to unpack, as it is added", async () => {
    const dir = await tempFolder("quark-tar-add");
    const tar = await Effect.runPromise(QuarkTar.create(join(dir, "files.tar")));
    await expect(
      Effect.runPromise(tar.add("a/../../b", false, 1, [Buffer.from("x")])),
    ).rejects.toMatchObject({
      code: "QUARK_CONTENT_REFUSED",
    });
    await Effect.runPromise(tar.abandon);
  });
});

describe("reading a tar", () => {
  const limits = { entries: 100, bytes: 1024 * 1024, deadlineMs: 10_000 };
  const read = (
    tar: Buffer,
    more: Partial<typeof limits> & { gzip?: boolean; fileBytes?: number } = {},
  ) => eachEntry(Readable.from([tar]), () => Effect.void, { ...limits, ...more });

  it.effect("bounds what it uncompresses, metadata and padding included", () =>
    Effect.gen(function* () {
      const tar = rawTar([{ path: "a.txt", text: "x".repeat(4096) }]);
      expect(yield* read(gzipSync(tar), { gzip: true })).toBeUndefined();
      expect(
        yield* read(gzipSync(tar), { gzip: true, bytes: 2048, fileBytes: 1024 * 1024 }).pipe(
          Effect.flip,
        ),
      ).toMatchObject({ code: "QUARK_TOO_LARGE" });
    }),
  );

  it.effect("reads a gzip to its end: one cut short, or padded past its bound, is refused", () =>
    Effect.gen(function* () {
      const tar = rawTar([{ path: "a.txt", text: "x" }]);
      const zipped = gzipSync(tar);
      // Without its trailer: the tar inside is whole, the gzip isn't.
      expect(
        yield* read(zipped.subarray(0, zipped.length - 8), { gzip: true }).pipe(Effect.flip),
      ).toMatchObject({ _tag: "DISK_FAILED" });
      const padded = gzipSync(Buffer.concat([tar, Buffer.alloc(64 * 1024)]));
      expect(yield* read(padded, { gzip: true, bytes: 8192 }).pipe(Effect.flip)).toMatchObject({
        code: "QUARK_TOO_LARGE",
      });
    }),
  );

  it.effect("refuses a metadata record past its bound", () =>
    Effect.gen(function* () {
      const pax = new Pax({ comment: "c".repeat(100 * 1024) }).encode();
      const tar = Buffer.concat([pax, rawTar([{ path: "a.txt", text: "x" }])]);
      expect(yield* read(tar).pipe(Effect.flip)).toMatchObject({ code: "QUARK_TOO_LARGE" });
    }),
  );

  it.effect("ends at its deadline", () =>
    Effect.gen(function* () {
      const reading = Deferred.makeUnsafe<void>();
      const never = new Readable({
        read() {
          Deferred.doneUnsafe(reading, Exit.void);
        },
      });
      const work = yield* eachEntry(never, () => Effect.void, { ...limits, deadlineMs: 20 }).pipe(
        Effect.exit,
        Effect.forkScoped,
      );
      yield* Deferred.await(reading);
      yield* TestClock.adjust(20);
      expect(yield* Fiber.join(work)).toMatchObject({
        _tag: "Failure",
        cause: { reasons: [{ error: { code: "QUARK_READ_TIMEOUT" } }] },
      });
    }),
  );

  it.effect("a cancelled read answers only once the visit under way has ended", () =>
    Effect.gen(function* () {
      const visiting = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const order: string[] = [];
      const work = yield* eachEntry(
        Readable.from([rawTar([{ path: "a.txt", text: "x" }])]),
        () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(visiting, undefined);
            yield* Deferred.await(release);
            order.push("the visit ended");
          }).pipe(Effect.uninterruptible),
        limits,
      ).pipe(
        Effect.onExit(() =>
          Effect.sync(() => {
            order.push("the read answered");
          }),
        ),
        Effect.forkScoped,
      );
      yield* Deferred.await(visiting);
      const stopping = yield* Fiber.interrupt(work).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      expect(order).toEqual([]);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(stopping);
      expect(Exit.hasInterrupts(yield* Fiber.await(work))).toBe(true);
      expect(order).toEqual(["the visit ended", "the read answered"]);
    }),
  );

  it.effect(
    "a cancelled read ends what a visit is reading of a file, rather than leaving it waiting",
    () =>
      Effect.gen(function* () {
        const reading = yield* Deferred.make<void>();
        const order: string[] = [];
        const whole = rawTar([{ path: "big.bin", text: "x".repeat(8192) }]);
        let sent = false;
        const stalled = new Readable({
          read() {
            if (!sent) this.push(whole.subarray(0, 512 + 1024));
            sent = true;
          },
        });
        const work = yield* eachEntry(
          stalled,
          (entry) =>
            entry.content.pipe(
              Stream.runForEach(() => Deferred.succeed(reading, undefined)),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  order.push("the visit was told why");
                }),
              ),
            ),
          limits,
        ).pipe(
          Effect.onExit(() =>
            Effect.sync(() => {
              order.push("the read answered");
            }),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(reading);
        yield* Fiber.interrupt(work);
        expect(Exit.hasInterrupts(yield* Fiber.await(work))).toBe(true);
        expect(order).toEqual(["the visit was told why", "the read answered"]);
        expect(stalled.destroyed).toBe(true);
      }),
  );
});

describe("waiting for a file to drain", () => {
  it.effect("rejects as the file fails, as a full disk makes it, rather than waiting forever", () =>
    Effect.gen(function* () {
      let failWrite: (error?: Error | null) => void = () => {};
      const full = new Writable({
        highWaterMark: 1,
        write(_chunk, _encoding, done) {
          failWrite = done;
        },
      });
      full.on("error", () => {});
      expect(full.write(Buffer.from("xx"))).toBe(false);
      const waiting = yield* drained(full).pipe(
        Effect.flip,
        Effect.forkScoped({ startImmediately: true }),
      );
      failWrite(Object.assign(new Error("No space left"), { code: "ENOSPC" }));
      expect(yield* Fiber.join(waiting)).toMatchObject({ cause: { code: "ENOSPC" } });
      expect(yield* drained(full).pipe(Effect.flip)).toMatchObject({ cause: { code: "ENOSPC" } });
    }),
  );
});
