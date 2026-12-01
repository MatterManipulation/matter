import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  access,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { STRICT } from "../home/file.ts";
import { ownProcess } from "../owned-process.ts";
import { errorOf, recover } from "../sdk/build/effects.ts";
import { KIT_PACKAGES } from "../sdk/build/kit-packages.ts";
import { isSnapshot, readyFor, SNAPSHOT_READY } from "../sdk/build/snapshot-path.ts";
import type { CodedFailure } from "../sdk/coded-error.ts";
import { systemTar } from "../sdk/commands.ts";
import { problemOf, problemText } from "../sdk/errors.ts";
import { fileCause, missingFile, removeTree, replace } from "../sdk/files.ts";
import { DiskFailed, diskFailed, KitUnavailable, onDisk } from "./failures.ts";
import { entryOf, HOME_COMMANDS, writeHomeLaunchers, writeNodeTools } from "./launchers.ts";
import { collectSnapshots, removeSnapshot, selectSnapshot } from "./snapshots.ts";

const run = promisify(execFile);
const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
/** Which kit a snapshot is: `sha256` is `kitDigest` of what it holds, so the
 * same packages are the same kit however often they are packed. */
const identityFields = {
  version: Schema.String,
  platform: Schema.String,
  arch: Schema.String,
  sha256: digest,
};
const readIdentity = Schema.decodeUnknownSync(Schema.Struct(identityFields));
/** kit.json beside the archive: the kit's identity, and `archive`, the
 * archive's own sha256, which carrying it must keep. */
const readShipped = Schema.decodeUnknownSync(Schema.Struct({ ...identityFields, archive: digest }));

/** The system tar's arguments that pack `folder` into `archive` on
 * `platform`. On macOS, names and link targets keep their bytes, which its
 * tar would otherwise turn to another Unicode form, so what unpacks still has
 * the digest it was packed with; and no file's extended attributes (such as
 * the `com.apple.provenance` macOS gives downloaded files) become `._` entries
 * of their own, which would unpack as files of the kit. */
export const kitArchiveArgs = (platform: NodeJS.Platform, folder: string, archive: string) => [
  "-czf",
  archive,
  ...(platform === "darwin"
    ? ["--format=pax", "--options", "hdrcharset=BINARY", "--no-mac-metadata"]
    : []),
  "-C",
  folder,
  ".",
];

/** Packs `folder` into `archive`, the kit's archive, as prepareKit unpacks it
 * (`kitArchiveArgs`). */
export const packKitArchive = Effect.fn("packKitArchive")(function* (
  folder: string,
  archive: string,
) {
  const answered = yield* Deferred.make<void, DiskFailed>();
  const owned = yield* ownProcess((leader) =>
    execFile(systemTar(), kitArchiveArgs(process.platform, folder, archive), leader, (error) => {
      Deferred.doneUnsafe(answered, error ? Exit.fail(diskFailed(error)) : Exit.void);
    }),
  );
  yield* Deferred.await(answered).pipe(Effect.catch(({ cause }) => Effect.die(cause)));
  yield* owned.release;
});

/** How many files the digest reads ahead, in path order. */
const READS_AT_ONCE = 16;

/** The digest of each entry's path, kind, executable bit and bytes, in path
 * order. Interruption waits for the reads under way to close. */
export const kitDigest = Effect.fn("kitDigest")(function* (folder: string) {
  const field = (text: string) => `${Buffer.byteLength(text)}:${text}`;
  const names: { name: string; kind: "folder" | "link" | "file" }[] = [];
  const walk = function* (path: string): Effect.fn.Return<void, DiskFailed> {
    const entries = yield* Effect.tryPromise({
      try: () => readdir(join(folder, path), { withFileTypes: true }),
      catch: diskFailed,
    });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const name = path ? `${path}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        names.push({ name, kind: "folder" });
        yield* walk(name);
      } else if (entry.isSymbolicLink()) names.push({ name, kind: "link" });
      else if (entry.isFile()) names.push({ name, kind: "file" });
      else
        return yield* Effect.fail(
          diskFailed(new Error(`${join(folder, name)} is neither a file, a folder nor a link`)),
        );
    }
  };
  yield* walk("");
  const fields = ({ name, kind }: (typeof names)[number]) =>
    Effect.gen(function* () {
      const at = join(folder, name);
      if (kind === "folder") return [`d${field(name)}`];
      if (kind === "link")
        return [
          `l${field(name)}${field(yield* Effect.tryPromise({ try: () => readlink(at), catch: diskFailed }))}`,
        ];
      const closing = yield* Deferred.make<void, DiskFailed>();
      const read = yield* Effect.acquireUseRelease(
        Effect.tryPromise({ try: () => open(at), catch: diskFailed }),
        (file) =>
          Effect.gen(function* () {
            const { mode } = yield* Effect.tryPromise({
              try: () => file.stat(),
              catch: diskFailed,
            });
            const bytes = yield* Effect.tryPromise({
              try: () => file.readFile(),
              catch: diskFailed,
            });
            return [`f${field(name)}${mode & 0o100 ? "x" : "-"}${bytes.length}:`, bytes];
          }).pipe(Effect.exit),
        (file) =>
          Deferred.complete(
            closing,
            Effect.tryPromise({ try: () => file.close(), catch: diskFailed }),
          ),
      );
      // As the former finally did, a failed close takes precedence over the read.
      yield* Deferred.await(closing);
      return yield* read;
    }).pipe(Effect.uninterruptible);
  const hash = createHash("sha256");
  yield* Stream.fromIterable(names).pipe(
    // Observe failures in path order too, as the former ordered read promises did.
    Stream.mapEffect((entry) => fields(entry).pipe(Effect.exit), { concurrency: READS_AT_ONCE }),
    Stream.runForEach((read) =>
      Effect.flatMap(read, (parts) =>
        Effect.sync(() => {
          for (const part of parts) hash.update(part);
        }),
      ),
    ),
  );
  return hash.digest("hex");
});

/** Who owns the archive's extraction: Matter, which records its process
 * group in the ledger and ends it once done, so nothing is left to write
 * into what is deleted next; or, for a build script or a CI installer, the
 * caller's own process ownership. */
export type Extraction = "matter" | "caller";

/** An archive that doesn't unpack, or doesn't hold the kit its kit.json
 * names: `KIT_UNAVAILABLE` carries its words. */
class KitArchiveRefused extends Data.TaggedError("KitArchiveRefused")<{
  readonly reason: string;
}> {}

/** Unpacks `archive` into `folder`, ended by the caller's interruption. One
 * Matter owns not verified gone keeps its record, which the next start reaps. */
const extract = (archive: string, folder: string, extraction: Extraction) => {
  const args = ["-xzf", archive, "-C", folder];
  if (extraction === "caller")
    return Effect.asVoid(
      Effect.tryPromise({
        try: (signal) => run(systemTar(), args, { signal }),
        catch: (error) => new KitArchiveRefused({ reason: problemText(error) }),
      }),
    );
  return Effect.scoped(
    Effect.gen(function* () {
      const owned = yield* ownProcess((leader) =>
        spawn(systemTar(), args, { ...leader, stdio: ["ignore", "ignore", "pipe"] }),
      );
      let said = "";
      owned.child.stderr.on("data", (chunk: Buffer) => {
        said = (said + chunk.toString("utf8")).slice(-8_000);
      });
      const closed = yield* owned.closed;
      yield* owned.kill;
      if (closed.code !== 0)
        return yield* new KitArchiveRefused({
          reason: `${systemTar()} ${args.join(" ")} failed: ${said.trim() || closed.code}`,
        });
    }),
  );
};

/** The kit `archiveFolder` carries, against what this home holds: the kit's
 * identity, where it goes, and whether it must be unpacked there. */
const planned = Effect.fn("planned")(function* (home: string, archiveFolder: string) {
  const text = yield* onDisk(() => readFile(join(archiveFolder, "kit.json"), "utf8"));
  // Keep the native JSON report and the existing serialized bytes.
  const { archive: packed, ...manifest } = yield* Effect.try({
    // @effect-diagnostics-next-line globalJsonInEffect:off
    try: () => readShipped(JSON.parse(text), STRICT),
    catch: diskFailed,
  });
  if (manifest.platform !== process.platform || manifest.arch !== process.arch)
    return yield* Effect.fail(
      diskFailed(
        new Error(
          `The kit is for ${manifest.platform}/${manifest.arch}; this machine is ${process.platform}/${process.arch}`,
        ),
      ),
    );
  const kits = join(home, "kit");
  if (
    (yield* onDisk(() => lstat(kits)).pipe(
      Effect.catch(() => Effect.succeed(undefined)),
    ))?.isSymbolicLink()
  )
    return yield* Effect.fail(
      diskFailed(new Error(`${kits} links elsewhere; choose a home of its own`)),
    );
  const kit = join(kits, manifest.sha256);
  const missing = (error: DiskFailed | CodedFailure) =>
    error instanceof DiskFailed && missingFile(error.cause);
  const present = yield* onDisk(() => lstat(kit)).pipe(
    Effect.catchIf(missing, () => Effect.succeed(undefined)),
  );
  if (present?.isSymbolicLink())
    return yield* Effect.fail(
      diskFailed(new Error(`${kit} links elsewhere; choose a home of its own`)),
    );
  const bin = join(home, "bin");
  if (
    (yield* onDisk(() => lstat(bin)).pipe(
      Effect.catchIf(missing, () => Effect.succeed(undefined)),
    ))?.isSymbolicLink()
  )
    return yield* Effect.fail(
      diskFailed(new Error(`${bin} links elsewhere; choose a home of its own`)),
    );
  let current = present
    ? yield* Effect.gen(function* () {
        const text = yield* onDisk(() => readFile(join(kit, "kit.json"), "utf8"));
        // Keep the native JSON report and the existing serialized bytes.
        return yield* Effect.try({
          // @effect-diagnostics-next-line globalJsonInEffect:off
          try: () => JSON.stringify(readIdentity(JSON.parse(text), STRICT)),
          catch: diskFailed,
        });
      }).pipe(Effect.catch(() => Effect.succeed("")))
    : "";
  if (current) {
    const valid = yield* Effect.gen(function* () {
      if (
        !(yield* isSnapshot(kit, "kit").pipe(
          recover((cause) => Effect.fail(diskFailed(errorOf(cause)))),
        ))
      )
        return false;
      for (const { name } of KIT_PACKAGES)
        yield* onDisk(() => access(join(kit, "node_modules", name, "package.json")));
      for (const command of HOME_COMMANDS) {
        const entry = yield* entryOf(join(kit, "node_modules"), "@matter/sdk", command);
        yield* onDisk(() => access(entry));
      }
      return true;
    }).pipe(Effect.catch(() => Effect.succeed(false)));
    if (!valid) current = "";
  }
  // A schema-decoded identity, which stringify can't refuse.
  // @effect-diagnostics-next-line globalJsonInEffect:off
  return { manifest, packed, kits, kit, needed: current !== JSON.stringify(manifest) };
});

/** Unpacks the kit into `kit` through a staging folder moved into place
 * whole. One cut short leaves its staging to the next start's collection:
 * removing thousands of files is slow under a virus scanner. */
const unpacked = (
  plan: Effect.Success<ReturnType<typeof planned>>,
  archiveFolder: string,
  home: string,
  extraction: Extraction,
  /** Where a quit may end it: the extraction, the digest, and before each. */
  stoppable: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const { manifest, packed, kits, kit } = plan;
    const archive = yield* onDisk(() => readFile(join(archiveFolder, "kit.tgz")));
    if (createHash("sha256").update(archive).digest("hex") !== packed)
      return yield* new KitArchiveRefused({ reason: "The kit archive doesn't match kit.json" });
    yield* onDisk(() => mkdir(home, { recursive: true, mode: 0o700 }));
    yield* onDisk(() => mkdir(kits, { recursive: true }));
    const staging = yield* Effect.acquireRelease(
      Effect.suspend(() => {
        const made = join(kits, `.staging-${randomUUID()}`);
        return Effect.as(
          onDisk(() => mkdir(made)),
          made,
        );
      }),
      (made, exit) =>
        Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
          ? Effect.void
          : removeTree(made).pipe(Effect.catch(({ cause }) => Effect.die(cause))),
    );
    const verified = join(staging, ".archive.tgz");
    yield* onDisk(() => writeFile(verified, archive));
    yield* stoppable(Effect.yieldNow);
    yield* stoppable(extract(verified, staging, extraction));
    yield* removeTree(verified).pipe(Effect.mapError((failure) => diskFailed(fileCause(failure))));
    // The archive arrived whole; it must also hold the kit kit.json names.
    const digest = yield* stoppable(kitDigest(join(staging, "node_modules")));
    if (digest !== manifest.sha256)
      return yield* new KitArchiveRefused({
        reason: "The kit archive doesn't hold the kit kit.json names",
      });
    yield* onDisk(() => writeFile(join(staging, "kit.json"), JSON.stringify(manifest)));
    yield* onDisk(() => writeFile(join(staging, SNAPSHOT_READY), readyFor("kit")));
    yield* stoppable(Effect.yieldNow);
    yield* removeSnapshot(kit);
    yield* replace(staging, kit).pipe(Effect.mapError((failure) => diskFailed(fileCause(failure))));
  }).pipe(Effect.scoped);

/** Install the archive carried by this Matter (or fetched by CI) into its
 * home, answering where the kit's packages are. Launchers use this machine's
 * runtime. The caller's interruption, as Matter quits, ends the extraction,
 * the digest's walk and the collection of older snapshots: the snapshot is
 * staged and moved into place whole, so one cut short is done again at the
 * next start, whose collection removes what it leaves (`collectSnapshots`).
 * Anything else that goes wrong is KIT_UNAVAILABLE. */
export const prepareKit = (
  home: string,
  archiveFolder: string,
  node: string,
  extraction: Extraction,
) =>
  // A quit ends it only where nothing is left half done: before and during
  // the extraction, the digest's walk, and the collection after publishing.
  Effect.uninterruptibleMask((stoppable) =>
    Effect.gen(function* () {
      const plan = yield* planned(home, archiveFolder);
      if (plan.needed) yield* unpacked(plan, archiveFolder, home, extraction, stoppable);
      const { kit } = plan;
      yield* selectSnapshot(kit);
      yield* writeNodeTools(join(kit, "bin"), join(kit, "node_modules"), node);
      yield* writeHomeLaunchers(home, join(kit, "node_modules"), node, join(kit, "bin"));
      // Last, once the kit is published: the next start removes what a cut
      // short collection leaves.
      yield* stoppable(collectSnapshots(join(home, "kit"), kit));
      return join(kit, "node_modules");
    }),
  ).pipe(
    Effect.mapError((error) => {
      const cause =
        error instanceof KitArchiveRefused ? { message: error.reason } : problemOf(error);
      return new KitUnavailable({
        report: [cause.message, cause.report].filter(Boolean).join("\n\n"),
        ...(cause.agentGuidance ? { next: cause.agentGuidance } : {}),
      });
    }),
  );
