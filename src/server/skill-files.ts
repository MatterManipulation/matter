import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { chmod, lstat, open, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SkillDocument, SkillEntry } from "../contract/skills.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { FileError, missingFile, replace } from "../sdk/files.ts";
import { rasterType } from "../sdk/images.ts";
import { readFrontField, splitSkillDocument } from "./skill-frontmatter.ts";

/** Maximum bytes read into UTF-8 text (2 MiB). */
export const SKILL_TEXT_MAX_BYTES = 2 * 1024 * 1024;
/** Maximum bytes read for inline image/PDF preview and content hashing (10 MiB). */
const SKILL_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
/** Maximum directory nesting walked inside a skill. */
const MAX_TREE_DEPTH = 64;
/** Maximum entries returned in one skill's tree listing. */
const MAX_TREE_ENTRIES = 2_000;

const OS_JUNK = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

const attempt = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({ try: call, catch: (cause) => new FileError({ cause }) });

const errnoOf = (cause: unknown): string =>
  (cause as NodeJS.ErrnoException | undefined)?.code ?? "";

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export class SkillLinked extends matterFailure<SkillLinked>()("SKILL_LINKED", {
  message: "This skill or file is a link, which Matter doesn't open or edit here.",
  guidance: "Edit the linked folder directly, or import a copy into Matter.",
}) {}

export class SkillPathInvalid extends matterFailure<SkillPathInvalid>()("SKILL_PATH_INVALID", {
  message: "That file or folder name can't be used here",
  guidance: "Use a plain relative name without leading dots, slashes, or reserved characters.",
}) {}

export class SkillEntryGone extends matterFailure<SkillEntryGone>()("SKILL_ENTRY_GONE", {
  message: "That file or folder is no longer there.",
  guidance: "Reload the skill's files to see what's there now.",
}) {}

export class SkillEntryExists extends matterFailure<SkillEntryExists>()("SKILL_ENTRY_EXISTS", {
  message: "A file or folder with that name already exists",
  guidance: "Choose a different name.",
}) {}

export class SkillFolderHoldsHidden extends matterFailure<SkillFolderHoldsHidden>()(
  "SKILL_FOLDER_HOLDS_HIDDEN",
  {
    message: "This folder also holds hidden files or links that aren't in the list",
    guidance: "Remove it from its folder on the computer, where you can see all of it.",
  },
) {}

export class SkillProtected extends matterFailure<SkillProtected>()("SKILL_PROTECTED", {
  message: "SKILL.md can't be moved or removed",
  guidance: "Edit SKILL.md directly, or rename or remove the whole skill.",
}) {}

export class SkillNotText extends matterFailure<SkillNotText>()("SKILL_NOT_TEXT", {
  message: "Only text files can be saved here",
  guidance: "Edit images, PDFs, or binary files outside Matter.",
}) {}

export class SkillFileChanged extends matterFailure<SkillFileChanged>()("SKILL_FILE_CHANGED", {
  message: "That file or folder changed since you opened it",
  guidance: "Reload it to see the latest changes before saving or changing it.",
}) {}

export class SkillWriteFailed extends matterFailure<SkillWriteFailed>()("SKILL_WRITE_FAILED", {
  fields: { report: Schema.String, cause: Schema.Defect() },
  unsent: ["report"],
  message: "Matter couldn't save that change",
  guidance: "Try again.",
}) {}

export class SkillUnreadable extends matterFailure<SkillUnreadable>()("SKILL_UNREADABLE", {
  fields: { report: Schema.String, cause: Schema.Defect() },
  unsent: ["report"],
  message: "Matter couldn't read that skill's files",
  guidance: "Try again.",
}) {}

const unreadable = (cause: unknown) => new SkillUnreadable({ report: reasonOf(cause), cause });
const writeFailed = (cause: unknown) => new SkillWriteFailed({ report: reasonOf(cause), cause });

const isInside = (parent: string, child: string): boolean => {
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

export const hashBytes = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

// The tree only needs a change indicator for navigation and structural
// edits. Opening and saving a document compare the actual file contents.
const entryRevision = (info: Stats): string =>
  createHash("sha256")
    .update(`entry:${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`)
    .digest("hex");

/** Splits and validates a slash-separated path relative to a skill folder. */
export function parseSkillPath(relativePath: string): readonly string[] | undefined {
  if (!relativePath || relativePath.startsWith("/") || relativePath.endsWith("/")) return undefined;
  const parts = relativePath.split("/");
  if (parts.length > MAX_TREE_DEPTH) return undefined;
  for (const segment of parts) {
    if (
      !segment ||
      segment.length > 255 ||
      segment === "." ||
      segment === ".." ||
      /[/\\:\0]/.test(segment)
    ) {
      return undefined;
    }
  }
  return parts;
}

/** Verifies `folder` is an existing real directory (not a symlink) and returns
 * its canonical path for containment checks. */
export const ensureRealSkillDir = (
  folder: string,
): Effect.Effect<string, SkillEntryGone | SkillLinked | SkillUnreadable> =>
  Effect.gen(function* () {
    const info = yield* attempt(() => lstat(folder)).pipe(
      Effect.catchIf(
        (failure) => missingFile(failure.cause),
        () => Effect.succeed(undefined),
      ),
      Effect.mapError(({ cause }) => unreadable(cause)),
    );
    if (!info) return yield* new SkillEntryGone();
    if (info.isSymbolicLink()) return yield* new SkillLinked();
    if (!info.isDirectory()) return yield* new SkillEntryGone();
    return yield* attempt(() => realpath(folder)).pipe(
      Effect.mapError(({ cause }) => unreadable(cause)),
    );
  });

/** Walks every path component inside `skillDir` with `lstat`, refusing any
 * symlink or non-directory intermediate segment. */
export const verifyPathSegments = (
  skillDir: string,
  segments: readonly string[],
  options: { readonly allowMissingTail?: boolean; readonly allowMissingParents?: boolean } = {},
): Effect.Effect<
  Stats | undefined,
  SkillLinked | SkillPathInvalid | SkillEntryGone | SkillUnreadable
> =>
  Effect.gen(function* () {
    let current = skillDir;
    let tailInfo: Stats | undefined;
    for (let i = 0; i < segments.length; i++) {
      current = join(current, segments[i] as string);
      const isTail = i === segments.length - 1;
      const info = yield* attempt(() => lstat(current)).pipe(
        Effect.catchIf(
          (failure) => missingFile(failure.cause),
          () => Effect.succeed(undefined),
        ),
        Effect.mapError(({ cause }) => unreadable(cause)),
      );
      if (!info) {
        if (isTail && options.allowMissingTail) return undefined;
        if (!isTail && options.allowMissingParents) return undefined;
        return yield* new SkillEntryGone();
      }
      if (info.isSymbolicLink()) return yield* new SkillLinked();
      if (!isTail && !info.isDirectory()) return yield* new SkillPathInvalid();
      if (isTail) tailInfo = info;
    }
    return tailInfo;
  });

/** Opens one regular file inside `skillDir` without following links and
 * without blocking on FIFOs, verifying containment in `realRoot`. */
export const readSafeFile = (
  skillDir: string,
  realRoot: string,
  relativePath: string,
): Effect.Effect<
  {
    readonly stat: Stats;
    readonly bytes: Buffer | undefined;
    readonly head: Buffer;
    readonly realPath: string;
    readonly revision: string;
  },
  SkillLinked | SkillPathInvalid | SkillEntryGone | SkillUnreadable
> =>
  Effect.gen(function* () {
    const segments = parseSkillPath(relativePath);
    if (!segments) return yield* new SkillPathInvalid();
    const info = yield* verifyPathSegments(skillDir, segments);
    if (!info) return yield* new SkillEntryGone();
    if (!info.isFile()) return yield* new SkillPathInvalid();
    const target = join(skillDir, ...segments);
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

    return yield* Effect.acquireUseRelease(
      attempt(() => open(target, flags)).pipe(
        Effect.mapError(({ cause }) => {
          const code = errnoOf(cause);
          if (code === "ELOOP") return new SkillLinked();
          if (code === "ENOENT") return new SkillEntryGone();
          if (code === "EISDIR") return new SkillPathInvalid();
          return unreadable(cause);
        }),
      ),
      (handle) =>
        Effect.gen(function* () {
          const opened = yield* attempt(() => handle.stat()).pipe(
            Effect.mapError(({ cause }) => unreadable(cause)),
          );
          if (!opened.isFile()) return yield* new SkillPathInvalid();
          const realTarget = yield* attempt(() => realpath(target)).pipe(
            Effect.mapError(({ cause }) => unreadable(cause)),
          );
          if (!isInside(realRoot, realTarget)) return yield* new SkillLinked();
          if (opened.size > SKILL_PREVIEW_MAX_BYTES) {
            const headBuf = Buffer.alloc(16);
            const { bytesRead } = yield* attempt(() => handle.read(headBuf, 0, 16, 0)).pipe(
              Effect.mapError(({ cause }) => unreadable(cause)),
            );
            return {
              stat: opened,
              bytes: undefined,
              head: headBuf.subarray(0, bytesRead),
              realPath: realTarget,
              revision: entryRevision(opened),
            };
          }
          const bytes = yield* attempt(() => handle.readFile()).pipe(
            Effect.mapError(({ cause }) => unreadable(cause)),
          );
          if (bytes.byteLength > SKILL_PREVIEW_MAX_BYTES) {
            return {
              stat: opened,
              bytes: undefined,
              head: bytes.subarray(0, 16),
              realPath: realTarget,
              revision: entryRevision(opened),
            };
          }
          return {
            stat: opened,
            bytes,
            head: bytes.subarray(0, 16),
            realPath: realTarget,
            revision: hashBytes(bytes),
          };
        }),
      (handle) => Effect.ignore(attempt(() => handle.close())),
    );
  });

const byCodePoint = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

const isJunk = (name: string) => OS_JUNK.has(name.toLowerCase());
const skipTreeName = (name: string) => name.startsWith(".") || isJunk(name);

/** Whether `folder` holds anything the tree leaves out, other than what the
 * system itself puts in folders: it can't go unseen with the rest. */
export const holdsUnlisted = (folder: string): Effect.Effect<boolean, SkillUnreadable> =>
  attempt(() => readdir(folder, { recursive: true, withFileTypes: true })).pipe(
    Effect.map(
      (found) =>
        found.length > MAX_TREE_ENTRIES ||
        found.some(
          (each) =>
            !(each.isFile() && isJunk(each.name)) &&
            (skipTreeName(each.name) || !(each.isFile() || each.isDirectory())),
        ),
    ),
    Effect.mapError(({ cause }) => unreadable(cause)),
  );

interface WalkResult {
  readonly revision: string;
  readonly entries: SkillEntry[];
}

const walkVisibleTree = (
  skillDir: string,
  realRoot: string,
  relDir: string,
  depth: number,
  budget: { count: number },
): Effect.Effect<WalkResult, SkillUnreadable> =>
  Effect.gen(function* () {
    const current = relDir ? join(skillDir, ...relDir.split("/")) : skillDir;
    if (relDir) {
      const real = yield* attempt(() => realpath(current)).pipe(
        Effect.mapError(({ cause }) => unreadable(cause)),
      );
      if (!isInside(realRoot, real)) return yield* unreadable("The folder moved");
    }
    const rawEntries = yield* attempt(() => readdir(current)).pipe(
      Effect.mapError(({ cause }) => unreadable(cause)),
    );
    const names = rawEntries.filter((name) => !skipTreeName(name)).sort(byCodePoint);

    const collected: SkillEntry[] = [];
    const children = createHash("sha256");

    for (const name of names) {
      if (budget.count >= MAX_TREE_ENTRIES) break;
      const rel = relDir ? `${relDir}/${name}` : name;
      const full = join(current, name);
      const info = yield* attempt(() => lstat(full)).pipe(
        Effect.catch(() => Effect.succeed(undefined)),
      );
      if (!info || info.isSymbolicLink()) continue;

      if (info.isDirectory()) {
        if (depth >= MAX_TREE_DEPTH) continue;
        budget.count += 1;
        const sub = yield* walkVisibleTree(skillDir, realRoot, rel, depth + 1, budget);
        collected.push({ path: rel, kind: "folder", size: 0, revision: sub.revision });
        collected.push(...sub.entries);
        children.update(`folder:${name}\0${sub.revision}`);
      } else if (info.isFile()) {
        budget.count += 1;
        const revision = entryRevision(info);
        collected.push({ path: rel, kind: "file", size: info.size, revision });
        children.update(`file:${name}\0${revision}`);
      }
    }
    const revision = children.digest("hex");
    return { revision, entries: collected };
  });

/** Flat listing of visible non-symlink folders and regular files inside a skill. */
export const listSkillTree = (
  skillDir: string,
): Effect.Effect<readonly SkillEntry[], SkillEntryGone | SkillLinked | SkillUnreadable> =>
  Effect.gen(function* () {
    const realRoot = yield* ensureRealSkillDir(skillDir);
    const { entries } = yield* walkVisibleTree(skillDir, realRoot, "", 0, { count: 0 });
    return entries;
  });

/** Computes the exact same revision that `listSkillTree` reports for a file or folder. */
export const computeEntryRevision = (
  skillDir: string,
  realRoot: string,
  relativePath: string,
): Effect.Effect<
  { readonly kind: "file" | "folder"; readonly revision: string },
  SkillLinked | SkillPathInvalid | SkillEntryGone | SkillUnreadable
> =>
  Effect.gen(function* () {
    const segments = parseSkillPath(relativePath);
    if (!segments) return yield* new SkillPathInvalid();
    const info = yield* verifyPathSegments(skillDir, segments);
    if (!info) return yield* new SkillEntryGone();
    if (info.isFile()) {
      return { kind: "file" as const, revision: entryRevision(info) };
    }
    if (info.isDirectory()) {
      const { revision } = yield* walkVisibleTree(
        skillDir,
        realRoot,
        relativePath,
        segments.length,
        {
          count: 0,
        },
      );
      return { kind: "folder" as const, revision };
    }
    return yield* new SkillPathInvalid();
  });

// ━━ File classification & safe data URLs ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const SCRIPT_LANGUAGES: Readonly<Record<string, string>> = {
  ".sh": "bash",
  ".bash": "bash",
  ".zsh": "bash",
  ".py": "python",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".jsx": "jsx",
  ".tsx": "tsx",
  ".rb": "ruby",
  ".go": "go",
  ".rs": "rust",
  ".ps1": "powershell",
  ".bat": "batch",
  ".cmd": "batch",
  ".sql": "sql",
  ".lua": "lua",
  ".pl": "perl",
  ".php": "php",
  ".swift": "swift",
  ".kt": "kotlin",
  ".java": "java",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".hpp": "cpp",
  ".cs": "csharp",
  ".r": "r",
  ".awk": "awk",
};

const TEXT_LANGUAGES: Readonly<Record<string, string>> = {
  ".json": "json",
  ".jsonc": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".toml": "toml",
  ".xml": "xml",
  ".html": "html",
  ".htm": "html",
  ".css": "css",
  ".scss": "scss",
  ".graphql": "graphql",
};

const MARKDOWN_EXTENSIONS = new Set([".md", ".mdx", ".markdown"]);

const isAvif = (bytes: Uint8Array): boolean =>
  bytes.byteLength >= 12 &&
  Buffer.from(bytes.subarray(4, 8)).toString("latin1") === "ftyp" &&
  /^avi[fs]$/.test(Buffer.from(bytes.subarray(8, 12)).toString("latin1"));

const isPdf = (bytes: Uint8Array): boolean =>
  bytes.byteLength >= 5 &&
  bytes[0] === 0x25 &&
  bytes[1] === 0x50 &&
  bytes[2] === 0x44 &&
  bytes[3] === 0x46 &&
  bytes[4] === 0x2d;

const shebangLanguage = (text: string): string | undefined => {
  const first = /^#!([^\r\n]+)/.exec(text)?.[1]?.trim();
  if (!first) return undefined;
  if (/\b(?:python[0-9.]*)\b/.test(first)) return "python";
  if (/\b(?:bash|zsh|sh|ash|dash)\b/.test(first)) return "bash";
  if (/\b(?:node|deno|bun)\b/.test(first)) return "javascript";
  if (/\bruby\b/.test(first)) return "ruby";
  if (/\bperl\b/.test(first)) return "perl";
  if (/\bpwsh\b/.test(first)) return "powershell";
  return "bash";
};

export const decodeUtf8Strict = (bytes: Uint8Array): string | undefined => {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
};

/** Classifies a file's raw bytes into a `SkillDocument`, using magic bytes for
 * images (safe `data:` URL) and PDFs (absolute disk path `diskPath`). */
export function documentFromBytes(
  relativePath: string,
  bytes: Uint8Array | undefined,
  revision: string,
  options: { readonly diskPath?: string; readonly head?: Uint8Array } = {},
): SkillDocument {
  const magic = bytes ?? options.head;
  if (magic && isPdf(magic) && options.diskPath) {
    return { kind: "pdf", content: options.diskPath, revision };
  }
  if (bytes === undefined) {
    return { kind: "binary", content: "", revision };
  }
  const raster = rasterType(bytes) ?? (isAvif(bytes) ? "image/avif" : undefined);
  if (raster) {
    if (bytes.byteLength > SKILL_PREVIEW_MAX_BYTES) {
      return { kind: "binary", content: "", revision };
    }
    return {
      kind: "image",
      content: `data:${raster};base64,${Buffer.from(bytes).toString("base64")}`,
      revision,
    };
  }
  const ext = extname(relativePath).toLowerCase();
  if (ext === ".svg" && bytes.byteLength <= SKILL_PREVIEW_MAX_BYTES) {
    const svgText = decodeUtf8Strict(bytes);
    if (svgText !== undefined && /<svg[\s/>]/i.test(svgText)) {
      return {
        kind: "image",
        content: `data:image/svg+xml;base64,${Buffer.from(bytes).toString("base64")}`,
        revision,
      };
    }
  }
  if (bytes.byteLength > SKILL_TEXT_MAX_BYTES) {
    return { kind: "binary", content: "", revision };
  }
  const text = decodeUtf8Strict(bytes);
  if (text === undefined) {
    return { kind: "binary", content: "", revision };
  }
  if (relativePath === "SKILL.md") {
    const parsed = splitSkillDocument(text);
    const description = readFrontField(parsed.front, "description") ?? "";
    return {
      kind: "markdown",
      content: parsed.body,
      revision,
      description,
    };
  }
  if (MARKDOWN_EXTENSIONS.has(ext)) {
    return { kind: "markdown", content: text, revision };
  }
  const scriptLang = SCRIPT_LANGUAGES[ext] ?? shebangLanguage(text);
  if (scriptLang) {
    return { kind: "script", content: text, revision, language: scriptLang };
  }
  const textLang = TEXT_LANGUAGES[ext];
  return {
    kind: "text",
    content: text,
    revision,
    ...(textLang ? { language: textLang } : {}),
  };
}

/** Reads and classifies one file inside a skill folder (personal or quark). */
export const readSkillDocument = (
  skillDir: string,
  relativePath: string,
): Effect.Effect<
  SkillDocument,
  SkillEntryGone | SkillLinked | SkillPathInvalid | SkillUnreadable
> =>
  Effect.gen(function* () {
    const realRoot = yield* ensureRealSkillDir(skillDir);
    const read = yield* readSafeFile(skillDir, realRoot, relativePath);
    return documentFromBytes(relativePath, read.bytes, read.revision, {
      diskPath: read.realPath,
      head: read.head,
    });
  });

/** Atomically overwrites an existing regular file only if it is still not a
 * symlink and its bytes still match `expectedRevision`. */
export const writeSkillFileAtomic = (
  target: string,
  nextBytes: Uint8Array,
  expectedRevision: string,
): Effect.Effect<void, SkillFileChanged | SkillLinked | SkillEntryGone | SkillWriteFailed> =>
  Effect.gen(function* () {
    const verifyUnchanged = Effect.gen(function* () {
      const info = yield* attempt(() => lstat(target)).pipe(
        Effect.catchIf(
          (failure) => missingFile(failure.cause),
          () => Effect.succeed(undefined),
        ),
        Effect.mapError(({ cause }) => writeFailed(cause)),
      );
      if (!info) return yield* new SkillEntryGone();
      if (info.isSymbolicLink()) return yield* new SkillLinked();
      if (!info.isFile()) return yield* new SkillFileChanged();
      const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
      const current = yield* Effect.acquireUseRelease(
        attempt(() => open(target, flags)).pipe(
          Effect.mapError(({ cause }) => {
            const code = errnoOf(cause);
            if (code === "ELOOP") return new SkillLinked();
            if (code === "ENOENT") return new SkillEntryGone();
            return writeFailed(cause);
          }),
        ),
        (handle) =>
          attempt(() => handle.readFile()).pipe(Effect.mapError(({ cause }) => writeFailed(cause))),
        (handle) => Effect.ignore(attempt(() => handle.close())),
      );
      if (hashBytes(current) !== expectedRevision) return yield* new SkillFileChanged();
      return info.mode & 0o777;
    });

    const mode = yield* verifyUnchanged;
    const temporary = join(dirname(target), `.${basename(target)}.${process.pid}.${randomUUID()}`);
    yield* Effect.gen(function* () {
      yield* attempt(async () => {
        await writeFile(temporary, nextBytes, { flag: "wx", mode });
        if (process.platform !== "win32") await chmod(temporary, mode);
      }).pipe(Effect.mapError(({ cause }) => writeFailed(cause)));
      yield* replace(temporary, target, Effect.asVoid(verifyUnchanged)).pipe(
        Effect.mapError((failure) =>
          failure instanceof FileError ? writeFailed(failure.cause) : failure,
        ),
      );
    }).pipe(
      Effect.catch((failure) =>
        Effect.ignore(attempt(() => rm(temporary, { force: true }))).pipe(
          Effect.andThen(Effect.fail(failure)),
        ),
      ),
    );
  }).pipe(Effect.uninterruptible);
