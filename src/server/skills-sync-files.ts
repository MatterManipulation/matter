import { createHash, randomUUID } from "node:crypto";
import { createReadStream, watch } from "node:fs";
import { chmod, lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { createGunzip, gzip } from "node:zlib";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { type HeldBackReason, ONLY_HERE_FILE } from "../contract/skills.ts";
import {
  type BundleFile,
  isPortableSegment,
  isPortableSkillName,
  isPortableSkillPath,
  SKILLS_SYNC_LIMITS,
  SKILLS_SYNC_PROTOCOL,
  type SkillBundleHeader,
  skillBundleHeaderSchema,
} from "../contract/skills-sync.ts";
import type { ItemVersion } from "../contract/synced-items.ts";
import { STRICT } from "../home/file.ts";
import { failureAccount } from "../sdk/errors.ts";
import { FileError, missingFile, portable, removeTree, replace } from "../sdk/files.ts";
import { skillFolder } from "./person-skills.ts";

const gzipAsync = promisify(gzip);

/** OS metadata files ignored while scanning, hashing and packing so Finder or
 * Explorer never cause spurious sync churn. */
const OS_JUNK = new Set([".ds_store", "thumbs.db", "desktop.ini"]);
const isOsJunk = (name: string) => OS_JUNK.has(name.toLowerCase());

/** Staging directory beside `~/.agents/skills`: stays on the same filesystem
 * for atomic renames while remaining invisible to agent engines scanning the
 * skills folder. */
const skillsSyncStagingRoot = (skillsRoot: string) =>
  join(dirname(skillsRoot), ".matter-skills-sync");

const fileStep = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (cause) => new FileError({ cause }) });

const byCodePoint = (left: { path: string }, right: { path: string }) =>
  left.path < right.path ? -1 : left.path > right.path ? 1 : 0;

interface WalkedFile {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly exec: boolean;
}

type InspectedSkill =
  | {
      readonly kind: "unchanged";
      readonly name: string;
      readonly hash: string;
      readonly exec: readonly string[];
      readonly stat: string;
      readonly maxMtimeMs: number;
    }
  | {
      readonly kind: "hashed";
      readonly name: string;
      readonly hash: string;
      readonly exec: readonly string[];
      readonly stat: string;
      readonly maxMtimeMs: number;
    }
  | {
      readonly kind: "heldBack";
      readonly name: string;
      readonly reason: HeldBackReason;
    };

/** Digest of every file's path, size, mtime, ctime and (on POSIX) executable bit.
 * Include ctime to notice same-size edits that preserve modification time. */
const statDigest = (files: readonly WalkedFile[]): string => {
  const hash = createHash("sha256");
  const posix = process.platform !== "win32";
  for (const file of files) {
    hash.update(
      `${file.path.length}:${file.path}:${file.size}:${file.mtimeMs}:${file.ctimeMs}:${posix && file.exec ? "x" : "-"}\n`,
    );
  }
  return hash.digest("hex");
};

/** Include the executable bit so a chmod alone travels. Windows uses the
 * last received metadata for this bit when reading its local copy. */
const fileHeader = (path: string, size: number, exec: boolean) =>
  `${path.length}:${path}:${size}:${exec ? "x" : "-"}:`;

function hashSkillEntries(
  files: readonly { readonly path: string; readonly bytes: Uint8Array; readonly exec: boolean }[],
): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort(byCodePoint)) {
    hash.update(fileHeader(file.path, file.bytes.byteLength, file.exec));
    hash.update(file.bytes);
  }
  return hash.digest("hex");
}

const hashDiskFiles = (folder: string, files: readonly WalkedFile[]) =>
  Effect.gen(function* () {
    const hash = createHash("sha256");
    for (const file of files) {
      hash.update(fileHeader(file.path, file.size, file.exec));
      yield* Stream.fromAsyncIterable(
        createReadStream(join(folder, file.path)),
        (cause) => new FileError({ cause }),
      ).pipe(
        Stream.runForEach((chunk) =>
          Effect.sync(() => {
            hash.update(chunk);
          }),
        ),
      );
    }
    return hash.digest("hex");
  });

const MAX_WALK_DEPTH = 64;

/** Walks one skill folder, enforcing portability, regular-files-only, file
 * count and byte-size limits before reading any file content. */
const walkSkillFolder = (
  folder: string,
  preservedExec?: readonly string[],
): Effect.Effect<
  | { readonly ok: true; readonly files: readonly WalkedFile[]; readonly maxMtimeMs: number }
  | { readonly ok: false; readonly reason: HeldBackReason }
> =>
  Effect.gen(function* () {
    const rootInfo = yield* fileStep(() => lstat(folder)).pipe(
      Effect.catch(() => Effect.succeed(undefined)),
    );
    if (!rootInfo) return { ok: false as const, reason: "unreadable" as const };
    if (rootInfo.isSymbolicLink()) return { ok: false as const, reason: "link" as const };
    if (!rootInfo.isDirectory()) return { ok: false as const, reason: "unreadable" as const };

    const execSet = process.platform === "win32" ? new Set(preservedExec) : undefined;
    const files: WalkedFile[] = [];
    const seenLower = new Set<string>();
    let totalBytes = 0;
    // Copying a folder can give its directories newer timestamps than its files.
    let maxMtimeMs = 0;
    let held: HeldBackReason | undefined;

    const visit = (relativeDir: string, depth: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (held !== undefined) return;
        if (depth > MAX_WALK_DEPTH) {
          held = "name";
          return;
        }
        const current = relativeDir ? join(folder, relativeDir) : folder;
        const entries = yield* fileStep(() => readdir(current, { withFileTypes: true })).pipe(
          Effect.catch(() => {
            held = "unreadable";
            return Effect.succeed([]);
          }),
        );
        if (held !== undefined) return;
        if (depth === 0 && entries.some((entry) => entry.name === ONLY_HERE_FILE)) {
          held = "onlyHere";
          return;
        }
        for (const entry of entries) {
          if (held !== undefined) return;
          if (isOsJunk(entry.name)) continue;
          if (!isPortableSegment(entry.name)) {
            held = "name";
            return;
          }
          const rel = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
          const lowered = rel.toLowerCase();
          if (seenLower.has(lowered)) {
            held = "name";
            return;
          }
          seenLower.add(lowered);

          if (entry.isSymbolicLink()) {
            held = "link";
            return;
          }
          const full = join(folder, rel);
          const info = yield* fileStep(() => lstat(full)).pipe(
            Effect.catch(() => {
              held = "unreadable";
              return Effect.succeed(undefined);
            }),
          );
          if (!info || held !== undefined) return;
          if (info.isSymbolicLink()) {
            held = "link";
            return;
          }
          if (info.isDirectory()) {
            yield* visit(rel, depth + 1);
            continue;
          }
          if (!info.isFile()) {
            held = "unreadable";
            return;
          }
          if (files.length >= SKILLS_SYNC_LIMITS.maxSkillFiles) {
            held = "tooManyFiles";
            return;
          }
          totalBytes += info.size;
          if (totalBytes > SKILLS_SYNC_LIMITS.maxSkillBytes) {
            held = "tooLarge";
            return;
          }
          if (info.mtimeMs > maxMtimeMs) maxMtimeMs = info.mtimeMs;
          files.push({
            path: portable(rel),
            size: info.size,
            mtimeMs: info.mtimeMs,
            ctimeMs: info.ctimeMs,
            exec: execSet ? execSet.has(portable(rel)) : (info.mode & 0o100) !== 0,
          });
        }
      });

    yield* visit("", 0);
    if (held !== undefined) return { ok: false as const, reason: held };
    if (!files.some((file) => file.path === "SKILL.md")) {
      return { ok: false as const, reason: "unreadable" as const };
    }
    files.sort(byCodePoint);
    return { ok: true as const, files, maxMtimeMs };
  });

/** Inspects one skill folder, skipping byte hashing when `cached` matches its
 * current stat digest. */
const inspectSkill = (
  skillsRoot: string,
  name: string,
  cached?: { readonly hash: string; readonly stat?: string; readonly exec?: readonly string[] },
): Effect.Effect<InspectedSkill> =>
  Effect.gen(function* () {
    if (!isPortableSkillName(name)) {
      return { kind: "heldBack", name, reason: "name" };
    }
    const folder = skillFolder(skillsRoot, name);
    if (!folder) return { kind: "heldBack", name, reason: "name" };
    const walked = yield* walkSkillFolder(folder, cached?.exec);
    if (!walked.ok) return { kind: "heldBack", name, reason: walked.reason };
    const stat = statDigest(walked.files);
    if (cached && cached.stat === stat) {
      return {
        kind: "unchanged",
        name,
        hash: cached.hash,
        exec: cached.exec ?? [],
        stat,
        maxMtimeMs: walked.maxMtimeMs,
      };
    }
    const hashed = yield* hashDiskFiles(folder, walked.files).pipe(
      Effect.catch(() => Effect.succeed(undefined)),
    );
    if (hashed === undefined) return { kind: "heldBack", name, reason: "unreadable" };
    const exec = walked.files.filter((file) => file.exec).map((file) => file.path);
    return {
      kind: "hashed",
      name,
      hash: hashed,
      exec,
      stat,
      maxMtimeMs: walked.maxMtimeMs,
    };
  });

export interface ScanSkillsResult {
  readonly missing: boolean;
  readonly present: ReadonlyMap<
    string,
    {
      readonly hash: string;
      readonly exec: readonly string[];
      readonly stat: string;
      readonly maxMtimeMs: number;
    }
  >;
  readonly heldBack: ReadonlyMap<string, HeldBackReason>;
}

/** Scans `~/.agents/skills`, holding back links, oversized/non-portable skills
 * and case-colliding names, and hashing only skills whose stat digest moved. */
export const scanSkillsFolder = (
  skillsRoot: string,
  cached: Readonly<
    Record<
      string,
      { readonly hash: string | null; readonly stat?: string; readonly exec?: readonly string[] }
    >
  >,
): Effect.Effect<ScanSkillsResult, FileError> =>
  Effect.gen(function* () {
    const entries = yield* fileStep(() => readdir(skillsRoot, { withFileTypes: true })).pipe(
      Effect.catchIf(
        (failure) => missingFile(failure.cause),
        () => Effect.succeed(undefined),
      ),
    );
    const candidates = (entries ?? []).filter(
      (entry) => !entry.name.startsWith(".") && !entry.isFile(),
    );

    // Detect case-insensitive collisions across top-level skill names (e.g.
    // `Foo` and `foo` on Linux), which cannot coexist on macOS or Windows.
    const byLower = new Map<string, string[]>();
    for (const entry of candidates) {
      const lowered = entry.name.toLowerCase();
      const list = byLower.get(lowered) ?? [];
      list.push(entry.name);
      byLower.set(lowered, list);
    }
    const colliding = new Set<string>();
    for (const names of byLower.values()) {
      if (names.length > 1) for (const name of names) colliding.add(name);
    }

    const present = new Map<
      string,
      {
        readonly hash: string;
        readonly exec: readonly string[];
        readonly stat: string;
        readonly maxMtimeMs: number;
      }
    >();
    const heldBack = new Map<string, HeldBackReason>();

    const results = yield* Effect.forEach(
      candidates,
      (entry) => {
        if (colliding.has(entry.name)) {
          return Effect.succeed<InspectedSkill>({
            kind: "heldBack",
            name: entry.name,
            reason: "name",
          });
        }
        const prev = Object.hasOwn(cached, entry.name) ? cached[entry.name] : undefined;
        return inspectSkill(
          skillsRoot,
          entry.name,
          prev && prev.hash !== null
            ? {
                hash: prev.hash,
                ...(prev.stat !== undefined ? { stat: prev.stat } : {}),
                ...(prev.exec !== undefined ? { exec: prev.exec } : {}),
              }
            : undefined,
        );
      },
      { concurrency: 6 },
    );

    for (const item of results) {
      if (item.kind === "heldBack") {
        heldBack.set(item.name, item.reason);
      } else {
        present.set(item.name, {
          hash: item.hash,
          exec: item.exec,
          stat: item.stat,
          maxMtimeMs: item.maxMtimeMs,
        });
      }
    }
    return { missing: entries === undefined, present, heldBack };
  });

// ━━ Skill bundle wire framing ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface UnpackedSkillBundle {
  readonly header: SkillBundleHeader;
  readonly files: readonly {
    readonly path: string;
    readonly bytes: Buffer;
    readonly exec: boolean;
  }[];
}

const encodeHeader = Schema.encodeSync(Schema.fromJsonString(skillBundleHeaderSchema));

/** Packs one valid local skill folder into a gzipped binary bundle:
 * `[uint32BE headerLen][UTF-8 JSON header][concatenated raw file bytes]`. */
export const packSkillBundle = (
  skillsRoot: string,
  name: string,
  version: ItemVersion,
  preservedExec?: readonly string[],
): Effect.Effect<
  | { readonly ok: true; readonly gzipped: Buffer; readonly hash: string }
  | { readonly ok: false; readonly reason: HeldBackReason | "missing" }
> =>
  Effect.gen(function* () {
    if (!isPortableSkillName(name)) return { ok: false as const, reason: "name" as const };
    const folder = skillFolder(skillsRoot, name);
    if (!folder) return { ok: false as const, reason: "name" as const };
    const exists = yield* fileStep(() => lstat(folder)).pipe(
      Effect.as(true),
      Effect.catchIf(
        (failure) => missingFile(failure.cause),
        () => Effect.succeed(false),
      ),
      Effect.catch(() => Effect.succeed(true)),
    );
    if (!exists) return { ok: false as const, reason: "missing" as const };

    const walked = yield* walkSkillFolder(folder, preservedExec);
    if (!walked.ok) return { ok: false as const, reason: walked.reason };

    const buffers: Buffer[] = [];
    const headerFiles: BundleFile[] = [];
    const hash = createHash("sha256");
    let totalBytes = 0;

    for (const entry of walked.files) {
      const data = yield* fileStep(() => readFile(join(folder, entry.path))).pipe(
        Effect.catch(() => Effect.succeed(undefined)),
      );
      if (data === undefined) return { ok: false as const, reason: "unreadable" as const };
      totalBytes += data.byteLength;
      if (totalBytes > SKILLS_SYNC_LIMITS.maxSkillBytes) {
        return { ok: false as const, reason: "tooLarge" as const };
      }
      hash.update(fileHeader(entry.path, data.byteLength, entry.exec));
      hash.update(data);
      headerFiles.push({
        path: entry.path,
        size: data.byteLength,
        ...(entry.exec ? { exec: true as const } : {}),
      });
      buffers.push(data);
    }

    const digest = hash.digest("hex");
    const header: SkillBundleHeader = {
      protocol: SKILLS_SYNC_PROTOCOL,
      name,
      version,
      hash: digest,
      files: headerFiles,
    };
    const headerBuf = Buffer.from(encodeHeader(header), "utf8");
    if (headerBuf.byteLength > SKILLS_SYNC_LIMITS.maxBundleHeaderBytes) {
      return { ok: false as const, reason: "tooManyFiles" as const };
    }
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32BE(headerBuf.byteLength, 0);
    const raw = Buffer.concat([prefix, headerBuf, ...buffers]);
    const gzipped = yield* fileStep(() => gzipAsync(raw)).pipe(
      Effect.catch(() => Effect.succeed(undefined)),
    );
    if (!gzipped) return { ok: false as const, reason: "unreadable" as const };
    return { ok: true as const, gzipped, hash: digest };
  });

/** Decompresses gzip bytes with a hard uncompressed size ceiling so corrupt or
 * hostile payloads cannot exhaust memory. */
const gunzipBounded = (bytes: Buffer, maxBytes: number): Promise<Buffer | undefined> =>
  new Promise((resolve) => {
    const gunzip = createGunzip();
    const parts: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (value: Buffer | undefined) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    gunzip.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        parts.length = 0;
        gunzip.destroy();
        finish(undefined);
        return;
      }
      parts.push(chunk);
    });
    gunzip.on("error", () => finish(undefined));
    gunzip.on("end", () => finish(Buffer.concat(parts)));
    gunzip.end(bytes);
  });

const decodeHeader = Schema.decodeUnknownOption(Schema.fromJsonString(skillBundleHeaderSchema), {
  ...STRICT,
});

/** Validates and unpacks a skill bundle, verifying framing, schema, portable
 * paths, case-collision / directory-prefix safety, byte limits and SHA-256. */
export const unpackSkillBundle = (
  wireBytes: Buffer,
  compressed: boolean,
): Effect.Effect<UnpackedSkillBundle | undefined> =>
  Effect.gen(function* () {
    const raw = compressed
      ? yield* Effect.promise(() =>
          gunzipBounded(wireBytes, SKILLS_SYNC_LIMITS.maxUncompressedItemBytes),
        )
      : wireBytes.byteLength <= SKILLS_SYNC_LIMITS.maxUncompressedItemBytes
        ? wireBytes
        : undefined;
    if (!raw || raw.byteLength < 4) return undefined;
    const headerLen = raw.readUInt32BE(0);
    if (
      headerLen === 0 ||
      headerLen > SKILLS_SYNC_LIMITS.maxBundleHeaderBytes ||
      4 + headerLen > raw.byteLength
    ) {
      return undefined;
    }
    const headerOpt = decodeHeader(raw.subarray(4, 4 + headerLen).toString("utf8"));
    if (headerOpt._tag === "None") return undefined;
    const header = headerOpt.value;
    if (header.protocol !== SKILLS_SYNC_PROTOCOL) return undefined;

    // Validate paths: portable, no case-insensitive duplicates, no file/dir
    // prefix conflict (e.g. file "a" and file "a/b").
    const seenFiles = new Set<string>();
    const seenDirs = new Set<string>();
    let totalSize = 0;
    for (const entry of header.files) {
      if (!isPortableSkillPath(entry.path)) return undefined;
      const lowered = entry.path.toLowerCase();
      if (seenFiles.has(lowered) || seenDirs.has(lowered)) return undefined;
      const parts = lowered.split("/");
      let prefix = "";
      for (let i = 0; i < parts.length - 1; i++) {
        prefix = prefix ? `${prefix}/${parts[i]}` : (parts[i] ?? "");
        if (seenFiles.has(prefix)) return undefined;
        seenDirs.add(prefix);
      }
      seenFiles.add(lowered);
      totalSize += entry.size;
      if (totalSize > SKILLS_SYNC_LIMITS.maxSkillBytes) return undefined;
    }
    if (4 + headerLen + totalSize !== raw.byteLength) return undefined;

    const files: { readonly path: string; readonly bytes: Buffer; readonly exec: boolean }[] = [];
    let offset = 4 + headerLen;
    for (const entry of header.files) {
      const slice = raw.subarray(offset, offset + entry.size);
      offset += entry.size;
      files.push({ path: entry.path, bytes: slice, exec: entry.exec === true });
    }

    if (!files.some((file) => file.path === "SKILL.md")) return undefined;
    const computed = hashSkillEntries(files);
    if (computed !== header.hash) return undefined;
    return { header, files };
  });

// ━━ Atomic staging, swap and safe removal ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Removes leftovers left by an earlier crash in the staging directory. */
export const cleanupSkillsSyncStaging = (skillsRoot: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    const staging = skillsSyncStagingRoot(skillsRoot);
    const entries = yield* fileStep(() => readdir(staging)).pipe(
      Effect.catch(() => Effect.succeed([])),
    );
    for (const name of entries) {
      if (name.startsWith("in-") || name.startsWith("old-") || name.startsWith("rm-")) {
        yield* Effect.ignore(removeTree(join(staging, name)));
      }
    }
  });

export type ApplySkillOutcome =
  | { readonly kind: "applied"; readonly stat: string }
  | { readonly kind: "heldBack" }
  | { readonly kind: "changedLocally" }
  | { readonly kind: "failed"; readonly cause: unknown };

/** Builds `bundle` in the hidden staging folder beside `~/.agents/skills`,
 * verifies the target skill has not changed locally since scan, and swaps it
 * in whole. Never writes outside `skillsRoot` and its sibling staging folder. */
export const applySkillBundle = (
  skillsRoot: string,
  bundle: UnpackedSkillBundle,
  expectedLocal:
    | { readonly hash: string | null; readonly stat?: string; readonly exec?: readonly string[] }
    | undefined,
): Effect.Effect<ApplySkillOutcome> =>
  Effect.gen(function* () {
    const { name } = bundle.header;
    const target = skillFolder(skillsRoot, name);
    if (!target || !isPortableSkillName(name)) return { kind: "heldBack" as const };

    const stagingRoot = skillsSyncStagingRoot(skillsRoot);
    const staged = join(stagingRoot, `in-${randomUUID()}`);
    const backup = join(stagingRoot, `old-${randomUUID()}`);

    const buildStaged = Effect.gen(function* () {
      yield* fileStep(() => mkdir(stagingRoot, { recursive: true, mode: 0o700 }));
      yield* fileStep(() => mkdir(skillsRoot, { recursive: true }));
      yield* fileStep(() => mkdir(staged, { recursive: true }));
      const madeDirs = new Set<string>();
      for (const file of bundle.files) {
        const dest = join(staged, file.path);
        const dir = dirname(dest);
        if (dir !== staged && !madeDirs.has(dir)) {
          yield* fileStep(() => mkdir(dir, { recursive: true }));
          madeDirs.add(dir);
        }
        yield* fileStep(() => writeFile(dest, file.bytes));
        if (process.platform !== "win32" && file.exec) {
          yield* fileStep(() => chmod(dest, 0o755));
        }
      }
    });

    // Uninterruptible swap: when this group ends, the skill at `target` is
    // either the previous complete copy or the new complete copy, never absent
    // and never half-written inside `~/.agents/skills`.
    const swapped = yield* Effect.gen(function* () {
      yield* buildStaged;
      // Staging may take hundreds of writes. Check the local copy only
      // once the replacement is complete, immediately before the swap.
      const localInfo = yield* fileStep(() => lstat(target)).pipe(
        Effect.catchIf(
          (failure) => missingFile(failure.cause),
          () => Effect.succeed(undefined),
        ),
        Effect.catch((error) => Effect.succeed(error)),
      );
      if (localInfo instanceof FileError) {
        return { kind: "failed" as const, cause: localInfo.cause };
      }
      const targetExisted = localInfo !== undefined;
      if (targetExisted) {
        if (localInfo.isSymbolicLink()) return { kind: "heldBack" as const };
        if (!expectedLocal || expectedLocal.hash === null) {
          return { kind: "changedLocally" as const };
        }
        const now = yield* inspectSkill(skillsRoot, name, {
          hash: expectedLocal.hash,
          ...(expectedLocal.stat !== undefined ? { stat: expectedLocal.stat } : {}),
          ...(expectedLocal.exec ? { exec: expectedLocal.exec } : {}),
        });
        if (now.kind === "heldBack") return { kind: "heldBack" as const };
        if (now.hash !== expectedLocal.hash) return { kind: "changedLocally" as const };
        yield* replace(target, backup);
        const moved = yield* inspectSkill(stagingRoot, basename(backup), now);
        if (moved.kind === "heldBack" || moved.hash !== now.hash) {
          yield* replace(backup, target);
          return { kind: "changedLocally" as const };
        }
      } else if (expectedLocal && expectedLocal.hash !== null) {
        // It existed when scanned and disappeared meanwhile: let the next scan record removal.
        return { kind: "changedLocally" as const };
      }

      if (!targetExisted) {
        yield* replace(staged, target);
      } else {
        yield* replace(staged, target).pipe(
          Effect.catch((error) =>
            Effect.ignore(replace(backup, target)).pipe(Effect.andThen(Effect.fail(error))),
          ),
        );
        yield* Effect.ignore(removeTree(backup));
      }
    }).pipe(
      Effect.uninterruptible,
      Effect.ensuring(Effect.ignore(removeTree(staged))),
      Effect.catch(({ cause }) => Effect.succeed({ kind: "failed" as const, cause })),
    );

    if (swapped !== undefined) return swapped;
    const post = yield* inspectSkill(skillsRoot, name, {
      hash: bundle.header.hash,
      exec: bundle.files.filter((file) => file.exec).map((file) => file.path),
    });
    // Never cache the stat of a subsequent local edit under the incoming hash.
    const stat = post.kind !== "heldBack" && post.hash === bundle.header.hash ? post.stat : "";
    return { kind: "applied" as const, stat };
  });

const notRemoved = (name: string) => (error: FileError) =>
  Effect.as(
    Effect.logWarning(`Skills sync couldn't remove ${name}: ${failureAccount(error.cause)}`),
    "failed" as const,
  );

export type RemoveSkillOutcome = "removed" | "heldBack" | "changedLocally" | "failed";

/** Safely removes `name` locally after verifying it is neither a link nor
 * edited locally since scan. Moves it into staging before deleting so the
 * entry disappears atomically. */
export const removeSkillSafely = (
  skillsRoot: string,
  name: string,
  expectedLocal:
    | { readonly hash: string | null; readonly stat?: string; readonly exec?: readonly string[] }
    | undefined,
): Effect.Effect<RemoveSkillOutcome> =>
  Effect.gen(function* () {
    const target = skillFolder(skillsRoot, name);
    if (!target || !isPortableSkillName(name)) return "heldBack" as const;
    const info = yield* fileStep(() => lstat(target)).pipe(
      Effect.catchIf(
        (failure) => missingFile(failure.cause),
        () => Effect.succeed(undefined),
      ),
      Effect.catch(notRemoved(name)),
    );
    if (info === undefined) return "removed" as const;
    if (info === "failed") return "failed" as const;
    if (info.isSymbolicLink()) return "heldBack" as const;
    if (!expectedLocal || expectedLocal.hash === null) return "changedLocally" as const;

    const now = yield* inspectSkill(skillsRoot, name, {
      hash: expectedLocal.hash,
      ...(expectedLocal.stat !== undefined ? { stat: expectedLocal.stat } : {}),
      ...(expectedLocal.exec ? { exec: expectedLocal.exec } : {}),
    });
    if (now.kind === "heldBack") return "heldBack" as const;
    if (now.hash !== expectedLocal.hash) return "changedLocally" as const;

    const stagingRoot = skillsSyncStagingRoot(skillsRoot);
    const trash = join(stagingRoot, `rm-${randomUUID()}`);
    // Uninterruptible move out of `~/.agents/skills`, then cleanup.
    return yield* Effect.gen(function* () {
      yield* fileStep(() => mkdir(stagingRoot, { recursive: true, mode: 0o700 }));
      yield* replace(target, trash);
      const moved = yield* inspectSkill(stagingRoot, basename(trash), now);
      if (moved.kind === "heldBack" || moved.hash !== now.hash) {
        yield* replace(trash, target);
        return "changedLocally" as const;
      }
      yield* Effect.ignore(removeTree(trash));
      return "removed" as const;
    }).pipe(Effect.uninterruptible, Effect.catch(notRemoved(name)));
  });

// ━━ Lightweight folder watcher ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** When the person enables sharing on a fresh machine, neither the
 * skills folder nor its parent may exist yet. Start watching before
 * the first incoming copy arrives. A failed start retries on the next scan. */
export const startSkillsWatcher = (skillsRoot: string, onChange: () => void) =>
  Effect.gen(function* () {
    yield* fileStep(() => mkdir(skillsRoot, { recursive: true, mode: 0o700 }));
    const watcher = yield* Effect.try({
      try: () =>
        watch(skillsRoot, { recursive: true }, (_event, filename) => {
          if (typeof filename === "string") {
            const first = filename.split(/[/\\]/)[0] ?? "";
            if (first.startsWith(".") || isOsJunk(first)) return;
          }
          onChange();
        }),
      catch: (cause) => new FileError({ cause }),
    });
    watcher.on("error", () => watcher.close());
    return () => watcher.close();
  });
