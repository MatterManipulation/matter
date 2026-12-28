import { lstat, mkdir, readFile, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type GitQuarkSource, QuarkPlatformUnsupported } from "../home/registry.ts";
import { isBuiltPackage, readSource } from "../sdk/build/package-manifest.ts";
import { QUARK_FILE } from "../sdk/build/source-manifest.ts";
import { type Coded, matterFailure } from "../sdk/coded-error.ts";
import { problemText } from "../sdk/errors.ts";
import { FileError, missingFile, removeTree } from "../sdk/files.ts";
import { newerKitRefusal } from "../sdk/kit-version.ts";
import { OFFICIAL_MARKETPLACE, officialRepository, officialSpelling } from "../sdk/marketplace.ts";
import { type GitSourceInput, gitSourceInputSchema } from "../sdk/quark-installs.ts";
import { platformRefusal } from "../sdk/quark-platforms.ts";
import { diskFailed } from "./failures.ts";
import {
  GitNoDefaultBranch,
  GitNoSuchRef,
  GitRefMoved,
  gitFailures,
  gitText,
  isGitError,
  runGit,
} from "./git.ts";
import {
  fetchedQuark,
  filesUnreadable,
  notPlainFile,
  QUARK_FILES_LIMITS,
  type QuarkTar,
  temporary,
} from "./quark-files.ts";

/** quark.json, or the folder it is in, can't be read. */
export type QuarkManifestInvalid = Coded<"QUARK_MANIFEST_INVALID">;

// quark.json can't be read: what is wrong, a class each, and the parse's own
// account as its report where it has one.
const FIX_QUARK_FILE = `Fix the quark's ${QUARK_FILE}, then install it again.`;
class NoRepositoryFolder extends matterFailure<NoRepositoryFolder>()("QUARK_MANIFEST_INVALID", {
  fields: { path: Schema.String },
  message: "The quark's folder isn't in that marketplace.",
  guidance: "Ask your agent to check the quark's files.",
  agentGuidance: ({ path }) => `${FIX_QUARK_FILE}\nThe repository has no folder ${path}`,
}) {}
class NoQuarkFile extends matterFailure<NoQuarkFile>()("QUARK_MANIFEST_INVALID", {
  message: "The quark's description file is missing.",
  guidance: "Ask your agent to check the quark's files.",
  agentGuidance: `${FIX_QUARK_FILE}\nThere is no ${QUARK_FILE} in the quark's folder`,
}) {}
class QuarkFileNotJson extends matterFailure<QuarkFileNotJson>()("QUARK_MANIFEST_INVALID", {
  fields: { report: Schema.String },
  message: "The quark's description file can't be read.",
  guidance: "Ask your agent to check the quark's files.",
  agentGuidance: `${FIX_QUARK_FILE}\n${QUARK_FILE} isn't JSON`,
}) {}
class QuarkFileUnfit extends matterFailure<QuarkFileUnfit>()("QUARK_MANIFEST_INVALID", {
  fields: { report: Schema.String },
  message: "The quark's description file doesn't meet Matter's rules.",
  guidance: "Ask your agent to check the quark's files.",
  agentGuidance: `${FIX_QUARK_FILE}\nIts ${QUARK_FILE} doesn't fit Matter's rules`,
}) {}
class BuiltPackageNotSource extends matterFailure<BuiltPackageNotSource>()(
  "QUARK_MANIFEST_INVALID",
  {
    message: "This folder holds a built package, and Matter installs a quark from its source",
    guidance: "Install the quark's source folder, which Matter builds itself.",
  },
) {}

class QuarkFolderTooLarge extends matterFailure<QuarkFolderTooLarge>()("QUARK_TOO_LARGE", {
  fields: { files: Schema.Number, bytes: Schema.Number },
  message: "The quark is too large for Matter",
  agentGuidance: ({ files, bytes }) =>
    `Its folder holds ${files} files, ${bytes} bytes; Matter takes at most ${QUARK_FILES_LIMITS.bytes / 1024 / 1024} MB and ${QUARK_FILES_LIMITS.files} files of one quark.`,
}) {}

class NoSuchFolder extends matterFailure<NoSuchFolder>()("NO_SUCH_FOLDER", {
  fields: { report: Schema.String },
  message: "The chosen folder is unavailable.",
  guidance: "Choose again.",
  agentGuidance: "Give the quark's folder: an absolute path to a folder that exists.",
}) {}

/** `quark.json` or `package.json` (`file`) is a link. */
class SourceFileIsLink extends matterFailure<SourceFileIsLink>()("QUARK_NOT_SELF_CONTAINED", {
  fields: { file: Schema.String },
  message: "The quark contains a file link.",
  guidance: "Ask your agent to check the quark's files.",
  agentGuidance: ({ file }) =>
    `Make ${file} a file in the quark's folder, then publish it again.\n${file} is a link, which could point outside the quark's folder`,
}) {}
/** Dependencies of its package.json (`outside`, by name) that point outside its folder. */
class DependenciesOutside extends matterFailure<DependenciesOutside>()("QUARK_NOT_SELF_CONTAINED", {
  fields: { outside: Schema.Array(Schema.String) },
  message: "The quark depends on files outside its own folder.",
  guidance: "Ask your agent to check the quark's files.",
  agentGuidance: ({ outside }) =>
    `A quark installed from Git builds from its folder alone: keep what its package.json uses inside that folder, then publish it again.\n${outside.join(", ")} point${outside.length === 1 ? "s" : ""} outside the quark's folder`,
}) {}

/** The one reading of a source: a blank field means its default, and every
 * other is taken exactly as written or refused. */
export function gitSourceInput(raw: unknown): GitSourceInput {
  const fields = raw && typeof raw === "object" ? { ...(raw as Record<string, unknown>) } : {};
  for (const key of ["url", "ref", "path"]) {
    const value = fields[key];
    if (typeof value === "string" && value.trim() === "") delete fields[key];
  }
  if (fields.list && typeof fields.list === "object" && !Array.isArray(fields.list)) {
    const list = { ...(fields.list as Record<string, unknown>) };
    for (const key of ["url", "ref"]) {
      const value = list[key];
      if (typeof value === "string" && value.trim() === "") delete list[key];
    }
    fields.list = list;
  }
  const input = Schema.decodeUnknownSync(gitSourceInputSchema, { onExcessProperty: "error" })(
    fields,
  );
  if (input.list !== undefined) {
    if (officialRepository(input.url) !== undefined) {
      if (input.list.url !== OFFICIAL_MARKETPLACE.url || input.list.ref !== undefined)
        throw new Error("Matter's own quarks come only from Matter's marketplace");
      if (input.ref !== undefined)
        throw new Error(
          "Matter's marketplace offers its listed commit, not a branch, tag or commit",
        );
    } else {
      if (officialSpelling(input.list.url) !== undefined)
        throw new Error("Only Matter's own quarks belong to Matter's marketplace");
      if (!input.ref || !COMMIT.test(input.ref))
        throw new Error("A marketplace list pin must name a commit");
    }
  }
  return input;
}

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export interface ResolvedRef {
  /** The branch or tag name, or the commit when the source names one; absent
   * when resolved from Matter's official marketplace listing. */
  ref?: string;
  commit: string;
  /** A tag or a commit: there is never an update to offer. */
  pinned: boolean;
}

/** Resolves a source's ref to the exact commit it names now. */
export const resolveRef = Effect.fn("resolveRef")(function* (
  source: Pick<GitSourceInput, "url" | "ref">,
) {
  const { url, ref } = source;
  if (ref && COMMIT.test(ref)) return { ref, commit: ref, pinned: true } satisfies ResolvedRef;
  if (!ref) {
    const stdout = yield* gitText(["ls-remote", "--symref", "--", url, "HEAD"]);
    const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(stdout)?.[1];
    const commit = /^([0-9a-f]{40,64})\tHEAD$/m.exec(stdout)?.[1];
    if (!branch || !commit)
      return yield* Effect.fail(
        new GitNoDefaultBranch({ report: `${url} has no default branch; name a branch` }),
      );
    return { ref: branch, commit, pinned: false } satisfies ResolvedRef;
  }
  const stdout = yield* gitText([
    "ls-remote",
    "--",
    url,
    `refs/heads/${ref}`,
    `refs/tags/${ref}`,
    `refs/tags/${ref}^{}`,
  ]);
  const refs = new Map(
    stdout
      .split("\n")
      .map((line) => line.split("\t"))
      .filter((parts): parts is [string, string] => parts.length === 2)
      .map(([commit, name]) => [name, commit]),
  );
  const branch = refs.get(`refs/heads/${ref}`);
  if (branch) return { ref, commit: branch, pinned: false } satisfies ResolvedRef;
  const tag = refs.get(`refs/tags/${ref}^{}`) ?? refs.get(`refs/tags/${ref}`);
  if (tag) return { ref, commit: tag, pinned: true } satisfies ResolvedRef;
  return yield* Effect.fail(
    new GitNoSuchRef({ ref, report: `${url} has no branch or tag named ${ref}` }),
  );
});

/** Fetches exactly `resolved.commit`, shallow, into the repository at
 * `repository`, which then has that commit's objects. */
export const fetchInto = Effect.fn("fetchInto")(function* (
  repository: string,
  source: Pick<GitSourceInput, "url" | "ref">,
  resolved: ResolvedRef,
) {
  const fetch = (what: string) =>
    runGit(["fetch", "-q", "--depth", "1", "--no-tags", "--", source.url, what], {
      cwd: repository,
    });
  yield* fetch(resolved.commit).pipe(
    // Some hosts only serve advertised refs: fetch the named one, which may
    // have moved past the commit resolved.
    Effect.catchIf(
      (error) =>
        isGitError(error) &&
        error.code === "GIT_REF_NOT_FOUND" &&
        !!source.ref &&
        resolved.ref !== undefined,
      () => fetch(`refs/${resolved.pinned ? "tags" : "heads"}/${resolved.ref}`),
    ),
  );
  yield* runGit(["cat-file", "-e", `${resolved.commit}^{commit}`], { cwd: repository }).pipe(
    // A process failure stays what it is.
    Effect.catchIf(
      (error) => isGitError(error),
      () => Effect.fail(new GitRefMoved({ ref: resolved.ref ?? resolved.commit })),
    ),
  );
});

/** Fetches exactly `resolved.commit`, shallow, into a repository of its own,
 * and holds the quark's folder (`source.path`, the root when absent) from
 * Git's objects, in a temporary folder that lives as long as the caller's
 * scope: Matter keeps only the packages it builds. */
export const fetchQuark = (source: GitSourceInput, resolved: ResolvedRef) =>
  Effect.flatMap(temporary, (root) => fetchQuarkIn(root, source, resolved));

/** `fetchQuark` into `root`, a folder its caller owns. */
export const fetchQuarkIn = Effect.fn("fetchQuark")(function* (
  root: string,
  source: GitSourceInput,
  resolved: ResolvedRef,
) {
  const repository = join(root, "repository");
  yield* Effect.promise(() => mkdir(repository, { recursive: true }));
  yield* runGit(["init", "-q", "--bare"], { cwd: repository });
  yield* fetchInto(repository, source, resolved);
  const tree = yield* folderTree(repository, resolved.commit, source.path);
  const fetched = yield* heldIn(root, repository, tree);
  // Its files are held apart now; the objects that brought them go.
  yield* removeTree(repository).pipe(Effect.catch(({ cause }) => Effect.die(cause)));
  return fetched;
});

/** The quark folder Git's `tree` names in `repository`, which holds it,
 * held in a temporary folder for as long as the caller's scope;
 * `repository` stays as it is. */
export const heldTree = (repository: string, tree: string) =>
  Effect.flatMap(temporary, (root) => heldIn(root, repository, tree));

const heldIn = (root: string, repository: string, tree: string) =>
  fetchedQuark(root, tree, (tar) => packTree(repository, tree, tar), {
    mismatch: (found) => Effect.die(new Error(`Git's tree ${tree} was written out as ${found}`)),
  });

/** Git's ID of the quark's folder (the root when `path` is absent) at
 * `commit`, in a repository that has the commit: the same ID means the same
 * files, whatever else the commit changed. */
const folderTree = Effect.fn("folderTree")(function* (
  repository: string,
  commit: string,
  path: string | undefined,
) {
  const cwd = { cwd: repository };
  // It starts with the commit's ID, so git never reads it as an option.
  if (!path) return (yield* gitText(["rev-parse", "--verify", `${commit}^{tree}`], cwd)).trim();
  const [line = ""] = (yield* gitText(["ls-tree", "-z", commit, "--", path], cwd)).split("\0");
  const [, type, object] = line.slice(0, Math.max(line.indexOf("\t"), 0)).split(" ");
  if (type !== "tree" || !object) return yield* Effect.fail(new NoRepositoryFolder({ path }));
  return object;
});

const ENTRY_KINDS: Record<string, "file" | "link" | "submodule"> = {
  "100644": "file",
  "100755": "file",
  "120000": "link",
  "160000": "submodule",
};

/** Most of Git's objects read in one go, unless one file is larger alone. */
const BATCH_BYTES = 64 * 1024 * 1024;

/** The files of `tree` as `git ls-tree -r -l -z` lists them, each checked
 * before any is read. */
const listedFiles = Effect.fn("listedFiles")(function* (repository: string, tree: string) {
  const listed = yield* runGit(["ls-tree", "-r", "-l", "-z", tree], {
    cwd: repository,
    maxBytes: 16 * 1024 * 1024,
  });
  const files: { object: string; size: number; path: string; executable: boolean }[] = [];
  let total = 0;
  for (const line of listed.toString("utf8").split("\0")) {
    if (line === "") continue;
    const tab = line.indexOf("\t");
    const [mode = "", , object, size] = line.slice(0, Math.max(tab, 0)).split(/ +/);
    const path = line.slice(tab + 1);
    if (tab < 0 || !object || !size || !/^\d+$/.test(size))
      return yield* Effect.die(new Error(`An unexpected entry in the repository's tree: ${line}`));
    const refused = notPlainFile(path, ENTRY_KINDS[mode] ?? "other");
    if (refused) return yield* Effect.fail(refused);
    total += Number(size);
    files.push({ object, size: Number(size), path, executable: mode === "100755" });
  }
  // Refused before a file is read; the tar checks each path as it is added.
  if (total > QUARK_FILES_LIMITS.bytes || files.length > QUARK_FILES_LIMITS.files)
    return yield* Effect.fail(new QuarkFolderTooLarge({ files: files.length, bytes: total }));
  return files;
});

/** Adds the files of `tree` to `tar` from Git's objects, as they are: nothing
 * is checked out, so no filter or attribute of the repository runs. Every
 * entry is checked before any file is read, and the files are read a batch
 * at a time by one git. */
const packTree = Effect.fn("packTree")(function* (repository: string, tree: string, tar: QuarkTar) {
  const files = yield* listedFiles(repository, tree);
  for (let start = 0; start < files.length; ) {
    let end = start + 1;
    let bytes = files[start]?.size ?? 0;
    while (end < files.length && bytes + (files[end]?.size ?? 0) <= BATCH_BYTES)
      bytes += files[end++]?.size ?? 0;
    const batch = files.slice(start, end);
    const read = yield* runGit(["cat-file", "--batch"], {
      cwd: repository,
      input: batch.map(({ object }) => `${object}\n`).join(""),
      // Each object's header line, its content and the line feed after it.
      maxBytes: bytes + batch.length * 128,
    });
    // Each object as `<object> blob <size>\n<content>\n`, every one whole.
    let at = 0;
    for (const file of batch) {
      const header = read.indexOf(10, at);
      const content = header + 1;
      const [object, type, size] =
        header < 0 ? [] : read.subarray(at, header).toString("utf8").split(" ");
      if (
        object !== file.object ||
        type !== "blob" ||
        Number(size) !== file.size ||
        read[content + file.size] !== 10
      )
        return yield* Effect.fail(
          new gitFailures.GIT_FAILED({
            report: `Git couldn't read ${file.path} from the repository`,
          }),
        );
      yield* tar.add(file.path, file.executable, file.size, [
        read.subarray(content, content + file.size),
      ]);
      at = content + file.size + 1;
    }
    if (at !== read.length)
      return yield* Effect.fail(
        new gitFailures.GIT_FAILED({ report: "Git answered more than the files it was asked for" }),
      );
    start = end;
  }
});

/** A source folder's quark.json, as its text and as the manifest that text
 * says: a Git install builds from the very text it read. A folder holding a
 * built package is refused: Matter builds every quark it installs. So is a
 * quark for other systems than this one, or one written for a newer kit than
 * this Matter's, which Matter neither reviews nor installs here. */
export const readSourceText = Effect.fn("readSourceText")(function* (folder: string) {
  const text = yield* Effect.tryPromise({
    try: () => readFile(join(folder, QUARK_FILE), "utf8"),
    catch: (cause) => new FileError({ cause }),
  }).pipe(
    Effect.catch(({ cause }) =>
      Effect.gen(function* () {
        const directory = yield* Effect.tryPromise({
          try: () => stat(folder),
          catch: (cause) => new FileError({ cause }),
        }).pipe(
          Effect.map((info) => info.isDirectory()),
          Effect.catch(({ cause }) =>
            missingFile(cause) || (cause as NodeJS.ErrnoException).code === "ENOTDIR"
              ? Effect.succeed(false)
              : Effect.fail(filesUnreadable(cause)),
          ),
        );
        if (!directory) return yield* new NoSuchFolder({ report: folder });
        return yield* missingFile(cause) ? new NoQuarkFile() : filesUnreadable(cause);
      }),
    ),
  );
  // Keep the native JSON report and the existing serialized bytes.
  const raw = yield* Effect.try({
    // @effect-diagnostics-next-line globalJsonInEffect:off
    try: () => JSON.parse(text) as unknown,
    catch: (error) => new QuarkFileNotJson({ report: problemText(error) }),
  });
  if (yield* isBuiltPackage(folder)) return yield* new BuiltPackageNotSource();
  const newer = newerKitRefusal(raw);
  if (newer) return yield* Effect.fail(newer);
  const manifest = yield* readSource(folder, raw).pipe(
    Effect.mapError((error) => new QuarkFileUnfit({ report: problemText(error) })),
  );
  const elsewhere = platformRefusal(manifest.title, manifest.platforms, process.platform);
  if (elsewhere) return yield* new QuarkPlatformUnsupported({ description: elsewhere });
  return { text, manifest };
});

/** A package spec that points at a folder on the computer rather than a version. */
const LOCAL_SPEC = /^(?:file|link|portal):(.*)$/;

/** A quark from Git builds from its own folder alone: a dependency pointing
 * outside it (`file:../shared`, a workspace) would change the quark while its
 * folder stays the same, so it is refused. */
export const checkSelfContained = Effect.fn("checkSelfContained")(function* (folder: string) {
  // Read before either is: a link could name any file on this computer.
  for (const name of [QUARK_FILE, "package.json"])
    if (
      (yield* Effect.tryPromise({
        try: () => lstat(join(folder, name)),
        catch: (cause) => new FileError({ cause }),
      }).pipe(Effect.catch(() => Effect.succeed(undefined))))?.isSymbolicLink()
    )
      return yield* new SourceFileIsLink({ file: name });
  const text = yield* Effect.tryPromise({
    try: () => readFile(join(folder, "package.json"), "utf8"),
    catch: (cause) => new FileError({ cause }),
  }).pipe(Effect.catch(() => Effect.succeed(undefined)));
  if (text === undefined) return;
  // Keep the native JSON report and the existing serialized bytes.
  const manifest = yield* Effect.try({
    // @effect-diagnostics-next-line globalJsonInEffect:off
    try: () => JSON.parse(text) as Record<string, unknown>,
    catch: diskFailed,
  }).pipe(Effect.catch(() => Effect.succeed(undefined)));
  // Its build says what is wrong with malformed package JSON.
  if (manifest === undefined) return;
  const outside = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]
    .flatMap((field) => {
      const specs = manifest[field];
      return specs && typeof specs === "object" ? Object.entries(specs) : [];
    })
    .filter(([, spec]) => {
      if (typeof spec !== "string") return false;
      if (spec.startsWith("workspace:")) return true;
      const local = LOCAL_SPEC.exec(spec)?.[1];
      if (local === undefined) return false;
      const path = relative(folder, resolve(folder, local));
      return path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path);
    })
    .map(([name]) => name);
  if (outside.length) return yield* new DependenciesOutside({ outside });
});

/** The source the registry records: the commit `resolved` names, EITHER the
 * marketplace `list` whose pin it follows (no `ref`) OR the Git `ref` it came
 * from (no `list`), and the quark folder's `tree` at that commit. */
export function recordedSource(
  source: GitSourceInput,
  resolved: ResolvedRef,
  tree: string,
): GitQuarkSource {
  const list =
    officialRepository(source.url) !== undefined && !resolved.pinned
      ? { url: OFFICIAL_MARKETPLACE.url }
      : source.list === undefined
        ? undefined
        : {
            url: source.list.url,
            ...(source.list.ref === undefined ? {} : { ref: source.list.ref }),
          };
  if (list !== undefined)
    return {
      kind: "git",
      url: source.url,
      ...(source.path ? { path: source.path } : {}),
      list,
      commit: resolved.commit,
      tree,
    };
  return {
    kind: "git",
    url: source.url,
    ref: resolved.ref ?? resolved.commit,
    ...(source.path ? { path: source.path } : {}),
    commit: resolved.commit,
    tree,
  };
}
