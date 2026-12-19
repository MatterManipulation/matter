import { lstat, mkdir, readdir, readlink, rmdir, stat, symlink, unlink } from "node:fs/promises";
import { join, posix, resolve, win32 } from "node:path";
import * as Effect from "effect/Effect";
import { failureAccount } from "../../sdk/errors.ts";
import { FileError, missingFile } from "../../sdk/files.ts";

/** One entry read from the person's skills folder (`~/.agents/skills`). */
export type SourceSkillEntry =
  | { readonly name: string; readonly kind: "folder"; readonly hasSkillMd: boolean }
  | { readonly name: string; readonly kind: "other" };

/** One entry read from Claude's skills folder (`~/.claude/skills`). */
export type TargetSkillEntry =
  | {
      readonly name: string;
      readonly kind: "link";
      /** Resolved target of the link. */
      readonly target: string;
      /** Whether what the link points to still exists on disk. */
      readonly targetExists: boolean;
    }
  | { readonly name: string; readonly kind: "other" };

/** Links to remove from and create in Claude's skills folder. */
export interface SkillLinkPlan {
  readonly remove: readonly string[];
  readonly create: readonly { readonly name: string; readonly target: string }[];
}

/** Where Claude Code keeps its skills folder: `<CLAUDE_CONFIG_DIR>/skills`
 * when `CLAUDE_CONFIG_DIR` is non-empty (as Claude Code and its SDK resolve
 * it), else `<userHome>/.claude/skills`. */
export function claudeSkillsDir(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const api = platform === "win32" ? win32 : posix;
  const configured = Object.entries(env)
    .find(([name]) =>
      platform === "win32"
        ? name.toUpperCase() === "CLAUDE_CONFIG_DIR"
        : name === "CLAUDE_CONFIG_DIR",
    )?.[1]
    ?.trim();
  const configDir = configured ? api.resolve(configured) : api.join(userHome, ".claude");
  return api.join(configDir, "skills");
}

/** Strips Windows's `\\?\` prefix, which `readlink` returns for directory junctions. */
function normalizeLinkTarget(raw: string, platform: NodeJS.Platform): string {
  if (platform !== "win32") return raw;
  if (raw.startsWith("\\\\?\\UNC\\")) return `\\\\${raw.slice("\\\\?\\UNC\\".length)}`;
  if (raw.startsWith("\\\\?\\")) return raw.slice("\\\\?\\".length);
  return raw;
}

/** Whether `candidate` points inside `root` (never `root` itself or a sibling
 * sharing its prefix). */
function pointsInside(root: string, candidate: string, platform: NodeJS.Platform): boolean {
  const api = platform === "win32" ? win32 : posix;
  const from = api.resolve(root);
  const to = api.resolve(normalizeLinkTarget(candidate, platform));
  const rel =
    platform === "win32"
      ? api.relative(from.toLowerCase(), to.toLowerCase())
      : api.relative(from, to);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${api.sep}`) && !api.isAbsolute(rel);
}

/** Plans which links to remove from and create in Claude's skills folder:
 * - removes any dead link pointing into `sourceDir`;
 * - creates a link for each folder in `sourceDir` holding a `SKILL.md` whose
 *   name is not already taken by a kept entry in Claude's skills folder;
 * - leaves every real folder, live link, and link pointing elsewhere alone. */
export function planClaudeSkillLinks(
  sourceDir: string,
  sourceEntries: readonly SourceSkillEntry[],
  targetEntries: readonly TargetSkillEntry[],
  platform: NodeJS.Platform = process.platform,
): SkillLinkPlan {
  const api = platform === "win32" ? win32 : posix;
  const root = api.resolve(sourceDir);
  const key = (name: string) => (platform === "win32" ? name.toLowerCase() : name);
  const remove: string[] = [];
  const kept = new Set<string>();
  for (const entry of targetEntries) {
    if (entry.kind === "link" && !entry.targetExists && pointsInside(root, entry.target, platform))
      remove.push(entry.name);
    else kept.add(key(entry.name));
  }
  const create: { readonly name: string; readonly target: string }[] = [];
  for (const entry of sourceEntries) {
    if (entry.kind !== "folder" || !entry.hasSkillMd) continue;
    if (kept.has(key(entry.name))) continue;
    kept.add(key(entry.name));
    create.push({ name: entry.name, target: api.join(root, entry.name) });
  }
  return { remove, create };
}

const fileStep = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (cause) => new FileError({ cause }) });

const isGone = (cause: unknown): boolean =>
  missingFile(cause) ||
  (cause !== null && typeof cause === "object" && "code" in cause && cause.code === "ENOTDIR");

const alreadyExists = (cause: unknown): boolean =>
  cause !== null && typeof cause === "object" && "code" in cause && cause.code === "EEXIST";

const readSourceEntries = Effect.fn("ClaudeSkills.readSource")(function* (sourceDir: string) {
  const dirents = yield* fileStep(() => readdir(sourceDir, { withFileTypes: true })).pipe(
    Effect.catchIf(
      ({ cause }) => isGone(cause),
      () => Effect.succeed([] as const),
    ),
  );
  const entries: SourceSkillEntry[] = [];
  for (const dirent of dirents) {
    const entryPath = join(sourceDir, dirent.name);
    const isFolder = dirent.isDirectory()
      ? true
      : dirent.isSymbolicLink()
        ? yield* fileStep(() => stat(entryPath)).pipe(
            Effect.map((info) => info.isDirectory()),
            Effect.catchIf(
              ({ cause }) => isGone(cause),
              () => Effect.succeed(false),
            ),
          )
        : false;
    if (!isFolder) {
      entries.push({ name: dirent.name, kind: "other" });
      continue;
    }
    const hasSkillMd = yield* fileStep(() => stat(join(entryPath, "SKILL.md"))).pipe(
      Effect.map((info) => info.isFile()),
      Effect.catchIf(
        ({ cause }) => isGone(cause),
        () => Effect.succeed(false),
      ),
    );
    entries.push({ name: dirent.name, kind: "folder", hasSkillMd });
  }
  return entries;
});

const readTargetEntries = Effect.fn("ClaudeSkills.readTarget")(function* (targetDir: string) {
  const dirents = yield* fileStep(() => readdir(targetDir, { withFileTypes: true })).pipe(
    Effect.catchIf(
      ({ cause }) => isGone(cause),
      () => Effect.succeed([] as const),
    ),
  );
  const entries: TargetSkillEntry[] = [];
  for (const dirent of dirents) {
    const entryPath = join(targetDir, dirent.name);
    const isLink = dirent.isSymbolicLink()
      ? true
      : yield* fileStep(() => lstat(entryPath)).pipe(
          Effect.map((info) => info.isSymbolicLink()),
          Effect.catchIf(
            ({ cause }) => isGone(cause),
            () => Effect.succeed(false),
          ),
        );
    if (!isLink) {
      entries.push({ name: dirent.name, kind: "other" });
      continue;
    }
    const rawTarget = yield* fileStep(() => readlink(entryPath)).pipe(
      Effect.catchIf(
        ({ cause }) => isGone(cause),
        () => Effect.succeed(undefined),
      ),
    );
    if (rawTarget === undefined) continue;
    const resolvedTarget = resolve(targetDir, normalizeLinkTarget(rawTarget, process.platform));
    const targetExists = yield* fileStep(() => stat(entryPath)).pipe(
      Effect.as(true),
      Effect.catchIf(
        ({ cause }) => isGone(cause),
        () => Effect.succeed(false),
      ),
    );
    entries.push({ name: dirent.name, kind: "link", target: resolvedTarget, targetExists });
  }
  return entries;
});

/** Removes a symlink, or on Windows a directory junction (`rmdir` when
 * `unlink` refuses a directory reparse point). */
const removeLink = (path: string) =>
  fileStep(() => unlink(path)).pipe(
    Effect.catchIf(
      ({ cause }) =>
        process.platform === "win32" &&
        ["EPERM", "EISDIR"].includes((cause as NodeJS.ErrnoException).code ?? ""),
      () => fileStep(() => rmdir(path)),
    ),
  );

/** Links a skill folder into Claude's skills folder: a directory symlink on
 * macOS/Linux, a directory junction on Windows (needs no elevated privilege,
 * matching `src/installer/build.ts`). */
const linkSkillFolder = (target: string, path: string) =>
  fileStep(() => symlink(target, path, process.platform === "win32" ? "junction" : "dir"));

/** Ensures Claude's skills folder exists, links each skill folder from
 * `sourceDir` (`~/.agents/skills`) not already present in `targetDir`, and
 * removes dead links in `targetDir` pointing into `sourceDir`. Per-entry
 * failures are logged and skipped; callers catch any top-level failure so
 * session startup is never blocked. */
export const syncClaudeSkills = Effect.fn("ClaudeSkills.sync")(function* (
  sourceDir: string,
  targetDir: string,
) {
  const sourceRoot = resolve(sourceDir);
  const targetRoot = resolve(targetDir);
  yield* fileStep(() => mkdir(targetRoot, { recursive: true }));
  const sourceEntries = yield* readSourceEntries(sourceRoot);
  const targetEntries = yield* readTargetEntries(targetRoot);
  const plan = planClaudeSkillLinks(sourceRoot, sourceEntries, targetEntries, process.platform);
  for (const name of plan.remove) {
    yield* removeLink(join(targetRoot, name)).pipe(
      Effect.catchIf(
        ({ cause }) => missingFile(cause),
        () => Effect.void,
      ),
      Effect.catch((error) =>
        Effect.logWarning(`removing dead Claude skill link ${name}: ${failureAccount(error)}`),
      ),
    );
  }
  for (const { name, target } of plan.create) {
    yield* linkSkillFolder(target, join(targetRoot, name)).pipe(
      Effect.catchIf(
        ({ cause }) => alreadyExists(cause),
        () => Effect.void,
      ),
      Effect.catch((error) =>
        Effect.logWarning(`linking skill ${name} for Claude: ${failureAccount(error)}`),
      ),
    );
  }
});
