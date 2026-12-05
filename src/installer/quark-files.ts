import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type Readable, Transform, type Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Header, type ParseEvent, Parser, Pax } from "tar";
import { diskFull, type QuarkDiskFull } from "../home/file.ts";
import { type Coded, isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import { problemText } from "../sdk/errors.ts";
import { removeTree } from "../sdk/files.ts";
import { tryPromiseToEnd } from "../settled-promise.ts";
import { DiskFailed, diskFailed } from "./failures.ts";

// Between fetching a quark and building it, Matter holds its files as one
// uncompressed tar of its folder, whatever brought them (Git's objects, or an
// archive from Matter's site): a file's executable bit travels in it on every
// system, Windows included, where a folder on disk has none. Unpacking it
// checks every path and computes the files' Git tree, so what installs is
// what Git names, and what Matter keeps to build again is checked when read.

/** The most Matter takes of one quark's files. */
export const QUARK_FILES_LIMITS = {
  /** All of them together, and so any one of them. */
  bytes: 256 * 1024 * 1024,
  files: 50_000,
} as const;

/** A tar's entry as `eachEntry` hands it over: only a file has content. */
export interface TarEntry {
  /** As the tar names it, `/`-separated. */
  path: string;
  kind: "file" | "folder" | "link" | "other";
  executable: boolean;
  size: number;
  /** The file's bytes, read once; what isn't read is skipped. */
  content: Stream.Stream<Buffer, DiskFailed>;
}

const KINDS: Record<string, TarEntry["kind"]> = {
  File: "file",
  OldFile: "file",
  ContiguousFile: "file",
  Directory: "folder",
  SymbolicLink: "link",
  Link: "link",
};

/** Every way Matter refuses a quark's files, or reading them fails. */
export type QuarkFilesFailure =
  | Coded<
      | "QUARK_TOO_LARGE"
      | "QUARK_CONTENT_REFUSED"
      | "QUARK_NOT_SELF_CONTAINED"
      | "QUARK_READ_TIMEOUT"
      | "QUARK_FILES_UNREADABLE"
    >
  | QuarkDiskFull;
const QUARK_FILES_CODES: ReadonlySet<string> = new Set([
  "QUARK_TOO_LARGE",
  "QUARK_CONTENT_REFUSED",
  "QUARK_NOT_SELF_CONTAINED",
  "QUARK_READ_TIMEOUT",
  "QUARK_FILES_UNREADABLE",
  "QUARK_DISK_FULL",
]);
/** Whether a failure is one of `QuarkFilesFailure`'s, as the tar's own
 * readers and writers raise them. */
const isQuarkFilesFailure = (error: unknown): error is QuarkFilesFailure =>
  isCodedFailure(error) && QUARK_FILES_CODES.has(error.code);

/** `exceeded`: which limit it is past, as a sentence. */
class QuarkTooLarge extends matterFailure<QuarkTooLarge>()("QUARK_TOO_LARGE", {
  fields: { exceeded: Schema.String },
  unsent: ["exceeded"],
  message: "The quark is too large for Matter",
  agentGuidance: ({ exceeded }) =>
    `${exceeded}; Matter takes at most ${QUARK_FILES_LIMITS.bytes / 1024 / 1024} MB and ${QUARK_FILES_LIMITS.files} files of one quark.`,
}) {}
const tooLarge = (exceeded: string) => new QuarkTooLarge({ exceeded });

class QuarkReadTimeout extends matterFailure<QuarkReadTimeout>()("QUARK_READ_TIMEOUT", {
  message: "Reading the quark's files took too long",
  guidance: "Try again.",
}) {}

/** How long unpacking one quark's files may take. */
const QUARK_READ_MS = 120_000;

/** The most one metadata record (a PAX header, a GNU long name) may be. */
const META_BYTES = 64 * 1024;

/** How much of a tar `eachEntry` reads: its entries, every byte of it
 * uncompressed (headers, metadata and padding too), and how long it may take. */
export interface TarLimits {
  entries: number;
  bytes: number;
  /** What its files may hold together, as their headers say; `bytes` when absent. */
  fileBytes?: number;
  deadlineMs: number;
}

/** Resolves once `stream` drains; rejects with what it failed with, or as
 * it closes undrained, as a full disk leaves it. */
export const drained = (stream: Writable): Effect.Effect<void, DiskFailed> =>
  Effect.callback((resume) => {
    if (stream.errored) return resume(Effect.fail(diskFailed(stream.errored)));
    if (stream.destroyed)
      return resume(Effect.fail(diskFailed(new Error("The file closed before it was written"))));
    const cleanup = () => {
      stream.off("drain", onDrain);
      stream.off("error", onError);
      stream.off("close", onClose);
    };
    const onDrain = () => {
      cleanup();
      resume(Effect.void);
    };
    const onError = (error: unknown) => {
      cleanup();
      resume(Effect.fail(diskFailed(error)));
    };
    const onClose = () =>
      onError(stream.errored ?? new Error("The file closed before it was written"));
    stream.once("drain", onDrain);
    stream.once("error", onError);
    stream.once("close", onClose);
    return Effect.sync(cleanup);
  });

/** The entries that only describe the next one (a PAX header, a GNU long
 * name), which tar reads whole before the entry they describe. */
const META_TYPES: ReadonlySet<string> = new Set([
  "ExtendedHeader",
  "OldExtendedHeader",
  "GlobalExtendedHeader",
  "NextFileHasLongPath",
  "NextFileHasLongLinkpath",
]);

/** What tar's parser throws: its code, and the header it stopped at. */
type TarFailure = Error & { tarCode?: string; header?: Header };

/** Reads each entry in turn. A failed read interrupts the current visit and
 * waits for its finalizers before the caller can delete what it wrote.
 * Matter inflates and counts what it reads itself; tar's parser only reads
 * the tar, pulled as the visits ask for more, and inflates nothing. */
export const eachEntry = <E = never, R = never>(
  input: Readable,
  visit: (entry: TarEntry) => Effect.Effect<void, E, R>,
  limits: TarLimits & { gzip?: boolean },
): Effect.Effect<void, E | QuarkFilesFailure | DiskFailed, R> =>
  Effect.scoped(
    Effect.gen(function* () {
      const failure = yield* Deferred.make<never, QuarkFilesFailure | DiskFailed>();
      const parser = new Parser({ strict: true, maxMetaEntrySize: META_BYTES });
      const streams: Readable[] = [input];
      let entries = 0;
      let declared = 0;
      let ended = false;
      const asFailure = (error: unknown) =>
        isQuarkFilesFailure(error) ? error : diskFailed(error);
      const fail = (error: unknown) => {
        Deferred.doneUnsafe(failure, Exit.fail(asFailure(error)));
        for (const stream of streams) stream.destroy();
      };
      /** Ends the read with `error`, or with what failed it first: the race
       * below answers, and interrupts the visit under way. */
      const failed = (error: unknown) =>
        Effect.suspend(() => {
          fail(error);
          return Effect.never;
        });
      let bytes = 0;
      const counted = new Transform({
        transform(chunk: Buffer, _, next) {
          bytes += chunk.length;
          if (bytes > limits.bytes) next(tooLarge(`It is past ${limits.bytes} bytes`));
          else next(null, chunk);
        },
      });
      if (limits.gzip) streams.push(createGunzip());
      streams.push(counted);
      for (const stream of streams) stream.on("error", fail);
      // Source and visitors belong to this read. Closing the read interrupts the
      // active visitor first; its file closes before this scope is released.
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const stream of streams) stream.destroy();
        }),
      );
      let flowing: Readable = input;
      for (const stream of streams.slice(1)) flowing = flowing.pipe(stream as Transform);
      const chunks = flowing[Symbol.asyncIterator]();
      // The parser's next chunk of the tar, or that it has all of it.
      const fill = Effect.tryPromise({ try: () => chunks.next(), catch: asFailure }).pipe(
        Effect.matchEffect({
          onFailure: failed,
          onSuccess: (next) =>
            Effect.sync(() => {
              if (next.done) {
                ended = true;
                parser.end();
              } else parser.push(next.value);
            }),
        }),
      );
      /** The rest of what is read after the tar's end, read to its own end
       * and dropped: a gzip cut short or bytes past the limit still refuse it. */
      const rest: Effect.Effect<void> = Effect.suspend(() =>
        Effect.tryPromise({ try: () => chunks.next(), catch: asFailure }).pipe(
          Effect.matchEffect({
            onFailure: failed,
            onSuccess: (next) => (next.done ? Effect.void : rest),
          }),
        ),
      );
      /** The parser's next event, reading more of the tar as it needs. */
      const nextEvent: Effect.Effect<ParseEvent> = Effect.suspend(() => {
        let event: ParseEvent | undefined;
        try {
          event = parser.next();
        } catch (error) {
          const { tarCode, header } = error as TarFailure;
          // A tar of none but its end blocks is an empty one; less than a
          // block is no tar.
          if (tarCode === "TAR_BAD_ARCHIVE" && entries === 0 && !header && parser.offset > 0)
            return nextEvent;
          return failed(
            tarCode === "TAR_BAD_ARCHIVE" && META_TYPES.has(header?.type ?? "")
              ? tooLarge(`A metadata record in it is past ${META_BYTES} bytes`)
              : error,
          );
        }
        if (event) return Effect.succeed(event);
        return ended ? Effect.succeed({ type: "end" } as const) : Effect.andThen(fill, nextEvent);
      });
      /** The current entry's bytes, up to its end; what a visit leaves unread
       * the next entry's read skips. */
      const content = Stream.unfold(undefined, () =>
        Effect.map(nextEvent, (event) =>
          event.type === "body"
            ? ([
                Buffer.from(event.data.buffer, event.data.byteOffset, event.data.length),
                undefined,
              ] as const)
            : undefined,
        ),
      );
      const visits = Effect.gen(function* () {
        for (;;) {
          const event = yield* nextEvent;
          if (event.type === "end") return yield* rest;
          if (event.type !== "entry") continue;
          const { entry } = event;
          // One of a kind tar doesn't know, whose bytes it skips, refuses the tar.
          if (entry.ignore)
            return yield* failed(tooLarge(`A metadata record in it is past ${META_BYTES} bytes`));
          entries += 1;
          declared += entry.size;
          if (entries > limits.entries || declared > (limits.fileBytes ?? limits.bytes))
            return yield* failed(
              tooLarge(
                `It holds more than ${limits.entries} entries or ${limits.fileBytes ?? limits.bytes} bytes of files`,
              ),
            );
          yield* visit({
            path: entry.path,
            kind: KINDS[entry.type] ?? "other",
            executable: ((entry.mode ?? 0) & 0o100) !== 0,
            size: entry.size,
            content,
          });
        }
      });
      yield* Effect.raceFirst(visits, Deferred.await(failure)).pipe(
        Effect.timeoutOrElse({
          duration: limits.deadlineMs,
          orElse: () => Effect.fail(new QuarkReadTimeout()),
        }),
      );
    }),
  );

/** What some system reads as more than a name: a backslash or a colon
 * (Windows' separators, drives and streams), or a control character. */
const unsafeName = (name: string) => /[\\:]/.test(name) || [...name].some((each) => each < " ");
/** Characters macOS ignores when it compares names. */
const IGNORED_BY_HFS = /[‌-‏‪-‮⁪-⁯﻿]/g;

/** Whether a quark's path is one Matter writes: plain names under its folder
 * on every system, none of them a Git folder however a filesystem spells it
 * (`.GIT`, `.git.`, `git~1`), since its config would run a command for
 * whoever runs git there. */
export function writablePath(path: string): boolean {
  return path.split("/").every((name) => {
    if (name === "" || name === "." || name === ".." || unsafeName(name)) return false;
    const folded = name
      .replace(IGNORED_BY_HFS, "")
      .replace(/[. ]+$/, "")
      .toLowerCase();
    return folded !== ".git" && folded !== "git~1";
  });
}

class QuarkContentRefused extends matterFailure<QuarkContentRefused>()("QUARK_CONTENT_REFUSED", {
  fields: { report: Schema.String },
  message: "The quark holds files Matter won't save to disk",
  guidance: "Ask whoever publishes it to remove those files.",
}) {}
const refused = (report: string) => new QuarkContentRefused({ report });

/** A link or a submodule among a quark's files. */
class NotPlainFile extends matterFailure<NotPlainFile>()("QUARK_NOT_SELF_CONTAINED", {
  fields: { path: Schema.String, kind: Schema.Literals(["link", "submodule"]) },
  message: "The quark uses linked files.",
  guidance: "Ask your agent to check the quark's files.",
  agentGuidance: ({ path, kind }) =>
    `Keep only plain files in the quark's folder, then publish it again.\n${path} is a ${kind}, which could reach outside the quark's folder`,
}) {}

/** A quark's paths as they are added, each refused unless `writablePath`
 * takes it, and refused when it differs from another only by case or Unicode
 * form: on macOS and Windows those are one file, the last written over the
 * others, so a quark is the same files on every system. Every folder on the
 * way is a name too. */
function quarkPaths() {
  const seen = new Map<string, string>();
  return (path: string) => {
    if (!writablePath(path))
      throw refused(
        `${JSON.stringify(path)} is a Git folder or a name that could reach outside the quark's folder`,
      );
    const names = path.split("/");
    for (let end = 1; end <= names.length; end++) {
      const prefix = names.slice(0, end).join("/");
      const folded = prefix.normalize("NFC").toLowerCase();
      const before = seen.get(folded);
      if (before === undefined) seen.set(folded, prefix);
      else if (before !== prefix || end === names.length)
        throw refused(`${JSON.stringify(path)} differs from another file's name only by case`);
    }
  };
}

/** Why what isn't a plain file is refused, none for a file: a link or a
 * submodule could reach outside the quark's folder. */
export function notPlainFile(
  path: string,
  kind: "file" | "link" | "submodule" | "other",
): QuarkFilesFailure | undefined {
  if (kind === "file") return undefined;
  if (kind === "other") return refused(`${JSON.stringify(path)} is neither a file nor a folder`);
  return new NotPlainFile({ path, kind });
}

const BLOCK = 512;

/** Writes a quark's files as one tar, in the order added: each a plain file,
 * under a path checked as `quarkPaths` does, its executable bit its only mode. */
export interface QuarkTar {
  readonly add: <E = never, R = never>(
    path: string,
    executable: boolean,
    size: number,
    content: Stream.Stream<Buffer, E, R> | Iterable<Buffer>,
  ) => Effect.Effect<void, QuarkFilesFailure | E, R>;
  readonly close: Effect.Effect<void, QuarkFilesFailure>;
  readonly abandon: Effect.Effect<void>;
}

export const QuarkTar = {
  create: Effect.fn("QuarkTar.create")(function* (path: string) {
    const out = createWriteStream(path, { flags: "wx", mode: 0o600 });
    yield* Effect.callback<void, QuarkFilesFailure>((resume) => {
      out.once("open", () => resume(Effect.void));
      out.once("error", (error) => resume(Effect.fail(tarFailure(error))));
    }).pipe(Effect.uninterruptible);
    // A failure between writes is held for the next, never left unheard.
    out.on("error", () => {});
    const paths = quarkPaths();
    const sizeSoFar = yield* Ref.make({ files: 0, bytes: 0 });
    const write = (chunk: Uint8Array) =>
      Effect.suspend(() => {
        if (out.errored) return Effect.fail(tarFailure(out.errored));
        return out.write(chunk)
          ? Effect.void
          : drained(out).pipe(Effect.mapError(({ cause }) => tarFailure(cause)));
      });
    const tar: QuarkTar = {
      add: (path, executable, size, content) =>
        Effect.gen(function* () {
          yield* Effect.try({ try: () => paths(path), catch: tarFailure });
          const total = yield* Ref.updateAndGet(sizeSoFar, (before) => ({
            files: before.files + 1,
            bytes: before.bytes + size,
          }));
          if (total.files > QUARK_FILES_LIMITS.files || total.bytes > QUARK_FILES_LIMITS.bytes)
            return yield* tooLarge(`${path} is past what one quark may hold`);
          const header = new Header({
            path,
            mode: executable ? 0o755 : 0o644,
            size,
            type: "File",
            mtime: new Date(0),
            uid: 0,
            gid: 0,
          });
          header.encode();
          if (header.needPax) yield* write(new Pax({ path, mtime: new Date(0) }).encode());
          yield* write(header.block as Uint8Array);
          let written = 0;
          const chunks = Stream.isStream(content) ? content : Stream.fromIterable(content);
          yield* chunks.pipe(
            Stream.runForEachWhile((chunk) => {
              written += chunk.length;
              return written > size ? Effect.succeed(false) : write(chunk).pipe(Effect.as(true));
            }),
          );
          if (written !== size)
            return yield* Effect.fail(
              tarFailure(new Error(`${path} was ${written} bytes where ${size} were announced`)),
            );
          yield* write(Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK));
        }),
      close: Effect.suspend(() => {
        out.end(Buffer.alloc(BLOCK * 2));
        return tryPromiseToEnd({ try: () => finished(out), catch: tarFailure });
      }),
      abandon: Effect.suspend(() => {
        out.destroy();
        return Effect.tryPromise({
          try: () => finished(out),
          catch: tarFailure,
        }).pipe(Effect.ignore);
      }),
    };
    return tar;
  }),
};

/** Git's object format a tree's ID is in: SHA-1's 40 hex digits, or SHA-256's 64. */
const objectFormat = (tree: string): "sha1" | "sha256" => (tree.length === 64 ? "sha256" : "sha1");

type Node =
  | { mode: "100644" | "100755"; id: Buffer }
  | { mode: "40000"; children: Map<string, Node> };

/** Git's ID of a tree of files, each by its path, executable bit and blob ID,
 * as `git write-tree` makes it: a folder is the tree of its entries, sorted
 * as Git sorts them, by their names' bytes with a folder's ending in `/`. */
function treeId(
  files: readonly { path: string; executable: boolean; blob: Buffer }[],
  format: "sha1" | "sha256",
): string {
  const root: Map<string, Node> = new Map();
  for (const file of files) {
    const names = file.path.split("/");
    let folder = root;
    for (const name of names.slice(0, -1)) {
      let next = folder.get(name);
      if (!next) {
        next = { mode: "40000", children: new Map() };
        folder.set(name, next);
      }
      if (!("children" in next)) throw new Error(`${file.path} is under a file`);
      folder = next.children;
    }
    folder.set(names.at(-1) as string, {
      mode: file.executable ? "100755" : "100644",
      id: file.blob,
    });
  }
  const hash = (children: Map<string, Node>): Buffer => {
    const sorted = [...children].sort(([a, first], [b, second]) =>
      Buffer.compare(
        Buffer.from("children" in first ? `${a}/` : a),
        Buffer.from("children" in second ? `${b}/` : b),
      ),
    );
    const body = Buffer.concat(
      sorted.flatMap(([name, node]) => [
        Buffer.from(`${node.mode} ${name}\0`),
        "children" in node ? hash(node.children) : node.id,
      ]),
    );
    return createHash(format).update(`tree ${body.length}\0`).update(body).digest();
  };
  return hash(root).toString("hex");
}

/**
 * Unpacks a quark's tar, as `QuarkTar` writes it, into `folder`, which it
 * makes, and answers Git's ID of the files, in `format`. Every path is checked
 * before its file is written, and nothing but plain files is taken; a caller
 * deletes `folder` when this fails, or when the ID isn't the one it expects.
 */
export const unpackQuark = Effect.fn("unpackQuark")(function* (
  tar: string,
  folder: string,
  format: "sha1" | "sha256",
) {
  const paths = quarkPaths();
  const files: { path: string; executable: boolean; blob: Buffer }[] = [];
  yield* tryPromiseToEnd({ try: () => mkdir(folder, { recursive: true }), catch: tarFailure });
  yield* eachEntry(
    createReadStream(tar),
    (entry) =>
      Effect.gen(function* () {
        if (entry.kind === "folder") return;
        const notPlain = notPlainFile(entry.path, entry.kind);
        if (notPlain) return yield* Effect.fail(notPlain);
        yield* Effect.try({ try: () => paths(entry.path), catch: tarFailure });
        const target = resolve(folder, entry.path);
        const inside = relative(folder, target);
        if (isAbsolute(inside) || inside === ".." || inside.startsWith(`..${sep}`))
          // A path string, which stringify can't refuse.
          // @effect-diagnostics-next-line globalJsonInEffect:off
          return yield* refused(`${JSON.stringify(entry.path)} reaches outside the quark's folder`);
        yield* tryPromiseToEnd({
          try: () => mkdir(dirname(target), { recursive: true }),
          catch: tarFailure,
        });
        const blob = createHash(format).update(`blob ${entry.size}\0`);
        yield* Effect.acquireUseRelease(
          Effect.sync(() => {
            const out = createWriteStream(target, {
              flags: "wx",
              mode: entry.executable ? 0o755 : 0o644,
            });
            out.on("error", () => {});
            return out;
          }),
          (out) =>
            Effect.gen(function* () {
              yield* entry.content.pipe(
                Stream.runForEach((chunk) =>
                  Effect.suspend(() => {
                    blob.update(chunk);
                    if (out.errored) return Effect.fail(diskFailed(out.errored));
                    return out.write(chunk) ? Effect.void : drained(out);
                  }),
                ),
              );
              out.end();
              yield* tryPromiseToEnd({ try: () => finished(out), catch: tarFailure });
            }),
          (out, exit) =>
            Exit.isSuccess(exit)
              ? Effect.void
              : Effect.suspend(() => {
                  out.destroy();
                  return Effect.tryPromise({
                    try: () => finished(out),
                    catch: tarFailure,
                  }).pipe(Effect.ignore);
                }),
        );
        files.push({ path: entry.path, executable: entry.executable, blob: blob.digest() });
      }),
    {
      entries: QUARK_FILES_LIMITS.files,
      fileBytes: QUARK_FILES_LIMITS.bytes,
      bytes: QUARK_FILES_LIMITS.bytes + (QUARK_FILES_LIMITS.files + 1) * 4 * 512,
      deadlineMs: QUARK_READ_MS,
    },
  ).pipe(
    Effect.mapError((error) => (error instanceof DiskFailed ? tarFailure(error.cause) : error)),
  );
  return treeId(files, format);
});

/** A quark's files held to read and build: `folder`, written out, and
 * `files`, their tar, which nothing writes to once held: what installs is
 * written out again from it, and what Matter keeps is it. `tree` is Git's ID
 * of them. They live as long as the scope that held them. */
export interface FetchedQuark {
  folder: string;
  tree: string;
  files: string;
}

/** A quark's files that couldn't be read or written but for a full disk
 * (damaged, a disk that failed), with what was said as its report. */
class QuarkFilesUnreadable extends matterFailure<QuarkFilesUnreadable>()("QUARK_FILES_UNREADABLE", {
  fields: { report: Schema.String },
  message: "Matter couldn't read the quark's files",
  guidance: "Try again.",
}) {}
export const filesUnreadable = (error: unknown) =>
  new QuarkFilesUnreadable({ report: problemText(error) });

/** A native tar read or write's refusal, in the words it had before. */
const tarFailure = (error: unknown): QuarkFilesFailure =>
  isQuarkFilesFailure(error) ? error : (diskFull(error) ?? filesUnreadable(error));

const unpacked = (files: string, folder: string, tree: string) =>
  unpackQuark(files, folder, objectFormat(tree));

/** Holds a quark's files in `root`, a folder of the caller's scope: `pack`
 * writes their tar, which is unpacked beside it and must be Git's `tree`,
 * else `mismatch` refuses them. */
export const fetchedQuark = <E, R, M>(
  root: string,
  tree: string,
  pack: (tar: QuarkTar) => Effect.Effect<void, E, R>,
  options: { mismatch: (found: string) => Effect.Effect<never, M> },
): Effect.Effect<FetchedQuark, E | M | QuarkFilesFailure, R> =>
  Effect.gen(function* () {
    yield* Effect.promise(() => mkdir(root, { recursive: true }));
    const files = join(root, "files.tar");
    yield* Effect.acquireUseRelease(
      QuarkTar.create(files),
      (tar) => Effect.andThen(pack(tar), tar.close),
      // Closed already when it was written whole; a failed one is abandoned.
      (tar, exit) => (Exit.isSuccess(exit) ? Effect.void : tar.abandon),
    );
    const folder = join(root, "quark");
    const found = yield* unpacked(files, folder, tree);
    if (found !== tree) return yield* options.mismatch(found);
    return { folder, tree, files };
  });

/** The folder `temporary` makes its folders in: the system's temporary
 * folder, unless the caller names one of Matter's that its start empties,
 * where a crash leaves nothing for good. */
export const CopiesFolder = Context.Reference<string | undefined>("@matter/CopiesFolder", {
  defaultValue: () => undefined,
});

/** A temporary folder of Matter's for one quark's files, in the caller's
 * scope: it goes as that scope closes, however it closes. */
export const temporary = Effect.acquireRelease(
  Effect.gen(function* () {
    const parent = (yield* CopiesFolder) ?? tmpdir();
    yield* Effect.promise(() => mkdir(parent, { recursive: true }));
    const root = yield* Effect.promise(() => realpath(parent));
    return yield* Effect.promise(() => mkdtemp(join(root, "matter-source-")));
  }),
  (root) => removeTree(root).pipe(Effect.catch(({ cause }) => Effect.die(cause))),
);

/** The files a held tar holds, written out again in a temporary folder of
 * the caller's scope; the tar stays. They must be Git's `tree`, else
 * `mismatch` refuses them. */
export const writtenOut = <M>(
  files: string,
  tree: string,
  mismatch: (found: string) => Effect.Effect<never, M>,
) =>
  Effect.gen(function* () {
    const root = yield* temporary;
    const folder = join(root, "quark");
    const found = yield* unpacked(files, folder, tree);
    if (found !== tree) return yield* mismatch(found);
    return { folder, tree, files } satisfies FetchedQuark;
  });
