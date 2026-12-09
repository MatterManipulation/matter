import { randomUUID } from "node:crypto";
import { cp, mkdir, readdir, rename, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { gitFormat } from "../home/registry.ts";
import { FileError, missingFile, removeTree } from "../sdk/files.ts";
import { changedFiles, unlinked, upstreamCall, writeOriginal } from "./changed-quarks.ts";
import { FolderNotEmpty, NotFromGit, NotInstalled, NoUpstreamUpdate } from "./failures.ts";
import { type Installing, installedAs } from "./installs.ts";

const installedQuark = (ctx: Installing, quarkId: string) =>
  Effect.flatMap(installedAs(ctx, quarkId), (quark) =>
    quark ? Effect.succeed(quark) : Effect.fail(new NotInstalled({ quark: quarkId })),
  );

/** Refuses a folder that holds anything: what's written there is the
 * source alone. */
const emptyFolder = (folder: string) =>
  Effect.gen(function* () {
    const held = yield* Effect.tryPromise({
      try: () => readdir(folder),
      catch: (cause) => new FileError({ cause }),
    }).pipe(
      Effect.catchIf(
        ({ cause }) => missingFile(cause),
        () => Effect.succeed([] as string[]),
      ),
      Effect.catch(({ cause }) => Effect.die(cause)),
    );
    if (held.length) return yield* Effect.fail(new FolderNotEmpty({ folder }));
    yield* Effect.promise(() => mkdir(dirname(folder), { recursive: true }));
  });

/** Writes an installed Git quark's exact source, the files its tree names,
 * into `into`, which must be empty or absent and is never written over:
 * from what Matter keeps, else from its host at the commit it records. For
 * changing it, then installing that folder with `replace`, which records
 * what it was changed from. */
export const writeSource = (ctx: Installing, quarkId: string, into: string) =>
  Effect.gen(function* () {
    const quark = yield* installedQuark(ctx, quarkId);
    const { source } = quark;
    if (source.kind !== "git")
      return yield* Effect.fail(new NotFromGit({ title: quark.manifest.title }));
    yield* emptyFolder(into);
    const fetched = yield* ctx.repositories.installed(source);
    const writing = `${into}.writing-${randomUUID().slice(0, 8)}`;
    // Moved into place whole; anything written there meanwhile refuses it.
    // Capture the copy result so a failed cleanup wins, as the former finally did.
    const moved = yield* Effect.acquireUseRelease(
      Effect.succeed(writing),
      () =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            cp(fetched.folder, writing, { recursive: true, errorOnExist: true, force: false }),
          );
          const cleared = yield* Effect.tryPromise({
            try: () => rmdir(into),
            catch: (cause) => new FileError({ cause }),
          }).pipe(
            Effect.as(true),
            Effect.catchIf(
              ({ cause }) => missingFile(cause),
              () => Effect.succeed(true),
            ),
            Effect.catch(() => Effect.succeed(false)),
          );
          return (
            cleared &&
            (yield* Effect.tryPromise({
              try: () => rename(writing, into),
              catch: (cause) => new FileError({ cause }),
            }).pipe(
              Effect.as(true),
              Effect.catch(() => Effect.succeed(false)),
            ))
          );
        }).pipe(Effect.exit),
      () => removeTree(writing).pipe(Effect.catch(({ cause }) => Effect.die(cause))),
    ).pipe(Effect.flatten, Effect.uninterruptible);
    if (!moved) return yield* Effect.fail(new FolderNotEmpty({ folder: into }));
    return { folder: into };
  }).pipe(Effect.scoped);

/** For a changed quark whose original has an update: a folder of this ask's
 * own, `<home>/upstream/<id>/<commit>-…/`, holding the original as the
 * quark was changed from (`base`) and as the update has it (`latest`),
 * which goes a day later. It answers them, the update, and which files the
 * update and the person's folder each changed. */
export const writeUpstream = (ctx: Installing, quarkId: string) =>
  Effect.gen(function* () {
    const quark = yield* installedQuark(ctx, quarkId);
    const offered = (yield* SubscriptionRef.get(ctx.status)).offers.get(quarkId);
    const from = quark.source.kind === "folder" ? quark.source.upstream : undefined;
    if (!from || quark.source.kind !== "folder" || !offered || !("upstream" in offered))
      return yield* Effect.fail(new NoUpstreamUpdate({ title: quark.manifest.title }));
    const { commit, tree, version } = offered.upstream;
    const yours = quark.source.path;
    const [base, latest] = yield* Effect.all(
      [
        ctx.repositories.installed({ kind: "git", ...gitFormat(from) }),
        ctx.repositories.installed({ kind: "git", ...gitFormat(from), commit, tree }),
      ],
      { concurrency: 2 },
    );
    const root = upstreamCall(ctx.home, quarkId, commit);
    yield* unlinked(ctx.home, root);
    const paths = { base: join(root, "base"), latest: join(root, "latest") };
    yield* writeOriginal(base.folder, paths.base);
    yield* writeOriginal(latest.folder, paths.latest);
    const changes = yield* changedFiles(paths.base, paths.latest, yours);
    return { ...paths, update: { commit, version }, changes };
  }).pipe(Effect.scoped);
