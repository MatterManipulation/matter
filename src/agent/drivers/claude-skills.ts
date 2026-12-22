import { lstat, mkdir, readdir, readlink, rmdir, stat, symlink, unlink } from "node:fs/promises";
import { join, posix, resolve, win32 } from "node:path";
import * as Effect from "effect/Effect";
import { failureAccount } from "../../sdk/errors.ts";
import { FileError, missingFile } from "../../sdk/files.ts";
import { engineFolder } from "./engine-folder.ts";

/** Where Claude Code keeps its skills folder: `<CLAUDE_CONFIG_DIR>/skills`
 * when `CLAUDE_CONFIG_DIR` is non-empty (matching Claude Code and its SDK),
 * else `<userHome>/.claude/skills`. */
export function claudeSkillsDir(
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const api = platform === "win32" ? win32 : posix;
  const configured = engineFolder(env, "CLAUDE_CONFIG_DIR", platform);
  return api.join(configured ?? api.join(userHome, ".claude"), "skills");
}

/** Strips Windows's `\\?\` prefix, which `readlink` returns for directory junctions. */
function stripExtendedPrefix(raw: string, platform: NodeJS.Platform): string {
  if (platform !== "win32") return raw;
  if (raw.startsWith("\\\\?\\UNC\\")) return `\\\\${raw.slice("\\\\?\\UNC\\".length)}`;
  return raw.startsWith("\\\\?\\") ? raw.slice("\\\\?\\".length) : raw;
}

/** Whether `rawTarget` from a link in `targetDir` points to `expected`. */
function pointsTo(
  targetDir: string,
  rawTarget: string,
  expected: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const api = platform === "win32" ? win32 : posix;
  const resolved = api.resolve(targetDir, stripExtendedPrefix(rawTarget, platform));
  const want = api.resolve(expected);
  return platform === "win32" ? resolved.toLowerCase() === want.toLowerCase() : resolved === want;
}

const fileStep = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (cause) => new FileError({ cause }) });

const codeOf = (cause: unknown): string | undefined =>
  cause !== null && typeof cause === "object" && "code" in cause && typeof cause.code === "string"
    ? cause.code
    : undefined;

const isGone = (cause: unknown): boolean => missingFile(cause) || codeOf(cause) === "ENOTDIR";

const ifGone = <A, B>(effect: Effect.Effect<A, FileError>, fallback: B) =>
  effect.pipe(
    Effect.catchIf(
      ({ cause }) => isGone(cause),
      () => Effect.succeed(fallback),
    ),
  );

/** Removes a symlink, or on Windows a directory junction (`rmdir` when
 * `unlink` refuses a directory reparse point). */
const removeLink = (path: string) =>
  fileStep(() => unlink(path)).pipe(
    Effect.catchIf(
      ({ cause }) =>
        process.platform === "win32" && ["EPERM", "EISDIR"].includes(codeOf(cause) ?? ""),
      () => fileStep(() => rmdir(path)),
    ),
  );

/** Links the person's skill folder `skill` into Claude's skills folder, as
 * `path`: a symlink on macOS/Linux, a directory junction on Windows (matching
 * `src/installer/build.ts`). Anything already there stays: it is Claude's
 * own skill, or this link. */
export const linkClaudeSkill = (skill: string, path: string) =>
  fileStep(() => symlink(skill, path, process.platform === "win32" ? "junction" : "dir")).pipe(
    Effect.catchIf(
      ({ cause }) => codeOf(cause) === "EEXIST",
      () => Effect.void,
    ),
  );

/** Keeps Claude's skills folder linked to the person's skills folder in two passes:
 * 1. Removes any dead link in `targetDir` pointing to `<sourceDir>/<same name>`.
 * 2. Links each folder in `sourceDir` holding `SKILL.md` not already in `targetDir`.
 * Real folders, live links, and links to other names or places stay untouched.
 * Any failure is logged as a warning and never stops the Claude session. */
export const syncClaudeSkills = Effect.fn("ClaudeSkills.sync")(function* (
  sourceDir: string,
  targetDir: string,
) {
  yield* Effect.gen(function* () {
    const sourceRoot = resolve(sourceDir);
    const targetRoot = resolve(targetDir);
    yield* fileStep(() => mkdir(targetRoot, { recursive: true }));

    // Pass 1: remove dead same-named links pointing into `sourceRoot`.
    for (const entry of yield* fileStep(() => readdir(targetRoot, { withFileTypes: true }))) {
      yield* Effect.gen(function* () {
        const entryPath = join(targetRoot, entry.name);
        const isLink =
          entry.isSymbolicLink() ||
          (yield* ifGone(
            fileStep(() => lstat(entryPath)).pipe(Effect.map((info) => info.isSymbolicLink())),
            false,
          ));
        if (!isLink) return;
        const rawTarget = yield* ifGone(
          fileStep(() => readlink(entryPath)),
          undefined,
        );
        if (
          rawTarget === undefined ||
          !pointsTo(targetRoot, rawTarget, join(sourceRoot, entry.name))
        )
          return;
        const alive = yield* ifGone(fileStep(() => stat(entryPath)).pipe(Effect.as(true)), false);
        if (!alive) yield* ifGone(removeLink(entryPath), undefined);
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning(`checking Claude skill ${entry.name}: ${failureAccount(error)}`),
        ),
      );
    }

    // Pass 2: link each skill folder (`SKILL.md` present) not already in `targetRoot`.
    const sourceEntries = yield* ifGone(
      fileStep(() => readdir(sourceRoot, { withFileTypes: true })),
      [] as const,
    );
    for (const entry of sourceEntries) {
      if (entry.name.startsWith(".")) continue;
      yield* Effect.gen(function* () {
        const entryPath = join(sourceRoot, entry.name);
        const isFolder =
          entry.isDirectory() ||
          (entry.isSymbolicLink() &&
            (yield* ifGone(
              fileStep(() => stat(entryPath)).pipe(Effect.map((info) => info.isDirectory())),
              false,
            )));
        if (!isFolder) return;
        const hasSkillMd = yield* ifGone(
          fileStep(() => stat(join(entryPath, "SKILL.md"))).pipe(
            Effect.map((info) => info.isFile()),
          ),
          false,
        );
        if (!hasSkillMd) return;
        yield* linkClaudeSkill(entryPath, join(targetRoot, entry.name));
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning(`linking skill ${entry.name} for Claude: ${failureAccount(error)}`),
        ),
      );
    }
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning(`linking skills for Claude: ${failureAccount(error)}`),
    ),
  );
});
