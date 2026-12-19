import { createHash, randomUUID } from "node:crypto";
import {
  constants,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { YourSkill } from "../contract/skills.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { FileError, missingFile, removeTree } from "../sdk/files.ts";
import { frontField, skillFile, skillTitle } from "../sdk/skill-file.ts";

const SKILL_FILE = "SKILL.md";
/** How many skills are read at once as the list is read. */
const READ_AT_ONCE = 8;
/** A name the Agent Skills standard allows, which an imported skill's folder takes. */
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

export class SkillsUnreadable extends matterFailure<SkillsUnreadable>()("SKILLS_UNREADABLE", {
  fields: { report: Schema.String, cause: Schema.Defect() },
  unsent: ["report"],
  message: "Matter couldn't read your skills",
  guidance: "Ask an agent to check your skills folder, then try again.",
}) {}

export class SkillGone extends matterFailure<SkillGone>()("SKILL_GONE", {
  message: "That skill is no longer there.",
}) {}

export class SkillChanged extends matterFailure<SkillChanged>()("SKILL_CHANGED", {
  message: "That skill changed since you opened it",
  guidance: "Look at it again before you remove it.",
}) {}

export class SkillNotRemoved extends matterFailure<SkillNotRemoved>()("SKILL_NOT_REMOVED", {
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
  guidance: "Remove that one first, or rename the one you import.",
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

const notImported = (cause: unknown) => new SkillNotImported({ report: reasonOf(cause), cause });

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
    const seen = { name, revision: revisionOf(link, text), linked, claudeHasOwn };
    if (text === undefined) return { ...seen, files: folder, state: "unreadable" } as YourSkill;
    const { front, body } = skillFile(text);
    const description = frontField(front, "description");
    return {
      ...seen,
      files: file,
      state: "ready",
      body: body.trim(),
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

const yoursIn = (root: string, claudeRoot: string) =>
  Effect.gen(function* () {
    const names = yield* namesIn(root);
    const read = yield* Effect.forEach(
      names,
      ({ name, linked }) => readSkill(root, name, linked, claudeRoot),
      { concurrency: READ_AT_ONCE },
    );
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
    if (name.length > STANDARD_NAME_MAX || !STANDARD_NAME.test(name))
      return yield* new SkillNameUnusable({ skill: name });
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

/** The person's own skills, in their skills folder (`personSkillsFolder`):
 * read, removed and imported for Settings → Skills. Agents change them as
 * files; Matter keeps no copy of its own. */
export class PersonSkills extends Context.Service<
  PersonSkills,
  {
    readonly yours: Effect.Effect<YourSkill[], SkillsUnreadable>;
    readonly remove: (
      name: string,
      revision: string,
    ) => Effect.Effect<void, SkillGone | SkillChanged | SkillNotRemoved>;
    readonly importFolder: (
      chosen: string,
    ) => Effect.Effect<
      { name: string },
      NoSkillInFolder | SkillNameUnusable | SkillExists | SkillHoldsLinks | SkillNotImported
    >;
  }
>()("@matter/PersonSkills") {
  /** The person's skills in `root`; Claude's own skills folder is `claudeRoot` (`claudeSkillsDir`). */
  static readonly layer = (root: string, claudeRoot: string) =>
    Layer.succeed(PersonSkills, {
      yours: yoursIn(root, claudeRoot),
      remove: (name, revision) => removeIn(root, name, revision),
      importFolder: (chosen) => importIn(root, chosen),
    });
}
