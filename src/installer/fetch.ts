import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { keptData } from "../home/quark-data.ts";
import {
  type GitQuarkSource,
  type InstalledQuark,
  identityConflict,
  idTakenError,
  type QuarkSource,
} from "../home/registry.ts";
import type { SourceManifest } from "../sdk/build/source-manifest.ts";
import type { QuarkReview, QuarkSourceView, UpdateDiff } from "../sdk/desktop.ts";
import { problemOf } from "../sdk/errors.ts";
import type { GitSourceInput } from "../sdk/quark-installs.ts";
import { EntryPinMismatch } from "./failures.ts";
import { remoteLinks } from "./git.ts";
import { type Installing, installedAs } from "./installs.ts";
import { checkSelfContained, readSourceText, recordedSource } from "./sources.ts";

/** The quark installed under an ID from another source, which an install
 * replaces once the person accepts. */
export interface Replaced {
  title: string;
  source: QuarkSource;
  /** The install makes it the person's own version of this quark
   * (`ownVersion`): the allowed actions on now that its package still
   * declares, by title, which alone stay on. The card names each. */
  keeps?: readonly { id: string; title: string }[];
}

/** A commit fetched and read, waiting to be built: its files written out to
 * read (`review.folder`), and held apart (`files`), which what installs is
 * written from again, so nothing done to those files meanwhile changes it.
 * Both live as long as the scope that fetched them. */
export interface Prepared {
  review: QuarkReview;
  files: string;
  /** The quark.json the review showed, as read: what accepting builds. */
  reviewed: { text: string; manifest: SourceManifest };
  source: GitQuarkSource;
  /** What is installed under the ID, which the review was made against:
   * the install refuses once anything else holds it, even the same package
   * installed again. */
  over: { installation: string; revision: string } | null;
  /** What the review's `taken` names, which only an agent's install replaces. */
  taken?: Replaced;
}

export function sourceView(source: QuarkSource): QuarkSourceView {
  if (source.kind !== "git") return source;
  const link = remoteLinks(source.url)?.commit(source.commit);
  return { ...source, ...(link ? { link } : {}) };
}

/** Holds `folder` as a copy under review for as long as the caller's scope:
 * no folder install takes it as its source meanwhile (`QUARK_SOURCE_IS_REVIEW`). */
export const underReview = (ctx: Installing, folder: string) =>
  Effect.acquireRelease(
    Ref.update(ctx.copies, (held) => new Set([...held, folder])),
    () => Ref.update(ctx.copies, (held) => new Set([...held].filter((each) => each !== folder))),
  );

/** Fetches a Git source's commit into a copy of its own and reads it for
 * review, against the quark installed under its ID; nothing of it runs. The
 * copy goes with the caller's scope. When `expectedTree` is given (as for a
 * marketplace list's pin), refuses a commit whose folder doesn't hold it. */
export const fetchedReview = (
  ctx: Installing,
  input: GitSourceInput,
  options?: { readonly expectedTree?: string },
) =>
  Effect.gen(function* () {
    const resolved = yield* ctx.repositories.resolve(input);
    const fetched = yield* ctx.repositories.fetchQuark(input, resolved);
    if (options?.expectedTree !== undefined && fetched.tree !== options.expectedTree)
      return yield* new EntryPinMismatch({
        url: input.url,
        commit: resolved.commit,
        tree: options.expectedTree,
      });
    yield* underReview(ctx, fetched.folder);
    yield* checkSelfContained(fetched.folder);
    const reviewed = yield* readSourceText(fetched.folder);
    const source = recordedSource(input, resolved, fetched.tree);
    const current = yield* installedAs(ctx, reviewed.manifest.id);
    const kept = current ? undefined : yield* keptData(ctx.home, reviewed.manifest.id);
    const review = describe(reviewed.manifest, source, current, fetched.folder, kept);
    return {
      review,
      files: fetched.files,
      reviewed,
      source,
      over: current ? { installation: current.installation, revision: current.revision } : null,
      ...(current && (review.taken || review.returning)
        ? { taken: { title: current.manifest.title, source: current.source } }
        : {}),
    } satisfies Prepared;
  });

function describe(
  manifest: SourceManifest,
  source: GitQuarkSource,
  current: InstalledQuark | undefined,
  folder: string,
  kept: QuarkReview["kept"],
): QuarkReview {
  // The person's changed version of this very quark, which its original replaces.
  const changed =
    current?.source.kind === "folder" &&
    current.source.upstream?.url === source.url &&
    current.source.upstream.path === source.path;
  const taken = current !== undefined && identityConflict(current, source) && !changed;
  return {
    id: randomUUID(),
    kind: current && !taken && !changed ? "update" : "install",
    ...(current && changed ? { returning: { version: current.manifest.version } } : {}),
    folder,
    ...(kept ? { kept } : {}),
    quark: {
      id: manifest.id,
      title: manifest.title,
      version: manifest.version,
      summary: manifest.description,
      ...(manifest.platforms ? { platforms: manifest.platforms } : {}),
    },
    source: sourceView(source) as QuarkReview["source"],
    permissions: manifest.permissions ?? [],
    ...(current && !taken
      ? {
          current: {
            version: current.manifest.version,
            source: sourceView(current.source),
          },
          changes: changesBetween(current, manifest, source),
        }
      : {}),
    ...(current && taken
      ? {
          taken: problemOf(idTakenError({ title: current.manifest.title, source: current.source })),
        }
      : {}),
  };
}

/** What changes when `installed` takes `next`: its version, the permissions
 * added or removed, and the diff between the two commits on the Git host. */
function changesBetween(
  installed: InstalledQuark,
  next: SourceManifest,
  source: GitQuarkSource,
): UpdateDiff {
  const before = installed.manifest;
  const missingFrom = (a: { id: string; title: string }[] = [], b: { id: string }[] = []) =>
    a
      .filter((item) => !b.some((other) => other.id === item.id))
      .map(({ id, title }) => ({ id, title }));
  const from = installed.source;
  const diff =
    from?.kind === "git" && from.url === source.url && from.commit !== source.commit
      ? remoteLinks(source.url)?.diff(from.commit, source.commit)
      : undefined;
  return {
    version: { from: before.version, to: next.version },
    permissionsAdded: missingFrom(next.permissions, before.permissions),
    permissionsRemoved: missingFrom(before.permissions, next.permissions),
    ...(diff ? { diff } : {}),
  };
}
