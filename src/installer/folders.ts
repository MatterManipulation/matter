import { cp, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { diskFull } from "../home/file.ts";
import { keptData } from "../home/quark-data.ts";
import {
  gitFormat,
  type InstalledQuark,
  type InstallTarget,
  identityConflict,
  idTakenError,
  ownVersion,
  QuarkChangedError,
  QuarkHoldsAnotherError,
  type QuarkSource,
  stillHeld,
  type Upstream,
} from "../home/registry.ts";
import type { SourceManifest } from "../sdk/build/source-manifest.ts";
import type { QuarkManifest } from "../sdk/contracts.ts";
import { removeTree } from "../sdk/files.ts";
import { tryPromiseToEnd } from "../settled-promise.ts";
import { buildKeys } from "./build-queue.ts";
import { sourceDigest } from "./changed-quarks.ts";
import {
  type InstallFailure,
  isNotSelfContained,
  NotTheOfferedUpdate,
  SourceIsReview,
  SourceIsUpstream,
  UpstreamNeedsOwnFolder,
} from "./failures.ts";
import { type Replaced, underReview } from "./fetch.ts";
import { buildAndStore, dropOffer, type Installing, installedAs, stillOver } from "./installs.ts";
import { filesUnreadable } from "./quark-files.ts";
import { checkSelfContained, readSourceText } from "./sources.ts";
import { attempt } from "./status.ts";
import { within } from "./within.ts";

type By = "person" | "agent";

/** A folder asked to install, read, for as long as the scope it was read
 * in. One an agent's `replace` installs over a quark from another source
 * (`replaces`) is copied first, and `install` builds exactly that copy over
 * exactly that installation; nothing done to the folder meanwhile changes
 * what installs. With `replaces` absent, `install` builds the folder as it
 * is then, only while it holds the quark read here and that quark's ID is
 * held by what held it here: it takes up the data a removed quark left
 * under its ID when there is some (`kept`). */
export interface PreparedFolder {
  folder: string;
  /** Its quark.json as read, from the copy when there is one. */
  quark: SourceManifest;
  /** The folder updates an already-installed quark from this same folder. */
  updating?: true;
  replaces?: Replaced;
  kept?: { id: string };
  install: Effect.Effect<QuarkManifest, InstallFailure>;
}

/** A folder to build: never a review's copy, which installs only from its
 * Git source, as the person reviews it, nor Matter's copy of an original. */
const sourceFolder = (ctx: Installing, path: string) =>
  Effect.gen(function* () {
    const folder = resolve(path);
    // The originals Matter writes for a day, which no quark installs from.
    if (yield* within(join(ctx.home, "upstream"), folder))
      return yield* Effect.fail(new SourceIsUpstream());
    for (const copy of yield* Ref.get(ctx.copies))
      if (yield* within(copy, folder)) return yield* Effect.fail(new SourceIsReview());
    return folder;
  });

/** What a changed quark installed from `folder` is changed from once the
 * update Matter offers, at `commit`, is brought in; refused for any other
 * folder or commit. */
const broughtIn = (
  ctx: Installing,
  current: InstalledQuark | undefined,
  folder: string,
  commit: string,
) =>
  Effect.gen(function* () {
    const changedFrom =
      current?.source.kind === "folder" &&
      !identityConflict(current, { kind: "folder", path: folder })
        ? current.source.upstream
        : undefined;
    if (!current || !changedFrom) return yield* Effect.fail(new UpstreamNeedsOwnFolder());
    const offered = (yield* SubscriptionRef.get(ctx.status)).offers.get(current.manifest.id);
    if (!offered || !("upstream" in offered) || offered.upstream.commit !== commit)
      return yield* Effect.fail(new NotTheOfferedUpdate());
    const { tree, version, title } = offered.upstream;
    return {
      ...gitFormat(changedFrom),
      commit,
      tree,
      version,
      title,
    } satisfies Upstream;
  });

/** A copy of a folder asked to install, in a temporary folder of the
 * caller's scope: what the person is shown and what builds. A link among
 * its source files refuses it, so what's shown is all there is. */
const copied = (
  ctx: Installing,
  folder: string,
  quarkId: string,
  { excludeModules = false }: { excludeModules?: boolean } = {},
) =>
  Effect.gen(function* () {
    const scratch = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () => mkdtemp(join(tmpdir(), "matter-replace-")),
        catch: (error) => diskFull(error) ?? filesUnreadable(error),
      }),
      (made) => removeTree(made).pipe(Effect.catch(({ cause }) => Effect.die(cause))),
    );
    yield* underReview(ctx, scratch);
    const copy = join(scratch, "quark");
    // Given up, it waits for the copy to stop: the scope removes `scratch` after.
    const real = yield* Effect.tryPromise({
      try: () => realpath(folder),
      catch: (error) => diskFull(error) ?? filesUnreadable(error),
    });
    yield* tryPromiseToEnd({
      try: () =>
        cp(real, copy, {
          recursive: true,
          verbatimSymlinks: true,
          filter: (each) =>
            basename(each) !== ".git" && (!excludeModules || basename(each) !== "node_modules"),
        }),
      catch: (error) => diskFull(error) ?? filesUnreadable(error),
    });
    const digest = yield* sourceDigest(copy).pipe(
      Effect.mapError((error) =>
        isNotSelfContained(error) ? error : (diskFull(error.cause) ?? filesUnreadable(error.cause)),
      ),
    );
    if (excludeModules) yield* checkSelfContained(copy);
    const read = yield* readSourceText(copy);
    // The folder changed between the two reads.
    if (read.manifest.id !== quarkId)
      return yield* Effect.fail(new QuarkChangedError({ title: read.manifest.title }));
    return { copy, read, digest };
  });

/** Builds a reviewed folder snapshot (`copy`), refusing before building if
 * what holds the ID or the folder's own source files drifted since review. */
const installReviewedFolder = (
  ctx: Installing,
  folder: string,
  copy: string,
  digest: string,
  source: Extract<QuarkSource, { kind: "folder" }>,
  target: InstallTarget,
  read: { text: string; manifest: SourceManifest },
  { by, replacing, brought }: { by: By; replacing: boolean; brought?: Upstream },
) =>
  Effect.gen(function* () {
    yield* stillOver(ctx, target, read.manifest.title);
    const now = yield* sourceDigest(folder).pipe(
      Effect.mapError(() => new QuarkChangedError({ title: read.manifest.title })),
    );
    if (now !== digest)
      return yield* Effect.fail(new QuarkChangedError({ title: read.manifest.title }));
    const current = yield* installedAs(ctx, target.id);
    const changedFrom =
      brought ??
      (!replacing && current?.source.kind === "folder" ? current.source.upstream : undefined);
    const { manifest, startFailure } = yield* buildAndStore(ctx, {
      folder: copy,
      source: changedFrom ? { ...source, upstream: changedFrom } : source,
      target,
      read,
      replacing,
      by,
    });
    const offered = (yield* SubscriptionRef.get(ctx.status)).offers.get(manifest.id);
    if (
      replacing ||
      !changedFrom ||
      (brought && offered && "upstream" in offered && offered.upstream.commit === brought.commit)
    )
      yield* dropOffer(ctx, manifest.id);
    if (startFailure) return yield* Effect.fail(startFailure);
    return manifest;
  });

/** Builds a folder as it is in its turn, as asked (`asked`); with `brought`,
 * the update of its original an agent brought into it, which the quark is
 * then recorded as changed from. */
const installSource = (
  ctx: Installing,
  folder: string,
  asked: InstallTarget,
  { by, brought }: { by: By; brought?: Upstream },
) =>
  Effect.gen(function* () {
    const source: QuarkSource = { kind: "folder", path: folder };
    const read = yield* readSourceText(folder);
    if (read.manifest.id !== asked.id)
      return yield* Effect.fail(
        new QuarkHoldsAnotherError({ found: read.manifest.id, asked: asked.id }),
      );
    const current = yield* installedAs(ctx, asked.id);
    if (current && identityConflict(current, source))
      return yield* Effect.fail(
        idTakenError({ title: current.manifest.title, source: current.source }),
      );
    // Asked when nothing held its ID, it may find this folder's own install,
    // asked just before, holding it by now: that one it updates. Asked over
    // an installation, it never comes back as a new one once that is gone.
    const target: InstallTarget = {
      id: asked.id,
      over: asked.over ?? (current ? { installation: current.installation } : null),
    };
    if (!stillHeld(current, target.over))
      return yield* Effect.fail(new QuarkChangedError({ title: read.manifest.title }));
    // Installed again from its folder, a changed quark is still changed from
    // the same original, whose update still waits, unless it brings that in.
    const changedFrom =
      brought ?? (current?.source.kind === "folder" ? current.source.upstream : undefined);
    const { manifest, startFailure } = yield* buildAndStore(ctx, {
      folder,
      source: changedFrom ? { ...source, upstream: changedFrom } : source,
      target,
      read,
      replacing: false,
      by,
    });
    const offered = (yield* SubscriptionRef.get(ctx.status)).offers.get(manifest.id);
    if (
      !changedFrom ||
      (brought && offered && "upstream" in offered && offered.upstream.commit === brought.commit)
    )
      yield* dropOffer(ctx, manifest.id);
    if (startFailure) return yield* Effect.fail(startFailure);
    return manifest;
  });

/**
 * Reads a folder asked to install, for the person to accept first when it
 * takes up data a removed quark left, or, with an agent's `replace`, replaces
 * a quark installed from another source; one that comes with Matter is
 * refused here. With `upstream`, the commit of the update Matter offers for
 * the changed quark installed from this folder, which the agent brought in:
 * the quark is recorded as changed from it. Nothing of the folder runs. Its
 * path is its source, so installing the same folder again is an update, and
 * an ID installed from anywhere else is refused before anything builds.
 */
export const prepareFolder = (
  ctx: Installing,
  path: string,
  {
    by,
    replace = false,
    upstream,
    review = false,
  }: { by: By; replace?: boolean; upstream?: string; review?: boolean },
) =>
  Effect.gen(function* () {
    const folder = yield* sourceFolder(ctx, path);
    const { manifest } = yield* readSourceText(folder);
    const current = yield* installedAs(ctx, manifest.id);
    const source: QuarkSource = { kind: "folder", path: folder };
    const brought =
      upstream === undefined ? undefined : yield* broughtIn(ctx, current, folder, upstream);
    // Without `replace`, an ID installed from elsewhere is refused before
    // asking the person (when reviewing) or as the install starts.
    if (!replace || !current || !identityConflict(current, source)) {
      if (review && current && identityConflict(current, source))
        return yield* Effect.fail(
          idTakenError({ title: current.manifest.title, source: current.source }),
        );
      const kept = current ? undefined : yield* keptData(ctx.home, manifest.id);
      if (review) {
        const { copy, read, digest } = yield* copied(ctx, folder, manifest.id, {
          excludeModules: true,
        });
        const target: InstallTarget = {
          id: read.manifest.id,
          over: current ? { installation: current.installation, revision: current.revision } : null,
        };
        const what = {
          quark: read.manifest.id,
          title: read.manifest.title,
          kind: current ? "update" : "install",
          source,
        } as const;
        return {
          folder,
          quark: read.manifest,
          ...(current ? { updating: true as const } : {}),
          ...(kept ? { kept } : {}),
          install: Effect.flatMap(buildKeys(read.manifest.id, folder), (keys) =>
            ctx.queue.inTurn(keys)(
              attempt(
                ctx,
                what,
                by,
                installReviewedFolder(ctx, folder, copy, digest, source, target, read, {
                  by,
                  replacing: false,
                  ...(brought ? { brought } : {}),
                }),
              ),
            ),
          ),
        } satisfies PreparedFolder;
      }
      // Bound here, where it is read and the person asked: the quark the
      // folder holds, over the installation that holds its ID, or none. An
      // update brought in is over the package checked against the offer too.
      const target: InstallTarget = {
        id: manifest.id,
        over: current
          ? {
              installation: current.installation,
              ...(brought ? { revision: current.revision } : {}),
            }
          : null,
      };
      const what = {
        quark: manifest.id,
        title: manifest.title,
        kind: current ? "update" : "install",
        source,
      } as const;
      return {
        folder,
        quark: manifest,
        ...(current ? { updating: true as const } : {}),
        ...(kept ? { kept } : {}),
        install: Effect.flatMap(buildKeys(manifest.id, folder), (keys) =>
          ctx.queue.inTurn(keys)(
            attempt(
              ctx,
              what,
              by,
              installSource(ctx, folder, target, { by, ...(brought ? { brought } : {}) }),
            ),
          ),
        ),
      } satisfies PreparedFolder;
    }
    if (current.source.kind === "matter")
      return yield* Effect.fail(
        idTakenError({ title: current.manifest.title, source: current.source }),
      );
    // A quark changed from one installed from Git records what it was made from.
    const replacing: QuarkSource =
      current.source.kind === "git"
        ? {
            ...source,
            upstream: {
              ...gitFormat(current.source),
              version: current.manifest.version,
              title: current.manifest.title,
            },
          }
        : source;
    const { copy, read } = yield* copied(ctx, folder, manifest.id);
    const target: InstallTarget = {
      id: read.manifest.id,
      over: { installation: current.installation, revision: current.revision },
    };
    // What the card names as staying on is what stays on: one turned on
    // while it waits goes, as from anywhere else. An action stays on only
    // under the title the person allowed it by, named so: one the new
    // version calls something else starts off, as a new one does.
    const on = (yield* ctx.permissions.current).installations[current.installation] ?? {};
    const allowed = new Map(
      (current.manifest.permissions ?? []).map(({ id, title }) => [id, title] as const),
    );
    const keeps = ownVersion(current.source, replacing)
      ? (read.manifest.permissions ?? [])
          .filter(({ id, title }) => on[id] === true && allowed.get(id) === title)
          .map(({ id, title }) => ({ id, title }))
      : undefined;
    const what = {
      quark: read.manifest.id,
      title: read.manifest.title,
      kind: "update",
      source: replacing,
    } as const;
    return {
      folder,
      quark: read.manifest,
      replaces: {
        title: current.manifest.title,
        source: current.source,
        ...(keeps ? { keeps } : {}),
      },
      // Builds the copy over the quark from another source the person was
      // shown it replace, or refuses before it builds once another holds the ID.
      install: Effect.flatMap(buildKeys(read.manifest.id), (keys) =>
        ctx.queue.inTurn(keys)(
          attempt(
            ctx,
            what,
            "agent",
            Effect.gen(function* () {
              yield* stillOver(ctx, target, read.manifest.title);
              const { manifest, startFailure } = yield* buildAndStore(ctx, {
                folder: copy,
                source: replacing,
                target,
                read,
                replacing: true,
                ...(keeps ? { keeps: keeps.map(({ id }) => id) } : {}),
                by: "agent",
              });
              yield* dropOffer(ctx, manifest.id);
              if (startFailure) return yield* Effect.fail(startFailure);
              return manifest;
            }),
          ),
        ),
      ),
    } satisfies PreparedFolder;
  });
