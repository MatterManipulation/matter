import { createHash, randomUUID } from "node:crypto";
import {
  constants,
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { linkClaudeSkill } from "../agent/drivers/claude-skills.ts";
import {
  type GivenSkills,
  ONLY_HERE_FILE,
  type SkillChange,
  type SkillDocument,
  type SkillEntry,
  type SkillNotGiven,
  type YourSkill,
} from "../contract/skills.ts";
import { isPortableSkillName, isPortableSkillPath } from "../contract/skills-sync.ts";
import { AGENT_ENGINES, type AgentEngine } from "../sdk/agents.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { failureAccount } from "../sdk/errors.ts";
import { FileError, missingFile, removeTree, replace } from "../sdk/files.ts";
import { problemOf } from "../sdk/problems.ts";
import { frontField, skillFile, skillTitle } from "../sdk/skill-file.ts";
import {
  computeEntryRevision,
  decodeUtf8Strict,
  documentFromBytes,
  ensureRealSkillDir,
  hashBytes,
  holdsUnlisted,
  listSkillTree,
  parseSkillPath,
  readSafeFile,
  readSkillDocument,
  SKILL_TEXT_MAX_BYTES,
  SkillEntryExists,
  SkillEntryGone,
  SkillFileChanged,
  SkillFolderHoldsHidden,
  SkillLinked,
  SkillNotText,
  SkillPathInvalid,
  SkillProtected,
  SkillUnreadable,
  SkillWriteFailed,
  verifyPathSegments,
  writeSkillFileAtomic,
} from "./skill-files.ts";
import {
  createSkillMarkdown,
  readFrontField,
  renameSkillMarkdown,
  splitSkillDocument,
  updateSkillMarkdown,
} from "./skill-frontmatter.ts";

export {
  SkillEntryExists,
  SkillFileChanged,
  SkillLinked,
  SkillNotText,
  SkillPathInvalid,
  SkillProtected,
} from "./skill-files.ts";

const SKILL_FILE = "SKILL.md";
/** How many skills are read at once as the list is read. */
const READ_AT_ONCE = 8;
/** A name the Agent Skills standard allows, which an imported, created or
 * renamed skill's folder takes. */
const STANDARD_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const STANDARD_NAME_MAX = 64;

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
/** One native call, its refusal kept as it is for the caller to read. */
const attempt = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({ try: call, catch: (cause) => new FileError({ cause }) });
/** A native refusal the system names `code`. */
const refusedAs =
  (...codes: string[]) =>
  (failure: FileError) =>
    codes.includes((failure.cause as NodeJS.ErrnoException | undefined)?.code ?? "");
const absent = (failure: FileError) => missingFile(failure.cause);
const writeFailed = (cause: unknown) => new SkillWriteFailed({ report: reasonOf(cause), cause });
const unreadable = (cause: unknown) => new SkillUnreadable({ report: reasonOf(cause), cause });

export class SkillsUnreadable extends matterFailure<SkillsUnreadable>()("SKILLS_UNREADABLE", {
  fields: { report: Schema.String, cause: Schema.Defect() },
  unsent: ["report"],
  message: "Matter couldn't read your skills",
  guidance: "Ask an agent to check your skills folder, then try again.",
}) {}

class SkillMetadataInvalid extends matterFailure<SkillMetadataInvalid>()("SKILL_METADATA_INVALID", {
  message: "Matter couldn’t change this skill’s name or description",
  guidance: "Check the fields at the top of SKILL.md for missing or duplicate values.",
}) {}

export class SkillGone extends matterFailure<SkillGone>()("SKILL_GONE", {
  message: "That skill is no longer there.",
}) {}

export class SkillChanged extends matterFailure<SkillChanged>()("SKILL_CHANGED", {
  message: "That skill changed since you opened it",
  guidance: "Look at it again before you change or remove it.",
}) {}

class SkillNotRemoved extends matterFailure<SkillNotRemoved>()("SKILL_NOT_REMOVED", {
  fields: { report: Schema.String, cause: Schema.Defect() },
  unsent: ["report"],
  message: "Matter couldn't remove that skill",
  guidance: "Try again.",
}) {}

export class NoSkillInFolder extends matterFailure<NoSkillInFolder>()("SKILL_NOT_IN_FOLDER", {
  message: "That folder holds no skill",
  guidance: "Choose the folder that holds its SKILL.md file.",
}) {}

export class SkillNameUnusable extends matterFailure<SkillNameUnusable>()("SKILL_NAME_UNUSABLE", {
  fields: { skill: Schema.String },
  unsent: ["skill"],
  message: "That skill's name can't be used",
  guidance: `A skill's name is lowercase letters, numbers and hyphens, at most ${STANDARD_NAME_MAX} of them.`,
}) {}

export class SkillExists extends matterFailure<SkillExists>()("SKILL_EXISTS", {
  fields: { skill: Schema.String },
  message: ({ skill }) => `You already have a skill named ${skillTitle(skill)}`,
  guidance: "Choose a different name, or remove the existing skill first.",
}) {}

export class SkillHoldsLinks extends matterFailure<SkillHoldsLinks>()("SKILL_HOLDS_LINKS", {
  fields: { link: Schema.String },
  unsent: ["link"],
  message: "That folder holds a link, which Matter doesn't import",
  guidance: "Copy the linked files into the folder as real files, then import again.",
}) {}

export class SkillNotImported extends matterFailure<SkillNotImported>()("SKILL_NOT_IMPORTED", {
  fields: { report: Schema.String, cause: Schema.Defect() },
  unsent: ["report"],
  message: "Matter couldn't import that skill",
  guidance: "Try again.",
}) {}

class SkillNotGivenToAll extends matterFailure<SkillNotGivenToAll>()("SKILL_NOT_GIVEN_TO_ALL", {
  fields: { report: Schema.String, cause: Schema.Defect() },
  unsent: ["report"],
  message: "Matter couldn't move this skill",
  guidance: "It is still where it was.",
}) {}

const notGiven = (cause: unknown) => new SkillNotGivenToAll({ report: reasonOf(cause), cause });

const notImported = (cause: unknown) => new SkillNotImported({ report: reasonOf(cause), cause });

const isStandardSkillName = (name: string) =>
  name.length > 0 &&
  name.length <= STANDARD_NAME_MAX &&
  STANDARD_NAME.test(name) &&
  isPortableSkillName(name);

const isWritableRelativePath = (relativePath: string): readonly string[] | undefined => {
  if (!isPortableSkillPath(relativePath)) return undefined;
  const segments = parseSkillPath(relativePath);
  if (!segments || segments.some((segment) => segment.startsWith("."))) return undefined;
  return segments;
};

/** The folder of the person's skill `name` in `root`: exactly one name in
 * it, never a path that leads elsewhere, whatever the page sent. */
export const skillFolder = (root: string, name: string): string | undefined => {
  if (!name || name === "." || name === ".." || /[/\\:\0]/.test(name)) return undefined;
  const folder = join(root, name);
  return dirname(folder) === root && basename(folder) === name ? folder : undefined;
};

/** What a skill's revision is made of: whether its folder is a link and to
 * where, and its `SKILL.md` as it reads now. */
const revisionOf = (link: string | undefined, text: string | undefined) =>
  createHash("sha256")
    .update(JSON.stringify([link ?? null, text ?? null]))
    .digest("hex");

/** Where `path` leads, links followed; none where it leads nowhere. */
const realOf = (path: string) =>
  attempt(() => realpath(path)).pipe(Effect.orElseSucceed(() => undefined));

/** Whether Claude's skills folder (`claudeRoot`) holds another skill of
 * `name` than the person's `folder`: a real folder, or a link elsewhere.
 * Claude reads that one, and Matter's link to theirs is never made
 * (`syncClaudeSkills`). One that leads to the same place is this skill. */
const claudeHasOwnOf = (claudeRoot: string, name: string, folder: string) =>
  Effect.gen(function* () {
    const theirs = yield* realOf(join(claudeRoot, name));
    if (theirs === undefined) return false;
    return theirs !== (yield* realOf(folder));
  });

/** One of the person's skills as it is now: a folder, or a link to one,
 * whose `SKILL.md` reads or can't. None where it is no skill: a file, or
 * gone. A link Matter can't follow is a skill that can't be read. */
const readSkill = (root: string, name: string, linked: boolean, claudeRoot?: string) =>
  Effect.gen(function* () {
    const folder = join(root, name);
    const link = linked
      ? yield* attempt(() => readlink(folder)).pipe(Effect.orElseSucceed(() => ""))
      : undefined;
    // A link Matter can't follow, or a folder it can't open, is a skill
    // that can't be read: shown so, never left out.
    const kind = yield* attempt(() => stat(folder)).pipe(
      Effect.map((info) => (info.isDirectory() ? "folder" : "other")),
      Effect.orElseSucceed(() => "unreachable" as const),
    );
    if (kind === "other") return undefined;
    const file = join(folder, SKILL_FILE);
    const text =
      kind === "folder"
        ? yield* attempt(() => readFile(file, "utf8")).pipe(Effect.orElseSucceed(() => undefined))
        : undefined;
    const claudeHasOwn =
      claudeRoot !== undefined && (yield* claudeHasOwnOf(claudeRoot, name, folder));
    const onlyHere = yield* attempt(() => lstat(join(folder, ONLY_HERE_FILE))).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    const seen = { name, revision: revisionOf(link, text), linked, claudeHasOwn, onlyHere };
    if (text === undefined) return { ...seen, files: folder, state: "unreadable" } as YourSkill;
    const parsed = splitSkillDocument(text);
    const description = readFrontField(parsed.front, "description");
    return {
      ...seen,
      files: file,
      state: "ready",
      ...(description ? { description } : {}),
    } as YourSkill;
  });

/** Every name in the skills folder that may be a skill: not hidden, as an
 * import's copy on its way is. A folder that isn't there holds none. */
const namesIn = (root: string) =>
  attempt(() => readdir(root, { withFileTypes: true })).pipe(
    Effect.catchIf(absent, () => Effect.succeed([])),
    Effect.mapError(({ cause }) => new SkillsUnreadable({ report: reasonOf(cause), cause })),
    Effect.map((entries) =>
      entries
        .filter((entry) => !entry.name.startsWith(".") && !entry.isFile())
        .map((entry) => ({ name: entry.name, linked: entry.isSymbolicLink() })),
    ),
  );

/** Each agent's own skills folder, which most other agents don't read. */
export type OwnSkillsFolders = Readonly<Record<AgentEngine, string>>;

/** The skills in `only`'s own folder. Left out: one that leads to a skill in
 * `root` (Matter's links for Claude), or that one in `root` leads to, since
 * every agent gets those, and a folder with no `SKILL.md`. An agent's folder
 * that can't be read is as closed to the agent: it lists none. */
const onlyIn = (root: string, only: AgentEngine, folder: string) =>
  Effect.gen(function* () {
    const names = yield* namesIn(folder);
    if (names.length === 0) return [];
    const shared = yield* realOf(root);
    const given = new Set(
      yield* Effect.forEach(yield* namesIn(root), ({ name }) => realOf(join(root, name)), {
        concurrency: READ_AT_ONCE,
      }),
    );
    return yield* Effect.forEach(
      names,
      ({ name, linked }) =>
        Effect.gen(function* () {
          const real = yield* realOf(join(folder, name));
          if (!real || given.has(real) || (shared && real.startsWith(shared + sep)))
            return undefined;
          const holdsSkill = yield* attempt(() => stat(join(real, SKILL_FILE))).pipe(
            Effect.as(true),
            Effect.catch((failure) => Effect.succeed(!absent(failure))),
          );
          const skill = holdsSkill ? yield* readSkill(folder, name, linked) : undefined;
          return skill && { ...skill, only };
        }),
      { concurrency: READ_AT_ONCE },
    );
  }).pipe(
    Effect.catch((failure) =>
      Effect.logWarning(`reading ${only}'s own skills: ${failureAccount(failure)}`).pipe(
        Effect.as([]),
      ),
    ),
  );

const yoursIn = (root: string, own: OwnSkillsFolders) =>
  Effect.gen(function* () {
    const names = yield* namesIn(root);
    const read: (YourSkill | undefined)[] = yield* Effect.forEach(
      names,
      ({ name, linked }) => readSkill(root, name, linked, own.claude),
      { concurrency: READ_AT_ONCE },
    );
    for (const engine of AGENT_ENGINES) read.push(...(yield* onlyIn(root, engine, own[engine])));
    return read
      .filter((skill): skill is YourSkill => skill !== undefined)
      .sort((left, right) => skillTitle(left.name).localeCompare(skillTitle(right.name)));
  });

/** Removes the person's skill `name` as they saw it (`revision`): a link
 * alone where its folder is one, never what it leads to. */
const removeIn = (root: string, name: string, revision: string) =>
  Effect.gen(function* () {
    const folder = skillFolder(root, name);
    if (!folder) return yield* new SkillGone();
    const linked = yield* attempt(() => lstat(folder)).pipe(
      Effect.map((info) => info.isSymbolicLink()),
      Effect.catchIf(absent, () => Effect.succeed(undefined)),
      Effect.mapError(({ cause }) => new SkillNotRemoved({ report: reasonOf(cause), cause })),
    );
    if (linked === undefined) return yield* new SkillGone();
    const seen = yield* readSkill(root, name, linked);
    if (!seen) return yield* new SkillGone();
    if (seen.revision !== revision) return yield* new SkillChanged();
    yield* (linked ? attempt(() => unlink(folder)) : removeTree(folder)).pipe(
      Effect.mapError(({ cause }) => new SkillNotRemoved({ report: reasonOf(cause), cause })),
    );
  });

/** A chosen skill's folders and regular files, relative to it. Any link in
 * it refuses the whole folder: a copy without the link would break whatever
 * names its path. Nothing else (sockets, devices) is copied. */
const filesOf = (source: string) =>
  Effect.gen(function* () {
    const folders: string[] = [];
    const files: string[] = [];
    const walk = (at: string): Effect.Effect<void, SkillHoldsLinks | SkillNotImported> =>
      Effect.gen(function* () {
        const entries = yield* Effect.tryPromise({
          try: () => readdir(join(source, at), { withFileTypes: true }),
          catch: notImported,
        });
        for (const entry of entries) {
          const path = join(at, entry.name);
          if (entry.isSymbolicLink())
            return yield* new SkillHoldsLinks({ link: join(source, path) });
          if (entry.isDirectory()) {
            folders.push(path);
            yield* walk(path);
          } else if (entry.isFile()) files.push(path);
        }
      });
    yield* walk("");
    return { folders, files };
  });

/** Copies the skill in the folder `chosen` into the person's skills as
 * `<name>`, its `SKILL.md`'s name or else its folder's: built in a hidden
 * folder beside, then renamed into place, so a skill appears whole or not
 * at all, and never over one already there. */
const importIn = (root: string, chosen: string) =>
  Effect.gen(function* () {
    const source = yield* Effect.tryPromise({ try: () => realpath(chosen), catch: notImported });
    const text = yield* attempt(() => readFile(join(source, SKILL_FILE), "utf8")).pipe(
      Effect.mapError((failure) =>
        absent(failure) || refusedAs("EISDIR")(failure)
          ? new NoSkillInFolder()
          : notImported(failure.cause),
      ),
    );
    const name = frontField(skillFile(text).front, "name") ?? basename(source);
    if (!isStandardSkillName(name)) return yield* new SkillNameUnusable({ skill: name });
    const { folders, files } = yield* filesOf(source);
    yield* Effect.tryPromise({ try: () => mkdir(root, { recursive: true }), catch: notImported });
    const target = join(root, name);
    const taken = yield* attempt(() => lstat(target)).pipe(
      Effect.as(true),
      Effect.catchIf(absent, () => Effect.succeed(false)),
      Effect.mapError(({ cause }) => notImported(cause)),
    );
    if (taken) return yield* new SkillExists({ skill: name });
    const building = join(root, `.import-${randomUUID()}`);
    // What was built and never renamed into place goes, however it ended:
    // the copy runs to its end first, so nothing writes into it as it goes.
    yield* Effect.acquireUseRelease(
      Effect.tryPromise({ try: () => mkdir(building), catch: notImported }),
      () =>
        Effect.gen(function* () {
          yield* Effect.tryPromise({
            try: async () => {
              for (const folder of folders) await mkdir(join(building, folder));
              for (const file of files)
                await copyFile(join(source, file), join(building, file), constants.COPYFILE_EXCL);
            },
            catch: notImported,
          }).pipe(Effect.uninterruptible);
          // One made meanwhile under the same name is never replaced.
          yield* attempt(() => rename(building, target)).pipe(
            Effect.mapError((failure) =>
              refusedAs("EEXIST", "ENOTEMPTY")(failure)
                ? new SkillExists({ skill: name })
                : notImported(failure.cause),
            ),
          );
        }),
      () => Effect.ignore(removeTree(building)),
    );
    return { name };
  });

// ━━ Browsing, editing & structural changes for personal skills ━━━━━━━━━━━━━━

const resolvePersonalSkillDir = (
  root: string,
  name: string,
): Effect.Effect<
  { readonly folder: string; readonly realRoot: string },
  SkillGone | SkillLinked | SkillUnreadable
> =>
  Effect.gen(function* () {
    const folder = skillFolder(root, name);
    if (!folder) return yield* new SkillGone();
    const realRoot = yield* ensureRealSkillDir(folder).pipe(
      Effect.catchTag("SKILL_ENTRY_GONE", () => Effect.fail(new SkillGone())),
    );
    return { folder, realRoot };
  });

/** Checks whether `dir` already has an entry matching `name` case-insensitively. */
const hasCaseSibling = (dir: string, name: string, excludeExact?: string) =>
  attempt(() => readdir(dir)).pipe(
    Effect.catchIf(absent, () => Effect.succeed<string[]>([])),
    Effect.mapError(({ cause }) => unreadable(cause)),
    Effect.map((entries) => {
      const lowered = name.toLowerCase();
      return entries.some((entry) => entry !== excludeExact && entry.toLowerCase() === lowered);
    }),
  );

/** Creates missing parent directories segment-by-segment inside `skillDir`,
 * refusing any symlink or file encountered along the way. */
const ensureParentDirs = (
  skillDir: string,
  parentSegments: readonly string[],
): Effect.Effect<void, SkillLinked | SkillPathInvalid | SkillWriteFailed | SkillUnreadable> =>
  Effect.gen(function* () {
    let current = skillDir;
    for (const segment of parentSegments) {
      const next = join(current, segment);
      const info = yield* attempt(() => lstat(next)).pipe(
        Effect.catchIf(absent, () => Effect.succeed(undefined)),
        Effect.mapError(({ cause }) => unreadable(cause)),
      );
      if (info) {
        if (info.isSymbolicLink()) return yield* new SkillLinked();
        if (!info.isDirectory()) return yield* new SkillPathInvalid();
        current = next;
        continue;
      }
      if (yield* hasCaseSibling(current, segment)) return yield* new SkillPathInvalid();
      yield* attempt(() => mkdir(next)).pipe(
        Effect.catchIf(refusedAs("EEXIST"), () => Effect.void),
        Effect.mapError(({ cause }) => writeFailed(cause)),
      );
      const created = yield* attempt(() => lstat(next)).pipe(
        Effect.mapError(({ cause }) => unreadable(cause)),
      );
      if (created.isSymbolicLink()) return yield* new SkillLinked();
      if (!created.isDirectory()) return yield* new SkillPathInvalid();
      current = next;
    }
  });

const treeIn = (root: string, name: string) =>
  Effect.gen(function* () {
    const { folder } = yield* resolvePersonalSkillDir(root, name);
    return yield* listSkillTree(folder).pipe(
      Effect.catchTag("SKILL_ENTRY_GONE", () => Effect.fail(new SkillGone())),
    );
  });

const fileIn = (root: string, name: string, relativePath: string) =>
  Effect.gen(function* () {
    const { folder } = yield* resolvePersonalSkillDir(root, name);
    return yield* readSkillDocument(folder, relativePath);
  });

const saveIn = (
  root: string,
  name: string,
  relativePath: string,
  revision: string,
  text: string,
  description: string | undefined,
) =>
  Effect.gen(function* () {
    const { folder, realRoot } = yield* resolvePersonalSkillDir(root, name);
    const read = yield* readSafeFile(folder, realRoot, relativePath);
    if (read.revision !== revision) return yield* new SkillFileChanged();
    const currentDoc = documentFromBytes(relativePath, read.bytes, read.revision, {
      diskPath: read.realPath,
      head: read.head,
    });
    if (
      read.bytes === undefined ||
      currentDoc.kind === "image" ||
      currentDoc.kind === "pdf" ||
      currentDoc.kind === "binary"
    ) {
      return yield* new SkillNotText();
    }
    const currentRaw = read.bytes.toString("utf8");
    const body = currentRaw.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text;
    const nextRaw =
      relativePath === SKILL_FILE
        ? updateSkillMarkdown(currentRaw, name, body, description)
        : currentRaw.startsWith("\uFEFF")
          ? `\uFEFF${body}`
          : body;
    if (nextRaw === undefined) return yield* new SkillMetadataInvalid();
    const nextBytes = Buffer.from(nextRaw, "utf8");
    if (nextBytes.byteLength > SKILL_TEXT_MAX_BYTES) {
      return yield* writeFailed(new Error("Text exceeds maximum skill file size"));
    }
    if (Buffer.compare(read.bytes, nextBytes) === 0) {
      return currentDoc;
    }
    const segments = parseSkillPath(relativePath);
    if (!segments) return yield* new SkillPathInvalid();
    const target = join(folder, ...segments);
    yield* writeSkillFileAtomic(target, nextBytes, revision);
    return documentFromBytes(relativePath, nextBytes, hashBytes(nextBytes), {
      diskPath: read.realPath,
    });
  });

/** Keeps the skill in `folder` on this computer, or shares it again. */
const keepHereIn = (folder: string, on: boolean) => {
  const mark = join(folder, ONLY_HERE_FILE);
  return attempt(() => (on ? writeFile(mark, "", { flag: "wx" }) : unlink(mark))).pipe(
    Effect.catchIf(on ? refusedAs("EEXIST") : absent, () => Effect.void),
    Effect.mapError(({ cause }) => writeFailed(cause)),
  );
};

const createSkillIn = (root: string, name: string, description: string, onlyHere: boolean) =>
  Effect.gen(function* () {
    if (!isStandardSkillName(name)) return yield* new SkillNameUnusable({ skill: name });
    const target = skillFolder(root, name);
    if (!target) return yield* new SkillNameUnusable({ skill: name });
    yield* attempt(() => mkdir(root, { recursive: true })).pipe(
      Effect.mapError(({ cause }) => writeFailed(cause)),
    );
    const taken = yield* attempt(() => lstat(target)).pipe(
      Effect.as(true),
      Effect.catchIf(absent, () => Effect.succeed(false)),
      Effect.mapError(({ cause }) => writeFailed(cause)),
    );
    if (taken || (yield* hasCaseSibling(root, name))) {
      return yield* new SkillExists({ skill: name });
    }
    const building = join(root, `.create-${randomUUID()}`);
    yield* Effect.acquireUseRelease(
      attempt(() => mkdir(building)).pipe(Effect.mapError(({ cause }) => writeFailed(cause))),
      () =>
        Effect.gen(function* () {
          if (onlyHere) yield* keepHereIn(building, true);
          yield* attempt(() =>
            writeFile(join(building, SKILL_FILE), createSkillMarkdown(name, description), "utf8"),
          ).pipe(
            Effect.uninterruptible,
            Effect.mapError(({ cause }) => writeFailed(cause)),
          );
          yield* attempt(() => rename(building, target)).pipe(
            Effect.mapError((failure) =>
              refusedAs("EEXIST", "ENOTEMPTY")(failure)
                ? new SkillExists({ skill: name })
                : writeFailed(failure.cause),
            ),
          );
        }),
      () => Effect.ignore(removeTree(building)),
    );
  });

const createEntryIn = (root: string, name: string, kind: "file" | "folder", relativePath: string) =>
  Effect.gen(function* () {
    const { folder } = yield* resolvePersonalSkillDir(root, name);
    const segments = isWritableRelativePath(relativePath);
    if (!segments) return yield* new SkillPathInvalid();
    const existing = yield* verifyPathSegments(folder, segments, {
      allowMissingTail: true,
      allowMissingParents: true,
    });
    if (existing) return yield* new SkillEntryExists();

    const parentSegments = segments.slice(0, -1);
    const leafName = segments.at(-1) as string;
    const parentDir = join(folder, ...parentSegments);
    if (yield* hasCaseSibling(parentDir, leafName)) return yield* new SkillEntryExists();

    yield* ensureParentDirs(folder, parentSegments);
    const target = join(parentDir, leafName);
    if (kind === "folder") {
      yield* attempt(() => mkdir(target)).pipe(
        Effect.mapError((failure) =>
          refusedAs("EEXIST")(failure) ? new SkillEntryExists() : writeFailed(failure.cause),
        ),
      );
      return;
    }
    yield* Effect.acquireUseRelease(
      attempt(() => open(target, "wx")).pipe(
        Effect.mapError((failure) =>
          refusedAs("EEXIST")(failure) ? new SkillEntryExists() : writeFailed(failure.cause),
        ),
      ),
      () => Effect.void,
      (handle) => Effect.ignore(attempt(() => handle.close())),
    );
  });

const moveEntryIn = (
  root: string,
  name: string,
  fromPath: string,
  toPath: string,
  revision: string,
) =>
  Effect.gen(function* () {
    const { folder, realRoot } = yield* resolvePersonalSkillDir(root, name);
    if (fromPath === SKILL_FILE || toPath === SKILL_FILE) return yield* new SkillProtected();
    const fromSegments = parseSkillPath(fromPath);
    const toSegments = isWritableRelativePath(toPath);
    if (!fromSegments || !toSegments) return yield* new SkillPathInvalid();

    const current = yield* computeEntryRevision(folder, realRoot, fromPath);
    if (current.revision !== revision) return yield* new SkillFileChanged();
    if (fromPath === toPath) return;
    if (current.kind === "folder" && toPath.startsWith(`${fromPath}/`)) {
      return yield* new SkillPathInvalid();
    }

    const source = join(folder, ...fromSegments);
    const toParentSegments = toSegments.slice(0, -1);
    const toLeaf = toSegments.at(-1) as string;
    const toParentDir = join(folder, ...toParentSegments);
    const target = join(toParentDir, toLeaf);

    const sameDirCaseOnly =
      dirname(source) === toParentDir && fromPath.toLowerCase() === toPath.toLowerCase();

    if (sameDirCaseOnly) {
      // On case-sensitive volumes a distinct sibling with the target casing may already exist.
      const srcInfo = yield* attempt(() => lstat(source)).pipe(
        Effect.mapError(({ cause }) => unreadable(cause)),
      );
      const dstInfo = yield* attempt(() => lstat(target)).pipe(
        Effect.catchIf(absent, () => Effect.succeed(undefined)),
        Effect.mapError(({ cause }) => unreadable(cause)),
      );
      if (dstInfo && (dstInfo.dev !== srcInfo.dev || dstInfo.ino !== srcInfo.ino)) {
        return yield* new SkillEntryExists();
      }
      // Portable two-step rename so case-only renames succeed on case-insensitive
      // volumes (macOS/Windows) as well as case-sensitive ones (Linux).
      const temp = join(toParentDir, `.move-${randomUUID()}`);
      yield* Effect.gen(function* () {
        yield* replace(source, temp);
        yield* replace(temp, target).pipe(
          Effect.catch((error) =>
            Effect.ignore(replace(temp, source)).pipe(Effect.andThen(Effect.fail(error))),
          ),
        );
      }).pipe(
        Effect.uninterruptible,
        Effect.mapError((failure) =>
          failure instanceof FileError ? writeFailed(failure.cause) : failure,
        ),
      );
    } else {
      const existingTarget = yield* verifyPathSegments(folder, toSegments, {
        allowMissingTail: true,
        allowMissingParents: true,
      });
      if (existingTarget) return yield* new SkillEntryExists();
      if (yield* hasCaseSibling(toParentDir, toLeaf)) return yield* new SkillEntryExists();
      yield* ensureParentDirs(folder, toParentSegments);
      yield* replace(source, target).pipe(
        Effect.mapError((failure) =>
          failure instanceof FileError
            ? refusedAs("EEXIST", "ENOTEMPTY")(failure)
              ? new SkillEntryExists()
              : writeFailed(failure.cause)
            : failure,
        ),
      );
    }
  });

const removeEntryIn = (root: string, name: string, relativePath: string, revision: string) =>
  Effect.gen(function* () {
    const { folder, realRoot } = yield* resolvePersonalSkillDir(root, name);
    if (relativePath === SKILL_FILE) return yield* new SkillProtected();
    const segments = parseSkillPath(relativePath);
    if (!segments) return yield* new SkillPathInvalid();

    const current = yield* computeEntryRevision(folder, realRoot, relativePath);
    if (current.revision !== revision) return yield* new SkillFileChanged();

    const target = join(folder, ...segments);
    if (current.kind === "folder") {
      // With what the person saw in it, which its revision covers, and nothing else.
      if (yield* holdsUnlisted(target)) return yield* new SkillFolderHoldsHidden();
      yield* removeTree(target).pipe(Effect.mapError(({ cause }) => writeFailed(cause)));
      return;
    }

    const latest = yield* attempt(() => lstat(target)).pipe(
      Effect.catchIf(absent, () => Effect.succeed(undefined)),
      Effect.mapError(({ cause }) => unreadable(cause)),
    );
    if (!latest) return yield* new SkillEntryGone();
    if (latest.isSymbolicLink()) return yield* new SkillLinked();
    if (!latest.isFile()) return yield* new SkillFileChanged();
    yield* attempt(() => unlink(target)).pipe(
      Effect.mapError((failure) =>
        absent(failure) ? new SkillEntryGone() : writeFailed(failure.cause),
      ),
    );
  });

/** The skill `name`'s own folder in `root`, never a link, still as the
 * person saw it (`revision`). */
const unchangedFolder = (root: string, name: string, revision: string) =>
  Effect.gen(function* () {
    const sourceFolder = skillFolder(root, name);
    if (!sourceFolder) return yield* new SkillGone();
    const sourceInfo = yield* attempt(() => lstat(sourceFolder)).pipe(
      Effect.catchIf(absent, () => Effect.succeed(undefined)),
      Effect.mapError(({ cause }) => unreadable(cause)),
    );
    if (!sourceInfo) return yield* new SkillGone();
    if (sourceInfo.isSymbolicLink()) return yield* new SkillLinked();
    if (!sourceInfo.isDirectory()) return yield* new SkillGone();

    const seen = yield* readSkill(root, name, false);
    if (!seen) return yield* new SkillGone();
    if (seen.revision !== revision) return yield* new SkillChanged();
    return sourceFolder;
  });

/** The folder a skill moves to as `name` in `root`, where nothing is yet.
 * `from`: the name it has there now, if it has one. */
const freeFolder = (root: string, name: string, from?: string) =>
  Effect.gen(function* () {
    const folder = isStandardSkillName(name) ? skillFolder(root, name) : undefined;
    if (!folder) return yield* new SkillNameUnusable({ skill: name });
    const taken = yield* attempt(() => lstat(folder)).pipe(
      Effect.as(true),
      Effect.catchIf(absent, () => Effect.succeed(false)),
      Effect.mapError(({ cause }) => unreadable(cause)),
    );
    if (taken || (yield* hasCaseSibling(root, name, from)))
      return yield* new SkillExists({ skill: name });
    return folder;
  });

/** Moves the skill `name` from `only`'s own folder to the person's, where
 * every agent reads it. Claude doesn't, so it gets its link at once
 * (`syncClaudeSkills`), or the skill goes back. */
const giveToAllIn = (
  root: string,
  only: AgentEngine,
  ownFolder: string,
  name: string,
  revision: string,
) =>
  Effect.gen(function* () {
    const source = yield* unchangedFolder(ownFolder, name, revision);
    const target = yield* freeFolder(root, name);
    yield* attempt(() => mkdir(root, { recursive: true })).pipe(
      Effect.mapError(({ cause }) => notGiven(cause)),
    );
    yield* Effect.gen(function* () {
      yield* replace(source, target);
      if (only === "claude")
        yield* linkClaudeSkill(target, source).pipe(
          Effect.catch((unlinked) =>
            replace(target, source).pipe(
              Effect.matchEffect({
                onSuccess: () => Effect.fail(unlinked),
                // It has moved, then: Claude gets its link as its next session starts.
                onFailure: () =>
                  Effect.logWarning(`linking ${name} for Claude: ${failureAccount(unlinked)}`),
              }),
            ),
          ),
        );
    }).pipe(
      Effect.uninterruptible,
      Effect.mapError((failure) =>
        refusedAs("EEXIST", "ENOTEMPTY")(failure)
          ? new SkillExists({ skill: name })
          : notGiven(failure.cause),
      ),
    );
  });

const renameSkillIn = (root: string, name: string, to: string, revision: string) =>
  Effect.gen(function* () {
    if (!isStandardSkillName(to)) return yield* new SkillNameUnusable({ skill: to });
    const sourceFolder = yield* unchangedFolder(root, name, revision);
    if (name === to) return;
    const targetFolder = yield* freeFolder(root, to, name);

    const sourceSkillFile = join(sourceFolder, SKILL_FILE);
    const skillFileInfo = yield* attempt(() => lstat(sourceSkillFile)).pipe(
      Effect.catchIf(absent, () => Effect.succeed(undefined)),
      Effect.mapError(({ cause }) => unreadable(cause)),
    );
    if (skillFileInfo?.isSymbolicLink()) return yield* new SkillLinked();

    let originalRaw: string | undefined;
    let updatedRaw: string | undefined;
    let expectedFileRev: string | undefined;
    if (skillFileInfo?.isFile()) {
      const bytes = yield* attempt(() => readFile(sourceSkillFile)).pipe(
        Effect.mapError(({ cause }) => unreadable(cause)),
      );
      if (decodeUtf8Strict(bytes) === undefined) return yield* new SkillNotText();
      originalRaw = bytes.toString("utf8");
      updatedRaw = renameSkillMarkdown(originalRaw, to);
      if (updatedRaw === undefined) return yield* new SkillMetadataInvalid();
      expectedFileRev = hashBytes(bytes);
    }

    // Uninterruptible folder rename + frontmatter update: ends either cleanly
    // renamed with updated `name` frontmatter, or rolled back to `sourceFolder`.
    yield* Effect.gen(function* () {
      yield* replace(sourceFolder, targetFolder).pipe(
        Effect.mapError((failure) =>
          failure instanceof FileError
            ? refusedAs("EEXIST", "ENOTEMPTY")(failure)
              ? new SkillExists({ skill: to })
              : writeFailed(failure.cause)
            : failure,
        ),
      );
      if (
        originalRaw !== undefined &&
        updatedRaw !== undefined &&
        expectedFileRev !== undefined &&
        updatedRaw !== originalRaw
      ) {
        const destSkillFile = join(targetFolder, SKILL_FILE);
        yield* writeSkillFileAtomic(
          destSkillFile,
          Buffer.from(updatedRaw, "utf8"),
          expectedFileRev,
        ).pipe(
          Effect.catch((error) =>
            Effect.ignore(replace(targetFolder, sourceFolder)).pipe(
              Effect.andThen(Effect.fail(error)),
            ),
          ),
        );
      }
    }).pipe(Effect.uninterruptible);
  });

type SkillChangeFailure =
  | SkillGone
  | SkillChanged
  | SkillLinked
  | SkillPathInvalid
  | SkillEntryGone
  | SkillEntryExists
  | SkillProtected
  | SkillFolderHoldsHidden
  | SkillFileChanged
  | SkillNameUnusable
  | SkillExists
  | SkillUnreadable
  | SkillMetadataInvalid
  | SkillNotText
  | SkillWriteFailed;

const changeIn = (
  root: string,
  name: string,
  action: SkillChange,
): Effect.Effect<void, SkillChangeFailure> => {
  switch (action.kind) {
    case "create":
      return createSkillIn(root, name, action.description, action.onlyHere === true);
    case "onlyHere":
      return Effect.flatMap(resolvePersonalSkillDir(root, name), ({ folder }) =>
        keepHereIn(folder, action.on),
      );
    case "file":
    case "folder":
      return createEntryIn(root, name, action.kind, action.path);
    case "move":
      return moveEntryIn(root, name, action.path, action.to, action.revision);
    case "remove":
      return removeEntryIn(root, name, action.path, action.revision);
    case "rename":
      return renameSkillIn(root, name, action.to, action.revision);
  }
};

/** What is done with the skills of one folder. */
interface SkillsFolder {
  readonly remove: (
    name: string,
    revision: string,
  ) => Effect.Effect<void, SkillGone | SkillChanged | SkillNotRemoved>;
  readonly tree: (
    name: string,
  ) => Effect.Effect<readonly SkillEntry[], SkillGone | SkillLinked | SkillUnreadable>;
  readonly file: (
    name: string,
    path: string,
  ) => Effect.Effect<
    SkillDocument,
    SkillGone | SkillLinked | SkillPathInvalid | SkillEntryGone | SkillUnreadable
  >;
  readonly save: (
    name: string,
    path: string,
    revision: string,
    text: string,
    description?: string,
  ) => Effect.Effect<
    SkillDocument,
    | SkillGone
    | SkillLinked
    | SkillPathInvalid
    | SkillEntryGone
    | SkillFileChanged
    | SkillMetadataInvalid
    | SkillNotText
    | SkillUnreadable
    | SkillWriteFailed
  >;
  readonly change: (name: string, action: SkillChange) => Effect.Effect<void, SkillChangeFailure>;
}

/** The person's own skills, in their skills folder (`personSkillsFolder`) and
 * in each agent's own: read, browsed, edited, changed, removed, imported and
 * given to all agents for Settings → Skills. */
export class PersonSkills extends Context.Service<
  PersonSkills,
  SkillsFolder & {
    /** The skills in both, an agent's own marked `only`. */
    readonly yours: Effect.Effect<YourSkill[], SkillsUnreadable>;
    readonly importFolder: (
      chosen: string,
    ) => Effect.Effect<
      { name: string },
      NoSkillInFolder | SkillNameUnusable | SkillExists | SkillHoldsLinks | SkillNotImported
    >;
    /** The same, over `engine`'s own skills folder. */
    readonly only: (engine: AgentEngine) => SkillsFolder;
    /** Moves skills from `engine`'s own folder to the person's, one by one:
     * the ones that stayed, each with why. */
    readonly giveToAll: (
      engine: AgentEngine,
      given: GivenSkills,
    ) => Effect.Effect<readonly SkillNotGiven[]>;
  }
>()("@matter/PersonSkills") {
  /** The person's skills in `root`, and each agent's own in `own`. */
  static readonly layer = (root: string, own: OwnSkillsFolders) =>
    Layer.effect(
      PersonSkills,
      Effect.gen(function* () {
        const writeLane = yield* Semaphore.make(1);
        const serialize = <A, E>(effect: Effect.Effect<A, E>) => writeLane.withPermits(1)(effect);

        const over = (folder: string): SkillsFolder => ({
          remove: (name, revision) => serialize(removeIn(folder, name, revision)),
          tree: (name) => treeIn(folder, name),
          file: (name, path) => fileIn(folder, name, path),
          save: (name, path, revision, text, description) =>
            serialize(saveIn(folder, name, path, revision, text, description)),
          change: (name, action) => serialize(changeIn(folder, name, action)),
        });

        return {
          ...over(root),
          yours: yoursIn(root, own),
          importFolder: (chosen) => serialize(importIn(root, chosen)),
          only: (engine) => over(own[engine]),
          giveToAll: (engine, given) =>
            Effect.forEach(given, ({ name, revision }) =>
              serialize(giveToAllIn(root, engine, own[engine], name, revision)).pipe(
                Effect.as<SkillNotGiven[]>([]),
                Effect.catch((failure) =>
                  Effect.succeed<SkillNotGiven[]>([{ name, problem: problemOf(failure) }]),
                ),
              ),
            ).pipe(Effect.map((kept) => kept.flat())),
        };
      }),
    );
}
