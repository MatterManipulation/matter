import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, rm, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";
import { issuesText, problemText } from "../sdk/errors.ts";
import { FileError, inUse, missingFile, replace, syncFolder } from "../sdk/files.ts";
import { STRICT } from "./file.ts";
import {
  FIRST_PUBLIC_HOME_FORMAT,
  MISSING_BACKUP_MESSAGE,
  missingBackupGuidance,
} from "./home-format.ts";
import { backupsFolder, type Migrating, migratingFile, snapshotThere } from "./migrating.ts";
import { processRecords } from "./processes.ts";

// Frozen from the first public release: the Alpha's v1 restorer puts back
// whatever a newer version's migration changed inside the roots its snapshot
// holds, on a full disk, from a snapshot it never consumes, as many times as
// it is interrupted. Changing this format later means adding a v2 beside it;
// v1 stays as shipped for installs that fall back to the Alpha.

/** The only inventory version this restorer reads. Any other refuses. */
export const RESTORE_VERSION = 1 as const;
/** The inventory file inside `<home>/backups/<snapshot>/`. */
export const RESTORE_FILE = "restore.json";
/** The flat content-addressed payload folder inside `<home>/backups/<snapshot>/`. */
export const BLOBS_FOLDER = "blobs";

/** Top-level names in a home that are never a migration root (nor an ancestor
 * of one), checked after case-folding and NFC on every platform. */
export const RESERVED_ROOTS = [
  "home.json",
  "migrating.json",
  "home.lock",
  "backups",
  "app",
  "processes.json",
  "logs",
  "electron",
  // Its own compile cache is written there while the restoring server runs.
  "cache",
] as const;

/** A restore of the home from a failed migration's snapshot could not run or
 * failed: names both the home and the snapshot path, never guesses. */
export class HomeRestoreFailed extends matterFailure<HomeRestoreFailed>()("HOME_RESTORE_FAILED", {
  fields: {
    home: Schema.String,
    snapshot: Schema.String,
    why: Schema.String,
    missing: Schema.optionalKey(Schema.Boolean),
    report: Schema.String,
  },
  unsent: ["why", "missing"],
  message: ({ missing }) =>
    missing
      ? MISSING_BACKUP_MESSAGE
      : "Matter couldn't put your files back as they were after an update didn't finish.",
  guidance: ({ home, snapshot, why, missing }) =>
    missing
      ? missingBackupGuidance(home, snapshot)
      : `${why} Your files are in ${home}, and the backup from before the update is at ${snapshot}. A newer Matter may be able to finish the update: get it from the download page.`,
}) {}

/** Path normalization for collision and reserved-name checks: NFC and Unicode
 * case-folding, identical on Linux, macOS and Windows. */
const foldSegment = (segment: string): string =>
  segment.normalize("NFC").toUpperCase().toLowerCase().normalize("NFC");

const RESERVED_SET = new Set(RESERVED_ROOTS.map(foldSegment));

/** Whether a root's first segment names a reserved home entry. */
export const isReservedRoot = (firstSegment: string): boolean =>
  RESERVED_SET.has(foldSegment(firstSegment));

const WINDOWS_ILLEGAL_CHARS = /[<>:"/\\|?*]/;
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

const hasControlChar = (segment: string): boolean => {
  for (let i = 0; i < segment.length; i += 1) {
    if (segment.charCodeAt(i) <= 0x1f) return true;
  }
  return false;
};

/** Validates a home-relative or root-relative inventory path by the same rules
 * on every platform: relative, confined, `/` separator only, no empty or dot
 * segments, no Windows-illegal characters, trailing spaces/dots or reserved
 * device names. Returns its segments, or a reason string when refused. */
export function validateRelativePath(path: string): readonly string[] | string {
  if (path.length === 0) return "is empty";
  if (path.includes("\\")) return "contains a backslash";
  if (path.includes("\0")) return "contains a NUL byte";
  if (path.startsWith("/") || path.endsWith("/"))
    return "must be relative with no leading or trailing slash";
  const segments = path.split("/");
  for (const segment of segments) {
    if (segment.length === 0) return "contains an empty path segment";
    if (segment === "." || segment === "..") return `contains "${segment}"`;
    if (hasControlChar(segment)) return "contains a control character";
    if (WINDOWS_ILLEGAL_CHARS.test(segment)) return "contains a Windows-illegal character";
    if (segment.endsWith(" ") || segment.endsWith("."))
      return "ends with a space or dot, which Windows does not allow";
    if (WINDOWS_RESERVED_NAME.test(segment) || WINDOWS_RESERVED_NAME.test(segment.normalize("NFC")))
      return "uses a Windows reserved device name";
    if (segment.length > 255 || Buffer.byteLength(segment, "utf8") > 255)
      return "has a segment longer than 255 bytes";
  }
  return segments;
}

// ---------------------------------------------------------------------------
// Frozen `restore.json` v1 schema
// ---------------------------------------------------------------------------

const sha256Schema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const sizeSchema = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
);
const modeSchema = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 0o777 }));

const homeJsonSchema = Schema.Struct({
  base64: Schema.String.check(Schema.isMinLength(1)),
  mode: modeSchema,
});

const directoryEntrySchema = Schema.Struct({
  path: Schema.String,
  mode: modeSchema,
});
export type RestoreDirectoryEntry = typeof directoryEntrySchema.Type;

const fileEntrySchema = Schema.Struct({
  path: Schema.String,
  sha256: sha256Schema,
  size: sizeSchema,
  mode: modeSchema,
});
export type RestoreFileEntry = typeof fileEntrySchema.Type;

const absentRootSchema = Schema.Struct({
  path: Schema.String,
  kind: Schema.Literal("absent"),
});

const fileRootSchema = Schema.Struct({
  path: Schema.String,
  kind: Schema.Literal("file"),
  sha256: sha256Schema,
  size: sizeSchema,
  mode: modeSchema,
});

const directoryRootSchema = Schema.Struct({
  path: Schema.String,
  kind: Schema.Literal("directory"),
  mode: modeSchema,
  directories: Schema.Array(directoryEntrySchema),
  files: Schema.Array(fileEntrySchema),
});

const rootSchema = Schema.Union([absentRootSchema, fileRootSchema, directoryRootSchema]);
export type RestoreRoot = typeof rootSchema.Type;

const inventorySchema = Schema.Struct({
  version: Schema.Literal(RESTORE_VERSION),
  homeJson: homeJsonSchema,
  roots: Schema.Array(rootSchema),
});
export type RestoreInventoryV1 = typeof inventorySchema.Type;

const headerFormatSchema = Schema.Struct({
  format: Schema.Int.check(Schema.isGreaterThanOrEqualTo(FIRST_PUBLIC_HOME_FORMAT)),
});

const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const HOME_JSON_MAX_BYTES = 64 * 1024;
const STREAM_CHUNK_BYTES = 64 * 1024;
const NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;
const CANT_FLUSH_FOLDER = new Set(["EINVAL", "ENOTSUP", "EOPNOTSUPP"]);
const WINDOWS_RETRY_MS = [10, 20, 50, 100, 200, 400, 600, 800];
const MACHINE_CLOCK = Clock.Clock.defaultValue();

// ---------------------------------------------------------------------------
// Validated in-memory plan (built before any live write)
// ---------------------------------------------------------------------------

interface ExpectedFileNode {
  readonly kind: "file";
  readonly raw: string;
  readonly sha256: string;
  readonly size: number;
  readonly mode: number;
}

interface ExpectedDirNode {
  readonly kind: "directory";
  readonly raw: string;
  explicit: boolean;
  mode: number | undefined;
  readonly byFolded: Map<string, ExpectedChildNode>;
  readonly children: ExpectedChildNode[];
}

type ExpectedChildNode = ExpectedFileNode | ExpectedDirNode;

type ValidatedRoot =
  | { readonly kind: "absent"; readonly path: string; readonly segments: readonly string[] }
  | {
      readonly kind: "file";
      readonly path: string;
      readonly segments: readonly string[];
      readonly sha256: string;
      readonly size: number;
      readonly mode: number;
    }
  | {
      readonly kind: "directory";
      readonly path: string;
      readonly segments: readonly string[];
      readonly mode: number;
      readonly tree: ExpectedDirNode;
    };

/** A snapshot whose `restore.json`, paths, collisions, original `home.json`,
 * live ancestors and every referenced blob have all been validated. */
export interface ValidatedSnapshot {
  readonly snapshotPath: string;
  readonly blobsPath: string;
  readonly homeJsonBytes: Uint8Array;
  readonly homeJsonMode: number;
  readonly roots: readonly ValidatedRoot[];
  readonly blobs: ReadonlyMap<string, number>;
}

/** Optional test hooks for deterministic fault injection and crash tests. */
export interface RestoreHooks {
  readonly onStep?: (
    step:
      | { readonly kind: "reaped" }
      | { readonly kind: "validated" }
      | { readonly kind: "absentRemoved" }
      | { readonly kind: "writeStaging"; readonly path: string; readonly staging: string }
      | { readonly kind: "wroteRoot"; readonly path: string }
      | { readonly kind: "wroteHomeJson" }
      | { readonly kind: "removedMigrating" },
  ) => Promise<void>;
  readonly onFlush?: (entry: { readonly kind: "file" | "folder"; readonly path: string }) => void;
  readonly reap?: (home: string) => Promise<readonly unknown[]>;
}

class ParseIssue extends Data.TaggedError("ParseIssue")<{ readonly reason: string }> {}

const makeDirNode = (raw: string): ExpectedDirNode => ({
  kind: "directory",
  raw,
  explicit: false,
  mode: undefined,
  byFolded: new Map(),
  children: [],
});

interface RootTrieNode {
  raw: string;
  rootPath: string | undefined;
  readonly children: Map<string, RootTrieNode>;
}

/** Parses and validates `restore.json` text (pure, no disk I/O): ignores
 * unknown top-level keys, refuses unknown versions or kinds, validates
 * `homeJson`, enforces every path, reserved-name, non-overlap and case/NFC
 * collision rule, and returns the structured restore plan. */
function parseAndValidateInventory(
  text: string,
  snapshotPath: string,
  expectedFromFormat: number,
): Result.Result<ValidatedSnapshot, ParseIssue> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return Result.fail(
      new ParseIssue({ reason: `restore.json is not valid JSON: ${problemText(error)}` }),
    );
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return Result.fail(new ParseIssue({ reason: "restore.json must be a JSON object" }));
  const top = raw as Record<string, unknown>;
  if (top.version !== RESTORE_VERSION)
    return Result.fail(
      new ParseIssue({
        reason: `restore.json version ${JSON.stringify(top.version)} is not supported (expected ${RESTORE_VERSION})`,
      }),
    );
  // Unknown top-level keys are ignored; inner structures decode strictly so an
  // unknown kind or malformed entry always refuses.
  const decoded = Schema.decodeUnknownResult(inventorySchema)(
    { version: top.version, homeJson: top.homeJson, roots: top.roots },
    STRICT,
  );
  if (Result.isFailure(decoded))
    return Result.fail(
      new ParseIssue({ reason: `restore.json is invalid: ${issuesText(decoded.failure)}` }),
    );
  const inventory = decoded.success;

  // Validate original home.json bytes.
  if (!BASE64_PATTERN.test(inventory.homeJson.base64))
    return Result.fail(new ParseIssue({ reason: "homeJson.base64 is not canonical base64" }));
  const homeJsonBytes = Buffer.from(inventory.homeJson.base64, "base64");
  if (homeJsonBytes.length < 2 || homeJsonBytes.length > HOME_JSON_MAX_BYTES)
    return Result.fail(
      new ParseIssue({
        reason: `homeJson decoded length ${homeJsonBytes.length} is out of bounds`,
      }),
    );
  if (homeJsonBytes.toString("base64") !== inventory.homeJson.base64)
    return Result.fail(new ParseIssue({ reason: "homeJson.base64 is not canonical base64" }));
  let homeJsonText: string;
  try {
    homeJsonText = new TextDecoder("utf-8", { fatal: true }).decode(homeJsonBytes);
  } catch {
    return Result.fail(new ParseIssue({ reason: "homeJson bytes are not valid UTF-8" }));
  }
  let homeJsonParsed: unknown;
  try {
    homeJsonParsed = JSON.parse(homeJsonText);
  } catch (error) {
    return Result.fail(
      new ParseIssue({ reason: `homeJson is not valid JSON: ${problemText(error)}` }),
    );
  }
  const homeHeader = Schema.decodeUnknownResult(headerFormatSchema)(homeJsonParsed);
  if (Result.isFailure(homeHeader))
    return Result.fail(
      new ParseIssue({ reason: `homeJson header is invalid: ${issuesText(homeHeader.failure)}` }),
    );
  if (homeHeader.success.format !== expectedFromFormat)
    return Result.fail(
      new ParseIssue({
        reason: `homeJson format ${homeHeader.success.format} does not match migrating.json from ${expectedFromFormat}`,
      }),
    );

  // Validate roots, reserved names, overlaps, and collisions across roots and inside trees.
  const rootTrie: RootTrieNode = { raw: "", rootPath: undefined, children: new Map() };
  const blobs = new Map<string, number>();
  const registerBlob = (sha256: string, size: number, path: string): ParseIssue | undefined => {
    const existing = blobs.get(sha256);
    if (existing !== undefined && existing !== size)
      return new ParseIssue({
        reason: `blob ${sha256} declared with conflicting sizes (${existing} vs ${size} at ${path})`,
      });
    blobs.set(sha256, size);
    return undefined;
  };

  const roots: ValidatedRoot[] = [];
  for (const root of inventory.roots) {
    const segments = validateRelativePath(root.path);
    if (typeof segments === "string")
      return Result.fail(new ParseIssue({ reason: `root "${root.path}": ${segments}` }));
    const first = segments[0];
    if (first === undefined || isReservedRoot(first))
      return Result.fail(
        new ParseIssue({ reason: `root "${root.path}" uses reserved home name "${first}"` }),
      );

    // Insert root into trie, checking overlaps and case/NFC collisions.
    let cursor = rootTrie;
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i] as string;
      const key = foldSegment(seg);
      const isLast = i === segments.length - 1;
      const existing = cursor.children.get(key);
      if (existing) {
        if (existing.raw !== seg)
          return Result.fail(
            new ParseIssue({
              reason: `root "${root.path}" collides by case or Unicode normalization with "${existing.raw}"`,
            }),
          );
        if (existing.rootPath !== undefined)
          return Result.fail(
            new ParseIssue({
              reason: `root "${root.path}" overlaps or duplicates root "${existing.rootPath}"`,
            }),
          );
        if (isLast && existing.children.size > 0)
          return Result.fail(
            new ParseIssue({ reason: `root "${root.path}" overlaps a deeper root` }),
          );
        cursor = existing;
      } else {
        const next: RootTrieNode = { raw: seg, rootPath: undefined, children: new Map() };
        cursor.children.set(key, next);
        cursor = next;
      }
      if (isLast) cursor.rootPath = root.path;
    }

    if (root.kind === "absent") {
      roots.push({ kind: "absent", path: root.path, segments });
      continue;
    }
    if (root.kind === "file") {
      const conflict = registerBlob(root.sha256, root.size, root.path);
      if (conflict) return Result.fail(conflict);
      roots.push({
        kind: "file",
        path: root.path,
        segments,
        sha256: root.sha256,
        size: root.size,
        mode: root.mode,
      });
      continue;
    }

    // Directory root: build child trie enforcing path rules, non-overlap, and case/NFC uniqueness.
    const tree = makeDirNode(segments[segments.length - 1] as string);
    tree.explicit = true;
    tree.mode = root.mode;

    const ensureParent = (
      entryPath: string,
      entrySegments: readonly string[],
    ): ExpectedDirNode | ParseIssue => {
      let node = tree;
      for (let i = 0; i < entrySegments.length - 1; i += 1) {
        const seg = entrySegments[i] as string;
        const key = foldSegment(seg);
        const existing = node.byFolded.get(key);
        if (existing) {
          if (existing.raw !== seg)
            return new ParseIssue({
              reason: `entry "${entryPath}" in root "${root.path}" collides by case or Unicode normalization with "${existing.raw}"`,
            });
          if (existing.kind !== "directory")
            return new ParseIssue({
              reason: `entry "${entryPath}" in root "${root.path}" descends through file "${existing.raw}"`,
            });
          node = existing;
        } else {
          const dir = makeDirNode(seg);
          node.byFolded.set(key, dir);
          node.children.push(dir);
          node = dir;
        }
      }
      return node;
    };

    for (const dirEntry of root.directories) {
      const entrySegments = validateRelativePath(dirEntry.path);
      if (typeof entrySegments === "string")
        return Result.fail(
          new ParseIssue({
            reason: `directory "${dirEntry.path}" in root "${root.path}": ${entrySegments}`,
          }),
        );
      const parent = ensureParent(dirEntry.path, entrySegments);
      if (parent instanceof ParseIssue) return Result.fail(parent);
      const leaf = entrySegments[entrySegments.length - 1] as string;
      const key = foldSegment(leaf);
      const existing = parent.byFolded.get(key);
      if (existing) {
        if (existing.raw !== leaf)
          return Result.fail(
            new ParseIssue({
              reason: `directory "${dirEntry.path}" in root "${root.path}" collides by case or Unicode normalization with "${existing.raw}"`,
            }),
          );
        if (existing.kind !== "directory")
          return Result.fail(
            new ParseIssue({
              reason: `directory "${dirEntry.path}" in root "${root.path}" collides with a file`,
            }),
          );
        if (existing.explicit)
          return Result.fail(
            new ParseIssue({
              reason: `duplicate directory "${dirEntry.path}" in root "${root.path}"`,
            }),
          );
        existing.explicit = true;
        existing.mode = dirEntry.mode;
      } else {
        const dir = makeDirNode(leaf);
        dir.explicit = true;
        dir.mode = dirEntry.mode;
        parent.byFolded.set(key, dir);
        parent.children.push(dir);
      }
    }

    for (const fileEntry of root.files) {
      const entrySegments = validateRelativePath(fileEntry.path);
      if (typeof entrySegments === "string")
        return Result.fail(
          new ParseIssue({
            reason: `file "${fileEntry.path}" in root "${root.path}": ${entrySegments}`,
          }),
        );
      const parent = ensureParent(fileEntry.path, entrySegments);
      if (parent instanceof ParseIssue) return Result.fail(parent);
      const leaf = entrySegments[entrySegments.length - 1] as string;
      const key = foldSegment(leaf);
      const existing = parent.byFolded.get(key);
      if (existing) {
        if (existing.raw !== leaf)
          return Result.fail(
            new ParseIssue({
              reason: `file "${fileEntry.path}" in root "${root.path}" collides by case or Unicode normalization with "${existing.raw}"`,
            }),
          );
        return Result.fail(
          new ParseIssue({
            reason: `file "${fileEntry.path}" in root "${root.path}" duplicates or collides with an existing entry`,
          }),
        );
      }
      const conflict = registerBlob(
        fileEntry.sha256,
        fileEntry.size,
        `${root.path}/${fileEntry.path}`,
      );
      if (conflict) return Result.fail(conflict);
      const fileNode: ExpectedFileNode = {
        kind: "file",
        raw: leaf,
        sha256: fileEntry.sha256,
        size: fileEntry.size,
        mode: fileEntry.mode,
      };
      parent.byFolded.set(key, fileNode);
      parent.children.push(fileNode);
    }

    roots.push({
      kind: "directory",
      path: root.path,
      segments,
      mode: root.mode,
      tree,
    });
  }

  return Result.succeed({
    snapshotPath,
    blobsPath: join(snapshotPath, BLOBS_FOLDER),
    homeJsonBytes,
    homeJsonMode: inventory.homeJson.mode,
    roots,
    blobs,
  });
}

// ---------------------------------------------------------------------------
// Low-level safe filesystem primitives (no symlink following, streaming I/O)
// ---------------------------------------------------------------------------

const fileFailed = (cause: unknown) => new FileError({ cause });

const retryWindows = <A>(work: Effect.Effect<A, FileError>): Effect.Effect<A, FileError> =>
  work.pipe(
    Effect.retry({
      while: (failure) => inUse(failure.cause),
      schedule: WINDOWS_RETRY_MS.map(Schedule.duration).reduce((before, after) =>
        Schedule.concat(before, after),
      ),
    }),
    Effect.provideService(Clock.Clock, MACHINE_CLOCK),
  );

const flushFolder = (folder: string, hooks?: RestoreHooks): Effect.Effect<void, FileError> =>
  syncFolder(folder).pipe(
    Effect.catchIf(
      (failure) =>
        CANT_FLUSH_FOLDER.has((failure.cause as NodeJS.ErrnoException | undefined)?.code ?? ""),
      () => Effect.void,
    ),
    Effect.tap(() => Effect.sync(() => hooks?.onFlush?.({ kind: "folder", path: folder }))),
  );

/** Flushes a real regular file's data and metadata to disk without following
 * symlinks, used on retries where bytes already match so an earlier un-synced
 * write or mode change is durable before `home.json` and `migrating.json` move. */
const flushFile = (path: string, hooks?: RestoreHooks): Effect.Effect<void, FileError> =>
  retryWindows(
    Effect.tryPromise({
      try: async () => {
        const st = await lstat(path);
        if (!st.isFile()) throw new Error(`${path} is not a regular file`);
        const flags =
          process.platform === "win32" ? fsConstants.O_RDWR : fsConstants.O_RDONLY | NOFOLLOW;
        const handle = await open(path, flags);
        try {
          const opened = await handle.stat();
          if (!opened.isFile()) throw new Error(`${path} is not a regular file`);
          await handle.sync();
        } finally {
          await handle.close();
        }
      },
      catch: fileFailed,
    }),
  ).pipe(Effect.tap(() => Effect.sync(() => hooks?.onFlush?.({ kind: "file", path }))));

const lstatOptional = (path: string) =>
  Effect.tryPromise({ try: () => lstat(path), catch: fileFailed }).pipe(
    Effect.catchIf(
      (failure) => missingFile(failure.cause),
      () => Effect.succeed(undefined),
    ),
  );

const unlinkWithRetry = (path: string): Effect.Effect<void, FileError> =>
  retryWindows(
    Effect.tryPromise({
      try: async () => {
        try {
          await unlink(path);
        } catch (error) {
          if (missingFile(error)) return;
          if (process.platform === "win32" && inUse(error)) {
            // Clear a read-only attribute if one blocks deletion on Windows.
            await chmod(path, 0o600).catch(() => {});
            await unlink(path);
            return;
          }
          throw error;
        }
      },
      catch: fileFailed,
    }),
  ).pipe(Effect.uninterruptible);

const rmdirWithRetry = (path: string): Effect.Effect<void, FileError> =>
  retryWindows(
    Effect.tryPromise({
      try: async () => {
        try {
          await rmdir(path);
        } catch (error) {
          if (missingFile(error)) return;
          throw error;
        }
      },
      catch: fileFailed,
    }),
  ).pipe(Effect.uninterruptible);

/** Ensures a real directory is owner-rwx on POSIX so entries inside it can be
 * read, deleted or replaced during restore. */
const makeWritableDir = (path: string, mode: number): Effect.Effect<void, FileError> =>
  process.platform === "win32" || (mode & 0o700) === 0o700
    ? Effect.void
    : Effect.tryPromise({ try: () => chmod(path, 0o700), catch: fileFailed });

const applyMode = (
  path: string,
  currentMode: number,
  targetMode: number,
): Effect.Effect<void, FileError> =>
  process.platform === "win32" || (currentMode & 0o777) === targetMode
    ? Effect.void
    : Effect.tryPromise({ try: () => chmod(path, targetMode), catch: fileFailed });

/** Removes a live path (file, symlink, special file, or directory tree)
 * without EVER following symlinks. */
const removeLiveTree = (path: string): Effect.Effect<void, FileError> =>
  Effect.gen(function* () {
    const st = yield* lstatOptional(path);
    if (!st) return;
    if (!st.isDirectory()) {
      yield* unlinkWithRetry(path);
      return;
    }
    yield* makeWritableDir(path, st.mode);
    const names = yield* Effect.tryPromise({ try: () => readdir(path), catch: fileFailed });
    for (const name of names) yield* removeLiveTree(join(path, name));
    yield* rmdirWithRetry(path);
  });

/** Opens a real regular file read-only without following symlinks and streams
 * it through SHA-256, returning exact byte count and lowercase hex digest. */
const hashRegularFile = (
  path: string,
): Effect.Effect<{ readonly size: number; readonly sha256: string }, FileError> =>
  Effect.tryPromise({
    try: async () => {
      const st = await lstat(path);
      if (!st.isFile()) throw new Error(`${path} is not a regular file`);
      const handle = await open(path, fsConstants.O_RDONLY | NOFOLLOW);
      try {
        const opened = await handle.stat();
        if (!opened.isFile()) throw new Error(`${path} is not a regular file`);
        const hash = createHash("sha256");
        const buf = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
        let size = 0;
        for (;;) {
          const { bytesRead } = await handle.read(buf, 0, buf.length, null);
          if (bytesRead === 0) break;
          hash.update(buf.subarray(0, bytesRead));
          size += bytesRead;
        }
        return { size, sha256: hash.digest("hex") };
      } finally {
        await handle.close();
      }
    },
    catch: fileFailed,
  });

/** Reads a real regular UTF-8 file without following symlinks. */
const readRegularUtf8 = (path: string): Effect.Effect<string, FileError> =>
  Effect.tryPromise({
    try: async () => {
      const st = await lstat(path);
      if (!st.isFile()) throw new Error(`${path} is not a regular file`);
      const handle = await open(path, fsConstants.O_RDONLY | NOFOLLOW);
      try {
        const opened = await handle.stat();
        if (!opened.isFile()) throw new Error(`${path} is not a regular file`);
        return await handle.readFile("utf8");
      } finally {
        await handle.close();
      }
    },
    catch: fileFailed,
  });

/** Short, fixed-length hidden sibling prefix for temporary restore copies:
 * always 17 characters, so even a 240-byte filename never hits ENAMETOOLONG. */
const tempPrefix = (targetName: string) =>
  `.mr.${createHash("sha256").update(targetName).digest("hex").slice(0, 12)}.`;

/** Sweeps any leftover temporary siblings left behind for `targetName` by an
 * earlier killed restore. Runs BEFORE staging so an abandoned copy frees its
 * space first on a tight disk. Runs under `home.lock`, so no other restorer is writing. */
const sweepTempSiblings = (folder: string, targetName: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    const prefix = tempPrefix(targetName);
    const names = yield* Effect.tryPromise({ try: () => readdir(folder), catch: fileFailed }).pipe(
      Effect.catch(() => Effect.succeed<string[]>([])),
    );
    for (const name of names) {
      if (name.startsWith(prefix))
        yield* Effect.tryPromise({
          try: () => rm(join(folder, name), { recursive: true, force: true }),
          catch: fileFailed,
        }).pipe(Effect.catch(() => Effect.void));
    }
  }).pipe(Effect.uninterruptible);

/** Writes `source` (either a streamed blob file or in-memory bytes) to a
 * temporary sibling in `dirname(targetPath)`, syncs it, sets `mode` on POSIX,
 * renames it over `targetPath` with Windows retry, and removes the temporary
 * sibling on any error. */
const writeFileDurably = (options: {
  readonly source:
    | { readonly kind: "blob"; readonly blobPath: string; readonly expectedSize: number }
    | { readonly kind: "bytes"; readonly bytes: Uint8Array };
  readonly targetPath: string;
  readonly relativePath: string;
  readonly mode: number;
  readonly hooks?: RestoreHooks;
}): Effect.Effect<void, FileError> =>
  Effect.gen(function* () {
    const folder = dirname(options.targetPath);
    const targetName = basename(options.targetPath);
    const staging = join(folder, `${tempPrefix(targetName)}${randomUUID()}`);
    yield* Effect.gen(function* () {
      yield* Effect.tryPromise({
        try: async () => {
          const dst = await open(staging, "wx", 0o600);
          try {
            if (options.source.kind === "bytes") {
              if (options.source.bytes.byteLength > 0) await dst.writeFile(options.source.bytes);
              if (options.hooks?.onStep)
                await options.hooks.onStep({
                  kind: "writeStaging",
                  path: options.relativePath,
                  staging,
                });
            } else {
              const st = await lstat(options.source.blobPath);
              if (!st.isFile()) throw new Error(`${options.source.blobPath} is not a regular file`);
              const src = await open(options.source.blobPath, fsConstants.O_RDONLY | NOFOLLOW);
              try {
                const opened = await src.stat();
                if (!opened.isFile())
                  throw new Error(`${options.source.blobPath} is not a regular file`);
                const buf = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
                let total = 0;
                let notified = false;
                for (;;) {
                  const { bytesRead } = await src.read(buf, 0, buf.length, null);
                  if (bytesRead === 0) break;
                  let offset = 0;
                  while (offset < bytesRead) {
                    const { bytesWritten } = await dst.write(buf, offset, bytesRead - offset);
                    offset += bytesWritten;
                  }
                  total += bytesRead;
                  if (!notified && options.hooks?.onStep) {
                    notified = true;
                    await options.hooks.onStep({
                      kind: "writeStaging",
                      path: options.relativePath,
                      staging,
                    });
                  }
                }
                if (!notified && options.hooks?.onStep)
                  await options.hooks.onStep({
                    kind: "writeStaging",
                    path: options.relativePath,
                    staging,
                  });
                if (total !== options.source.expectedSize)
                  throw new Error(
                    `Blob ${options.source.blobPath} size changed during restore (wrote ${total}, expected ${options.source.expectedSize})`,
                  );
              } finally {
                await src.close();
              }
            }
            if (process.platform !== "win32") await dst.chmod(options.mode);
            await dst.sync();
            options.hooks?.onFlush?.({ kind: "file", path: options.targetPath });
          } finally {
            await dst.close();
          }
        },
        catch: fileFailed,
      });
      yield* replace(staging, options.targetPath);
    }).pipe(
      // Atomic unit: on failure, remove the staging sibling so a full disk or
      // crash recovery never leaves orphaned temporary bytes behind.
      Effect.catch((failure) =>
        Effect.promise(() => rm(staging, { force: true }).catch(() => {})).pipe(
          Effect.andThen(Effect.fail(failure)),
        ),
      ),
    );
  }).pipe(Effect.uninterruptible);

// ---------------------------------------------------------------------------
// Refusal helpers (always name home + snapshot path)
// ---------------------------------------------------------------------------

const invalidEvidence = (home: string, snapshot: string, report: string) =>
  new HomeRestoreFailed({
    home,
    snapshot,
    why: "The backup from before the update is incomplete or damaged, so Matter didn't change your files.",
    report,
  });

export const missingSnapshotRefusal = (home: string, snapshotName: string) => {
  const snapshot = join(backupsFolder(home), snapshotName);
  return new HomeRestoreFailed({
    home,
    snapshot,
    why: "",
    missing: true,
    report: `${snapshot} is missing, not a real folder, or inside a linked backups folder`,
  });
};

const liveWriteRefusal = (home: string, snapshot: string, path: string, cause: unknown) => {
  const code = (cause as NodeJS.ErrnoException | undefined)?.code;
  const why =
    code === "ENOSPC"
      ? "The disk is full. Free some space, then open Matter again."
      : code === "EROFS"
        ? "The drive is read-only."
        : "Matter couldn't write a file while putting your files back. Close any program using them, then open Matter again.";
  return new HomeRestoreFailed({
    home,
    snapshot,
    why,
    report: `${path}: ${problemText(cause)}`,
  });
};

// ---------------------------------------------------------------------------
// Validation (read-only, runs completely BEFORE any live write)
// ---------------------------------------------------------------------------

/** Validates a snapshot folder in `<home>/backups/<snapshotName>` read-only:
 * real folders (no links), `restore.json` v1 schema, original `home.json`,
 * all path/reserved/overlap/collision rules, every referenced blob's streamed
 * size and sha256, and that no existing live ancestor of a root is a link. */
export const validateSnapshot = Effect.fn("restore.validateSnapshot")(function* (
  home: string,
  snapshotName: string,
  expectedFromFormat: number,
) {
  const snapshotPath = join(backupsFolder(home), snapshotName);
  const backupsStat = yield* lstatOptional(backupsFolder(home)).pipe(
    Effect.mapError((failure) =>
      invalidEvidence(home, snapshotPath, `${backupsFolder(home)}: ${problemText(failure.cause)}`),
    ),
  );
  const snapStat = yield* lstatOptional(snapshotPath).pipe(
    Effect.mapError((failure) =>
      invalidEvidence(home, snapshotPath, `${snapshotPath}: ${problemText(failure.cause)}`),
    ),
  );
  if (!backupsStat?.isDirectory() || !snapStat?.isDirectory())
    return yield* missingSnapshotRefusal(home, snapshotName);

  const restorePath = join(snapshotPath, RESTORE_FILE);
  const text = yield* readRegularUtf8(restorePath).pipe(
    Effect.mapError((failure) =>
      invalidEvidence(home, snapshotPath, `${restorePath}: ${problemText(failure.cause)}`),
    ),
  );

  const parsed = parseAndValidateInventory(text, snapshotPath, expectedFromFormat);
  if (Result.isFailure(parsed))
    return yield* invalidEvidence(home, snapshotPath, `${restorePath}: ${parsed.failure.reason}`);
  const validated = parsed.success;

  // Validate every referenced blob (streamed, no symlinks).
  if (validated.blobs.size > 0) {
    const blobsStat = yield* lstatOptional(validated.blobsPath).pipe(
      Effect.mapError((failure) =>
        invalidEvidence(
          home,
          snapshotPath,
          `${validated.blobsPath}: ${problemText(failure.cause)}`,
        ),
      ),
    );
    if (!blobsStat?.isDirectory())
      return yield* invalidEvidence(
        home,
        snapshotPath,
        `${validated.blobsPath} is missing or not a real directory`,
      );
    for (const [sha256, expectedSize] of validated.blobs) {
      const blobPath = join(validated.blobsPath, sha256);
      const hashed = yield* hashRegularFile(blobPath).pipe(
        Effect.mapError((failure) =>
          invalidEvidence(home, snapshotPath, `${blobPath}: ${problemText(failure.cause)}`),
        ),
      );
      if (hashed.size !== expectedSize)
        return yield* invalidEvidence(
          home,
          snapshotPath,
          `${blobPath}: size ${hashed.size} does not match declared ${expectedSize}`,
        );
      if (hashed.sha256 !== sha256)
        return yield* invalidEvidence(
          home,
          snapshotPath,
          `${blobPath}: sha256 ${hashed.sha256} does not match expected ${sha256}`,
        );
    }
  }

  // Pre-check existing live ancestors outside every root: never follow links.
  for (const root of validated.roots) {
    if (root.segments.length <= 1) continue;
    let cursor = home;
    for (let i = 0; i < root.segments.length - 1; i += 1) {
      cursor = join(cursor, root.segments[i] as string);
      const st = yield* lstatOptional(cursor).pipe(
        Effect.mapError((failure) => liveWriteRefusal(home, snapshotPath, cursor, failure.cause)),
      );
      if (!st) break;
      if (st.isSymbolicLink())
        return yield* new HomeRestoreFailed({
          home,
          snapshot: snapshotPath,
          why: "A folder leading to your files is a link, so Matter stopped without following it.",
          report: `${cursor} is a symbolic link on the path to root "${root.path}"`,
        });
      if (!st.isDirectory()) {
        if (root.kind === "absent") break;
        return yield* new HomeRestoreFailed({
          home,
          snapshot: snapshotPath,
          why: "A folder leading to your files is not a folder, so Matter didn't change your files.",
          report: `${cursor} is not a directory on the path to root "${root.path}"`,
        });
      }
    }
  }

  return validated;
});

// ---------------------------------------------------------------------------
// Live restoration (repeatable after a crash at any point)
// ---------------------------------------------------------------------------

/** Reaps recorded processes from an earlier run under `home.lock`, reading
 * `processes.json` through `processRecords` (a zero-length file reads as no
 * records; a non-empty unreadable file or any recorded process that still runs
 * refuses the restore). */
const reapBeforeRestore = Effect.fn("restore.reapBeforeRestore")(function* (
  home: string,
  snapshotPath: string,
  hooks?: RestoreHooks,
) {
  const failures = yield* Effect.tryPromise({
    try: async () => {
      if (hooks?.reap) return hooks.reap(home);
      const records = processRecords(home);
      return await records.reap();
    },
    catch: (error) =>
      new HomeRestoreFailed({
        home,
        snapshot: snapshotPath,
        why: "Matter couldn't confirm earlier programs stopped using your files, so it didn't change them.",
        report: `Reaping recorded processes in ${home} failed: ${problemText(error)}`,
      }),
  });
  if (failures.length > 0)
    return yield* new HomeRestoreFailed({
      home,
      snapshot: snapshotPath,
      why: "Another program from an earlier Matter run is still using your files, so Matter didn't change them. Close it or restart your computer, then open Matter again.",
      report: failures.map(problemText).join("; "),
    });
});

/** Walks existing ancestors of an absent root; returns the target path if all
 * ancestors are real directories, or undefined if an ancestor is missing or a
 * non-directory (meaning the absent root does not exist). Refuses links. */
const resolveAbsentTarget = (
  home: string,
  snapshotPath: string,
  root: Extract<ValidatedRoot, { kind: "absent" }>,
): Effect.Effect<string | undefined, HomeRestoreFailed> =>
  Effect.gen(function* () {
    let cursor = home;
    for (let i = 0; i < root.segments.length - 1; i += 1) {
      cursor = join(cursor, root.segments[i] as string);
      const st = yield* lstatOptional(cursor).pipe(
        Effect.mapError((failure) => liveWriteRefusal(home, snapshotPath, cursor, failure.cause)),
      );
      if (!st) return undefined;
      if (st.isSymbolicLink())
        return yield* new HomeRestoreFailed({
          home,
          snapshot: snapshotPath,
          why: "A folder leading to your files is a link, so Matter stopped without following it.",
          report: `${cursor} is a symbolic link on the path to root "${root.path}"`,
        });
      if (!st.isDirectory()) return undefined;
    }
    return join(cursor, root.segments[root.segments.length - 1] as string);
  });

/** Ensures every ancestor directory of a present root exists as a real
 * directory (never following links), creating missing ones at 0o700. */
const ensureRealAncestors = (
  home: string,
  snapshotPath: string,
  segments: readonly string[],
  rootPathLabel: string,
  hooks?: RestoreHooks,
): Effect.Effect<string, HomeRestoreFailed> =>
  Effect.gen(function* () {
    let cursor = home;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const parent = cursor;
      cursor = join(cursor, segments[i] as string);
      const st = yield* lstatOptional(cursor).pipe(
        Effect.mapError((failure) => liveWriteRefusal(home, snapshotPath, cursor, failure.cause)),
      );
      if (!st) {
        yield* Effect.tryPromise({
          try: () => mkdir(cursor, { mode: 0o700 }),
          catch: fileFailed,
        }).pipe(
          Effect.andThen(flushFolder(parent, hooks)),
          Effect.mapError((failure) => liveWriteRefusal(home, snapshotPath, cursor, failure.cause)),
        );
      } else if (st.isSymbolicLink()) {
        return yield* new HomeRestoreFailed({
          home,
          snapshot: snapshotPath,
          why: "A folder leading to your files is a link, so Matter stopped without following it.",
          report: `${cursor} is a symbolic link on the path to root "${rootPathLabel}"`,
        });
      } else if (!st.isDirectory()) {
        return yield* new HomeRestoreFailed({
          home,
          snapshot: snapshotPath,
          why: "A folder leading to your files is not a folder, so Matter didn't change your files.",
          report: `${cursor} is not a directory on the path to root "${rootPathLabel}"`,
        });
      }
    }
    return join(cursor, segments[segments.length - 1] as string);
  });

const nameMatches = (liveName: string, expectedRaw: string): boolean =>
  liveName === expectedRaw ||
  (process.platform === "darwin" && liveName.normalize("NFC") === expectedRaw.normalize("NFC"));

/** On a case-insensitive filesystem, if `targetName` resolves to an existing
 * entry spelled differently in `parent` (e.g. `PERSON.json` for `person.json`),
 * renames it back to `targetName` via a same-folder hop. On a case-sensitive
 * filesystem, `targetName` existing implies an exact entry in `parent`, so a
 * distinct sibling differing only by case is never touched. */
export const fixRootSpelling = (
  parent: string,
  targetName: string,
): Effect.Effect<void, FileError> =>
  Effect.gen(function* () {
    const names = yield* Effect.tryPromise({ try: () => readdir(parent), catch: fileFailed });
    if (names.some((name) => nameMatches(name, targetName))) return;
    const folded = foldSegment(targetName);
    const actual = names.find((name) => foldSegment(name) === folded);
    if (!actual) return;
    const hop = join(parent, `${tempPrefix(targetName)}${randomUUID()}`);
    yield* replace(join(parent, actual), hop);
    yield* replace(hop, join(parent, targetName));
  }).pipe(Effect.uninterruptible);

/** Restores a single `file` root in place by hash: sweeps abandoned temporary
 * siblings first (freeing space before staging), keeps matching bytes (fixing
 * case-only spelling on case-insensitive volumes), deletes mismatched/wrong-type/
 * linked targets before staging, writes through a synced temporary sibling in
 * the same folder, and flushes the final file even when bytes already matched. */
const restoreFileRoot = (
  home: string,
  validated: ValidatedSnapshot,
  root: Extract<ValidatedRoot, { kind: "file" }>,
  hooks?: RestoreHooks,
): Effect.Effect<void, HomeRestoreFailed> =>
  Effect.gen(function* () {
    const targetPath = yield* ensureRealAncestors(
      home,
      validated.snapshotPath,
      root.segments,
      root.path,
      hooks,
    );
    const parent = dirname(targetPath);
    const targetName = basename(targetPath);

    // Sweep abandoned temp siblings BEFORE staging so a full-disk retry reclaims their space.
    yield* sweepTempSiblings(parent, targetName);

    const st = yield* lstatOptional(targetPath).pipe(
      Effect.mapError((failure) =>
        liveWriteRefusal(home, validated.snapshotPath, targetPath, failure.cause),
      ),
    );
    let matches = false;
    if (st) {
      if (st.isFile() && st.size === root.size) {
        const hashed = yield* hashRegularFile(targetPath).pipe(
          Effect.catch(() => Effect.succeed(undefined)),
        );
        if (hashed && hashed.size === root.size && hashed.sha256 === root.sha256) {
          matches = true;
          yield* fixRootSpelling(parent, targetName).pipe(
            Effect.andThen(applyMode(targetPath, st.mode, root.mode)),
            Effect.andThen(flushFile(targetPath, hooks)),
            Effect.mapError((failure) =>
              liveWriteRefusal(home, validated.snapshotPath, targetPath, failure.cause),
            ),
          );
        }
      }
      if (!matches) {
        // Delete mismatched file, link or directory before staging so a full
        // disk reclaims its blocks first. Safe because the snapshot stays intact.
        yield* removeLiveTree(targetPath).pipe(
          Effect.mapError((failure) =>
            liveWriteRefusal(home, validated.snapshotPath, targetPath, failure.cause),
          ),
        );
      }
    }
    if (!matches) {
      yield* writeFileDurably({
        source: {
          kind: "blob",
          blobPath: join(validated.blobsPath, root.sha256),
          expectedSize: root.size,
        },
        targetPath,
        relativePath: root.path,
        mode: root.mode,
        ...(hooks ? { hooks } : {}),
      }).pipe(
        Effect.mapError((failure) =>
          liveWriteRefusal(home, validated.snapshotPath, targetPath, failure.cause),
        ),
      );
    }
  });

/** Pass 1 of directory-tree restore: removes everything live that does not
 * belong (extra entries, wrong-cased entries, leftover temp files, symlinks
 * and special files, wrong-type entries, and files whose hash differs). Keeps
 * matching regular files in place. */
const pruneLive = (liveDir: string, expected: ExpectedDirNode): Effect.Effect<void, FileError> =>
  Effect.gen(function* () {
    const dirStat = yield* lstatOptional(liveDir);
    if (!dirStat?.isDirectory()) return;
    yield* makeWritableDir(liveDir, dirStat.mode);
    const names = yield* Effect.tryPromise({ try: () => readdir(liveDir), catch: fileFailed });
    for (const name of names) {
      const childPath = join(liveDir, name);
      const st = yield* lstatOptional(childPath);
      if (!st) continue;
      const wanted = expected.byFolded.get(foldSegment(name));
      if (!wanted || !nameMatches(name, wanted.raw)) {
        yield* removeLiveTree(childPath);
        continue;
      }
      // Never follow or keep a symbolic link, FIFO, socket or device.
      if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) {
        yield* unlinkWithRetry(childPath);
        continue;
      }
      if (wanted.kind === "directory") {
        if (!st.isDirectory()) {
          yield* unlinkWithRetry(childPath);
        } else {
          yield* pruneLive(childPath, wanted);
        }
        continue;
      }
      // Expected a regular file.
      if (!st.isFile()) {
        yield* removeLiveTree(childPath);
        continue;
      }
      if (st.size !== wanted.size) {
        yield* unlinkWithRetry(childPath);
        continue;
      }
      const hashed = yield* hashRegularFile(childPath).pipe(
        Effect.catch(() => Effect.succeed(undefined)),
      );
      if (!hashed || hashed.size !== wanted.size || hashed.sha256 !== wanted.sha256) {
        yield* unlinkWithRetry(childPath);
      }
    }
  });

/** Pass 2 of directory-tree restore: creates missing folders (empty ones too),
 * streams missing files through synced temporary siblings, flushes every file
 * after its final mode change, and sets and flushes every directory bottom-up
 * whether or not this run rewrote anything in it. */
const populateTree = (
  liveDir: string,
  expected: ExpectedDirNode,
  blobsPath: string,
  relativePrefix: string,
  hooks?: RestoreHooks,
): Effect.Effect<void, FileError> =>
  Effect.gen(function* () {
    for (const child of expected.children) {
      const childPath = join(liveDir, child.raw);
      const childRel = `${relativePrefix}/${child.raw}`;
      if (child.kind === "directory") {
        const st = yield* lstatOptional(childPath);
        if (!st) {
          yield* Effect.tryPromise({
            try: () => mkdir(childPath, { mode: 0o700 }),
            catch: fileFailed,
          });
        } else if (!st.isDirectory()) {
          yield* removeLiveTree(childPath);
          yield* Effect.tryPromise({
            try: () => mkdir(childPath, { mode: 0o700 }),
            catch: fileFailed,
          });
        } else {
          yield* makeWritableDir(childPath, st.mode);
        }
        yield* populateTree(childPath, child, blobsPath, childRel, hooks);
        const after = yield* lstatOptional(childPath);
        if (after?.isDirectory()) yield* applyMode(childPath, after.mode, child.mode ?? 0o700);
        yield* flushFolder(childPath, hooks);
      } else {
        const st = yield* lstatOptional(childPath);
        if (st?.isFile()) {
          yield* applyMode(childPath, st.mode, child.mode);
          yield* flushFile(childPath, hooks);
        } else {
          if (st) yield* removeLiveTree(childPath);
          yield* writeFileDurably({
            source: {
              kind: "blob",
              blobPath: join(blobsPath, child.sha256),
              expectedSize: child.size,
            },
            targetPath: childPath,
            relativePath: childRel,
            mode: child.mode,
            ...(hooks ? { hooks } : {}),
          });
        }
      }
    }
  });

/** Restores a `directory` root in place by hash: prunes extra, linked and
 * mismatched entries first, then populates missing folders and files, then
 * sets modes and flushes every directory bottom-up. */
const restoreDirectoryRoot = (
  home: string,
  validated: ValidatedSnapshot,
  root: Extract<ValidatedRoot, { kind: "directory" }>,
  hooks?: RestoreHooks,
): Effect.Effect<void, HomeRestoreFailed> =>
  Effect.gen(function* () {
    const rootPath = yield* ensureRealAncestors(
      home,
      validated.snapshotPath,
      root.segments,
      root.path,
      hooks,
    );
    const parent = dirname(rootPath);
    const rootName = basename(rootPath);
    yield* sweepTempSiblings(parent, rootName);
    yield* Effect.gen(function* () {
      const st = yield* lstatOptional(rootPath);
      if (!st) {
        yield* Effect.tryPromise({
          try: () => mkdir(rootPath, { mode: 0o700 }),
          catch: fileFailed,
        });
      } else if (!st.isDirectory()) {
        yield* unlinkWithRetry(rootPath);
        yield* Effect.tryPromise({
          try: () => mkdir(rootPath, { mode: 0o700 }),
          catch: fileFailed,
        });
      } else {
        yield* fixRootSpelling(parent, rootName);
        yield* makeWritableDir(rootPath, st.mode);
        yield* pruneLive(rootPath, root.tree);
      }
      yield* populateTree(rootPath, root.tree, validated.blobsPath, root.path, hooks);
      const after = yield* lstatOptional(rootPath);
      if (after?.isDirectory()) yield* applyMode(rootPath, after.mode, root.mode);
      yield* flushFolder(rootPath, hooks);
    }).pipe(
      Effect.mapError((failure) =>
        liveWriteRefusal(home, validated.snapshotPath, rootPath, failure.cause),
      ),
    );
  });

/** Flushes every existing containing folder of every root bottom-up (deepest
 * first, ending with `home`) before `home.json` is written, so retries flush
 * renames and deletions whose earlier run died before flushing their parent. */
const flushContainingFolders = (
  home: string,
  snapshotPath: string,
  roots: readonly ValidatedRoot[],
  hooks?: RestoreHooks,
): Effect.Effect<void, HomeRestoreFailed> =>
  Effect.gen(function* () {
    const folders = new Map<string, number>([[home, 0]]);
    for (const root of roots) {
      let cursor = home;
      for (let i = 0; i < root.segments.length - 1; i += 1) {
        cursor = join(cursor, root.segments[i] as string);
        const st = yield* lstatOptional(cursor).pipe(
          Effect.mapError((failure) => liveWriteRefusal(home, snapshotPath, cursor, failure.cause)),
        );
        if (!st?.isDirectory()) break;
        folders.set(cursor, i + 1);
      }
    }
    const bottomUp = [...folders.entries()].sort((a, b) => b[1] - a[1]);
    for (const [folder] of bottomUp) {
      yield* flushFolder(folder, hooks).pipe(
        Effect.mapError((failure) => liveWriteRefusal(home, snapshotPath, folder, failure.cause)),
      );
    }
  });

const notifyStep = (
  home: string,
  snapshotPath: string,
  hooks: RestoreHooks | undefined,
  step: Parameters<NonNullable<RestoreHooks["onStep"]>>[0],
): Effect.Effect<void, HomeRestoreFailed> => {
  const onStep = hooks?.onStep;
  return onStep
    ? Effect.tryPromise({
        try: () => onStep(step),
        catch: (error) => liveWriteRefusal(home, snapshotPath, home, error),
      })
    : Effect.void;
};

/**
 * Restores `home` from the pending migration's snapshot `record` under
 * `home.lock`:
 * 1. Verifies the snapshot folder is real and reaps any recorded processes of
 *    an earlier run (refusing if any still runs).
 * 2. Validates the whole `restore.json` v1 inventory, every path rule, the
 *    original `home.json`, live ancestors and every referenced blob BEFORE
 *    touching any live file.
 * 3. Removes every originally absent root first (freeing disk space).
 * 4. Restores every present root in place by hash, never following or keeping
 *    any link, recreating empty folders and setting modes.
 * 5. Durably writes the original `home.json` bytes back LAST.
 * 6. Durably removes `migrating.json` after that.
 *
 * The snapshot folder is never modified or removed, so a crash or full disk at
 * any point is repaired by running this again.
 */
export const restoreHome = Effect.fn("restore.restoreHome")(function* (
  home: string,
  record: Migrating,
  hooks?: RestoreHooks,
) {
  const snapshotPath = join(backupsFolder(home), record.snapshot);
  const hasSnapshot = yield* Effect.try({
    try: () => snapshotThere(home, record),
    catch: (error) => invalidEvidence(home, snapshotPath, `${snapshotPath}: ${problemText(error)}`),
  });
  if (!hasSnapshot) return yield* missingSnapshotRefusal(home, record.snapshot);

  // 1. Reap earlier recorded processes so no lingering child writes live roots.
  yield* reapBeforeRestore(home, snapshotPath, hooks);
  yield* notifyStep(home, snapshotPath, hooks, { kind: "reaped" });

  // 2. Validate the whole inventory, paths, original home.json and every blob.
  const validated = yield* validateSnapshot(home, record.snapshot, record.from);
  yield* notifyStep(home, snapshotPath, hooks, { kind: "validated" });

  // 3. Remove each originally absent root first (reclaims disk space on full disk).
  for (const root of validated.roots) {
    if (root.kind !== "absent") continue;
    const target = yield* resolveAbsentTarget(home, snapshotPath, root);
    if (!target) continue;
    yield* removeLiveTree(target).pipe(
      Effect.mapError((failure) => liveWriteRefusal(home, snapshotPath, target, failure.cause)),
    );
  }
  yield* notifyStep(home, snapshotPath, hooks, { kind: "absentRemoved" });

  // 4. Bring each present root back in place by hash.
  for (const root of validated.roots) {
    if (root.kind === "absent") continue;
    if (root.kind === "file") yield* restoreFileRoot(home, validated, root, hooks);
    else yield* restoreDirectoryRoot(home, validated, root, hooks);
    yield* notifyStep(home, snapshotPath, hooks, { kind: "wroteRoot", path: root.path });
  }

  // 4b. Flush every existing containing folder of every root bottom-up before
  //     `home.json` moves, so retries make earlier renames/deletions durable.
  yield* flushContainingFolders(home, snapshotPath, validated.roots, hooks);

  // 5. Durably restore original home.json LAST (sweeping abandoned temp siblings first).
  const homeJsonPath = join(home, "home.json");
  yield* sweepTempSiblings(home, "home.json");
  yield* writeFileDurably({
    source: { kind: "bytes", bytes: validated.homeJsonBytes },
    targetPath: homeJsonPath,
    relativePath: "home.json",
    mode: validated.homeJsonMode,
    ...(hooks ? { hooks } : {}),
  }).pipe(
    Effect.andThen(flushFolder(home, hooks)),
    Effect.mapError((failure) => liveWriteRefusal(home, snapshotPath, homeJsonPath, failure.cause)),
  );
  yield* notifyStep(home, snapshotPath, hooks, { kind: "wroteHomeJson" });

  // 6. Durably remove migrating.json only after home.json is durable.
  const migratingPath = migratingFile(home);
  yield* unlinkWithRetry(migratingPath).pipe(
    Effect.andThen(flushFolder(home, hooks)),
    Effect.mapError((failure) =>
      liveWriteRefusal(home, snapshotPath, migratingPath, failure.cause),
    ),
  );
  yield* notifyStep(home, snapshotPath, hooks, { kind: "removedMigrating" });
});
