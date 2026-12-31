import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { HomeFileUnreadable, QuarkDiskFull, Unsaved } from "../home/file.ts";
import type { InstalledQuark, InstallRefused } from "../home/registry.ts";
import { BUILD_FAILED } from "../sdk/build/build-failure.ts";
import { errorOf, recover } from "../sdk/build/effects.ts";
import {
  type Coded,
  type CodedFailure,
  isCodedFailure,
  type MatterFailure,
  matterFailure,
  matterFailureOf,
} from "../sdk/coded-error.ts";
import { failureOf, type Problem, problemAccount, problemText } from "../sdk/errors.ts";
import { type FileChanged, type FileError, fileCause } from "../sdk/files.ts";
import { declaredKit, KIT, kitAccount, kitChangesSince } from "../sdk/kit-version.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { tryPromiseToEnd } from "../settled-promise.ts";
import type { ProcessFailure } from "./git.ts";
import type { ReadFailure } from "./repositories.ts";

// The installer's failures, grouped by the step that raises them: each code
// and its words live here once, and each step's error channel names its group.

/** A build that failed: the person reads only that it doesn't build, and
 * can hand it to Matter's agent; how to fix it is the agent's guidance, and
 * what failed and what the tools said its report. */
export class QuarkBuildFailedError extends matterFailure<QuarkBuildFailedError>()(BUILD_FAILED[0], {
  fields: {
    report: Schema.String,
    /** The agent's next step, where the step that failed names one. */
    next: Schema.optionalKey(Schema.String),
    /** The tool ended on its own, unsuccessfully: the quark's own failure,
     * not a timeout, a cancel or a signal such as running out of memory. */
    exited: Schema.optionalKey(Schema.Boolean),
  },
  // Its next step is its guidance already, and how the tool ended is the
  // build's to read: an agent reads the report beside its words.
  unsent: ["next", "exited"],
  message: BUILD_FAILED[1],
  agentGuidance: ({ next }) => next,
}) {
  /** What failed (`what`), over what the tools said (`report`). */
  static of(
    what: string,
    {
      guidance,
      report,
      exited = false,
    }: { guidance?: string; report?: string; exited?: boolean } = {},
  ) {
    return new QuarkBuildFailedError({
      report: [what, report].filter(Boolean).join("\n\n"),
      ...(guidance ? { next: guidance } : {}),
      ...(exited ? { exited } : {}),
    });
  }
}

/** Where a source being built came from, which says how it comes up to
 * date for a newer kit: a folder, changed in place; the Git commit installed,
 * built again after a Matter update, by its marketplace's update, which the
 * person takes; a Git commit the person reviewed to install or update to,
 * which may be older than what its source offers by the time it builds, by a
 * newer version or its author. */
export type BuildOrigin =
  | { kind: "folder" }
  | { kind: "installed" }
  | { kind: "offered"; commit: string };

/** What an agent does about a source written for an older kit that doesn't
 * build, from where it came from. */
function bringingUpToDate(origin: BuildOrigin, fields: { kit?: string; version?: string }): string {
  // The person takes an update in Matter, where it is reviewed with them. An
  // agent's own install of the source would be a second way to it, which an
  // engine's approvals may refuse, and pinned to a commit it would stop the
  // quark's updates.
  const take = `tell the person to press Update, on the card at the top of Matter, in its window or in Settings → Quarks, where they review it; never install it yourself, nor pinned to a commit, which would stop its updates`;
  if (origin.kind === "folder")
    return `To bring it up to date, ${kitChangesSince(declaredKit(fields))}; once it builds, set "kit" to "${KIT}".`;
  if (origin.kind === "installed")
    return `It comes from Git, as a marketplace's quark does, so its update brings it up to date: when ${MATTER_TOOLS.quarks} shows its update, ${take}. With none, ${MATTER_TOOLS.marketplaces} says whether its marketplace can be read; if it can, it has no version for this Matter yet: tell them. Changing its source would make the quark theirs, which only they choose.`;
  const version = fields.version === undefined ? "" : `${fields.version}, `;
  return `This version (${version}commit ${origin.commit}) doesn't build for this Matter, so don't take it again. Its author has to bring it up to date. In the Marketplace, Reload checks for another commit; an installed quark's update appears in ${MATTER_TOOLS.quarks}, and then ${take}. Changing its source would make the quark the person's. Only if they ask for their own copy: write its source into the workshop with ${MATTER_TOOLS.quarkSource}, bring it up to date there (${kitChangesSince(declaredKit(fields))}), set "kit" to "${KIT}", and install that folder with ${MATTER_TOOLS.quarkInstallFolder}'s replace: true, which they accept. Its marketplace's updates are then no longer installed over their copy: ${MATTER_TOOLS.quarks} shows each as its upstreamUpdate, for you to bring in at their word (topic upstream of ${MATTER_TOOLS.quarkGuide}), and installing the author's version, as the Marketplace's Replace with the original does, replaces the copy.`;
}

/** A source written for an older kit than this Matter's that doesn't build:
 * the person reads that it needs its maker's update, or for their folder,
 * changes. An agent reads which kits, the build's own output (`report`), and
 * how it comes up to date (`bringingUpToDate`). */
export class QuarkNeedsUpdateError extends matterFailure<QuarkNeedsUpdateError>()(
  "QUARK_NEEDS_UPDATE",
  {
    fields: {
      /** Where the source came from (`BuildOrigin`), and its commit when it
       * was offered. */
      origin: Schema.Literals(["folder", "installed", "offered"]),
      commit: Schema.optionalKey(Schema.String),
      /** What its quark.json says of its kit and its version, where it does. */
      kit: Schema.optionalKey(Schema.String),
      version: Schema.optionalKey(Schema.String),
      report: Schema.optionalKey(Schema.String),
    },
    // A folder is the person's to change; a Git source waits for its author.
    message: ({ origin }) =>
      origin === "folder"
        ? "It was made for an older Matter and needs changes"
        : "Needs an update for this Matter",
    agentGuidance: ({ origin: kind, commit, ...fields }) => {
      const origin: BuildOrigin = kind === "offered" ? { kind, commit: commit ?? "" } : { kind };
      return `It doesn't build. ${kitAccount(fields)}, and this Matter's kit is ${KIT}. The report has what failed. ${bringingUpToDate(origin, fields)}`;
    },
  },
) {
  /** From the source's quark.json as it was read (`fields`). */
  static of(fields: unknown, report: string | undefined, origin: BuildOrigin) {
    const kit = declaredKit(fields);
    const version =
      fields &&
      typeof fields === "object" &&
      "version" in fields &&
      typeof fields.version === "string"
        ? fields.version
        : undefined;
    return new QuarkNeedsUpdateError({
      origin: origin.kind,
      ...(origin.kind === "offered" ? { commit: origin.commit } : {}),
      ...(kit === undefined ? {} : { kit }),
      ...(version === undefined ? {} : { version }),
      ...(report ? { report } : {}),
    });
  }
}

/** The person, or the agent's task, cancelled the install while it built. */
export class QuarkInstallCancelledError extends matterFailure<QuarkInstallCancelledError>()(
  "QUARK_INSTALL_CANCELLED",
  {
    message: "The install was cancelled; nothing was installed.",

    agentGuidance: "Ask the person before installing it again.",
  },
) {}

/** What the disk refused while Matter made or removed one of its own
 * folders (the workshop, a snapshot): the person reads its own words
 * (`reason`), and what it threw is the `cause`. */
export class DiskFailed extends matterFailure<DiskFailed>()("DISK_FAILED", {
  fields: { reason: Schema.String, cause: Schema.Defect() },
  unsent: ["reason"],
  message: "Matter couldn't finish changing its files.",
  agentGuidance: ({ reason }) => `${reason}`,
}) {}
export const diskFailed = (cause: unknown) => new DiskFailed({ reason: problemText(cause), cause });

/** Fails a step on files with `DiskFailed`. */
export const asDiskFailed = Effect.mapError((failure: FileError | FileChanged) =>
  diskFailed(fileCause(failure)),
);
/** Fails a step with `DiskFailed` however it failed, a defect included. */
export const allAsDiskFailed = recover((cause) => Effect.fail(diskFailed(errorOf(cause))));

/** One native disk step: its refusals as they are, anything else as
 * `DiskFailed`. Interruption waits for the step before a scope removes its files. */
export const onDisk = <A>(work: () => Promise<A>) =>
  tryPromiseToEnd({
    try: work,
    catch: (error): CodedFailure | DiskFailed =>
      isCodedFailure(error) ? error : diskFailed(error),
  });

/** A failure the kit's build wrote (`--failure`), raised as it was: its code
 * is the build's own, which only the build knows. */
export type CarriedFailure = MatterFailure;

/** Every way building a source fails. */
type BuildFailure =
  | QuarkBuildFailedError
  | QuarkNeedsUpdateError
  | QuarkInstallCancelledError
  | CarriedFailure
  | ProcessFailure
  /** A native disk step's refusal, as it came (`onDisk`). */
  | CodedFailure
  | DiskFailed;

/** The kit couldn't be prepared: builds fail with its failure. What went
 * wrong is its report; `next` is the agent's step where the cause names one. */
export class KitUnavailable extends matterFailure<KitUnavailable>()("KIT_UNAVAILABLE", {
  fields: { report: Schema.String, next: Schema.optionalKey(Schema.String) },
  unsent: ["next"],
  message: "Matter's tools for building quarks aren't ready",
  guidance: "Restart Matter, and reinstall it if this stays.",
  agentGuidance: ({ next }) => next,
}) {}

/** A source's quark.json, or its folder, refused as it is read. */
type SourceFailure = Coded<
  | "QUARK_MANIFEST_INVALID"
  | "NO_SUCH_FOLDER"
  | "QUARK_PLATFORM_UNSUPPORTED"
  | "QUARK_NEEDS_NEWER_MATTER"
  | "QUARK_NOT_SELF_CONTAINED"
  | "MARKETPLACE_PIN_MISMATCH"
  | "MARKETPLACE_UNLISTED"
  | "MARKETPLACE_MANIFEST_INVALID"
  | "MARKETPLACE_ENTRY_REFUSED"
  | "MARKETPLACE_ENTRY_NEWER"
  | "MARKETPLACE_NEEDS_NEWER_MATTER"
>;

/** Every way fetching a source to review or build fails. */
export type FetchFailure = ReadFailure | SourceFailure;

/** What an install is refused with before or after it builds: its quark's
 * ID held by something else than was asked, or the quark changed. */
type InstallRefusal = Coded<
  | "QUARK_CHANGED"
  | "QUARK_ID_TAKEN"
  | "QUARK_COMES_WITH_MATTER"
  | "QUARK_SOURCE_CHANGED"
  | "QUARK_SOURCE_IS_UPSTREAM"
  | "QUARK_SOURCE_IS_REVIEW"
  | "QUARK_PREINSTALLED"
  | "QUARK_NO_UPSTREAM_UPDATE"
  | "QUARK_NOT_INSTALLED"
  | "QUARK_NOT_FROM_GIT"
  | "FOLDER_NOT_EMPTY"
  | "QUARK_FOLDER_GONE"
>;

/** Every way an install fails, from its fetch to its store. */
export type InstallFailure =
  | InstallRefused
  | QuarkDiskFull
  | FetchFailure
  | BuildFailure
  | KitUnavailable
  | InstallRefusal
  | QuarkStartFailed
  | HomeFileUnreadable
  | Unsaved;

/** A link among a folder's source files, which refuses it (`QUARK_NOT_SELF_CONTAINED`). */
export const isNotSelfContained = (error: unknown): error is Coded<"QUARK_NOT_SELF_CONTAINED"> =>
  isCodedFailure(error) && error.code === "QUARK_NOT_SELF_CONTAINED";

/** How an agent changes a quark installed from another source. */
export const REPLACE_GUIDANCE =
  "To change that quark, install with replace: true, which Matter puts to the person; it keeps its data and keys. Its allowed actions start off, but the person's own version of a marketplace quark keeps those it still declares by the same title. For a new quark, give it another ID.";

/** Nothing of the review asked for is open now: `reviewed` is what was
 * open, a quark or the updates. */
export class NothingInstalled extends matterFailure<NothingInstalled>()("QUARK_CHANGED", {
  fields: { reviewed: Schema.Literals(["quark", "updates"]) },
  message: "Nothing was installed",
  guidance: ({ reviewed }) =>
    reviewed === "quark"
      ? "Open the quark again to install it."
      : "Open the updates again to install them.",
}) {}

/** The quark asked for is no longer installed from Git. */
export class NoLongerFromGit extends matterFailure<NoLongerFromGit>()("QUARK_CHANGED", {
  fields: { quark: Schema.String, title: Schema.optionalKey(Schema.String) },
  unsent: ["title"],
  message: ({ quark, title }) => `${title ?? quark} changed since you opened this`,
  guidance: "Check Settings → Quarks.",
  agentGuidance: ({ quark }) =>
    `${quark} is no longer installed from Git. Look at what is installed now.`,
}) {}

/** An ID installed from elsewhere, refused for the review's install: the
 * review's own record of why (`taken`), raised again in its words. */
export const takenFor = (taken: Problem) =>
  matterFailureOf({
    code: taken.code === "QUARK_COMES_WITH_MATTER" ? taken.code : "QUARK_ID_TAKEN",
    message: taken.message,
    ...(taken.guidance ? { guidance: taken.guidance } : {}),
    ...(taken.agentGuidance ? { agentGuidance: taken.agentGuidance } : {}),
    ...(taken.report ? { detail: { report: taken.report } } : {}),
  });

/** An agent's install of an ID installed from elsewhere, without `replace`:
 * `description` is the review's own sentence for why it is taken. */
class TakenWithoutReplace extends matterFailure<TakenWithoutReplace>()("QUARK_ID_TAKEN", {
  fields: { description: Schema.String },
  unsent: ["description"],
  message: ({ description }) => description,
  guidance: "Ask your agent to change the installed quark, or make a separate one.",
  agentGuidance: REPLACE_GUIDANCE,
}) {}
/** A review's refusal, with the agent's replacement step and original diagnosis. */
export const takenWithoutReplace = (taken: Problem) => {
  const failure = new TakenWithoutReplace({ description: taken.message });
  return matterFailureOf({
    ...failureOf(failure),
    code: failure.code,
    agentGuidance: `${failure.agentGuidance}\n${problemAccount(taken)}`,
  });
};

/** An agent's install of the original over the person's changed version. */
export class ChangedVersionInstalled extends matterFailure<ChangedVersionInstalled>()(
  "QUARK_ID_TAKEN",
  {
    fields: { title: Schema.String },
    unsent: ["title"],
    message: ({ title }) => `${title} is installed as the person's changed version`,
    guidance: "Ask your agent to change the installed quark, or make a separate one.",
    agentGuidance: REPLACE_GUIDANCE,
  },
) {}

export class FolderGone extends matterFailure<FolderGone>()("QUARK_FOLDER_GONE", {
  fields: { title: Schema.String, path: Schema.optionalKey(Schema.String), url: Schema.String },
  unsent: ["title"],
  message: ({ title }) => `${title} was taken out of its marketplace`,
  guidance: "It stays installed. Remove it if you don't want it.",
  agentGuidance: ({ path, url }) => `${path ?? "The quark"} is no longer in ${url}.`,
}) {}

export class NotInstalled extends matterFailure<NotInstalled>()("QUARK_NOT_INSTALLED", {
  fields: { quark: Schema.String },
  message: "That quark isn't installed.",
  guidance: "Choose an installed quark.",
  agentGuidance: ({ quark }) =>
    `Name one ${MATTER_TOOLS.quarks} lists, by its id.\nNo quark ${quark} is installed`,
}) {}

export class NotFromGit extends matterFailure<NotFromGit>()("QUARK_NOT_FROM_GIT", {
  fields: { title: Schema.String },
  unsent: ["title"],
  message: ({ title }) => `${title} isn't installed from a marketplace`,
  agentGuidance: `Its source is where ${MATTER_TOOLS.quarks}({ quark }) says it is installed from.`,
}) {}

export class FolderNotEmpty extends matterFailure<FolderNotEmpty>()("FOLDER_NOT_EMPTY", {
  fields: { folder: Schema.String },
  message: "The quark's working folder already holds files.",
  agentGuidance: ({ folder }) =>
    `The workshop already has a folder for this quark: work in it, or ask the person before you move it aside.\n${folder} isn't empty`,
  guidance: "Ask your agent to check the quark's files.",
}) {}

/** The folder a quark was installed from holds another quark now. */
export class SourceHoldsAnother extends matterFailure<SourceHoldsAnother>()(
  "QUARK_SOURCE_CHANGED",
  {
    fields: {
      folder: Schema.String,
      found: Schema.String,
      asked: Schema.String,
      title: Schema.String,
    },
    unsent: ["title"],
    message: "The source now holds a different quark.",
    guidance: "Ask your agent to check the quark's files.",
    agentGuidance: ({ folder, found, asked, title }) =>
      `Install ${title} again from where it is now.\n${folder} now holds ${found}, not ${asked}`,
  },
) {}
/** The commit a quark was installed at holds other files now. */
export class CommitHoldsOtherFiles extends matterFailure<CommitHoldsOtherFiles>()(
  "QUARK_SOURCE_CHANGED",
  {
    fields: { title: Schema.String },
    unsent: ["title"],
    message: ({ title }) => `${title}'s saved original doesn't match its installed files.`,
    guidance: "Ask your agent to check the quark's files.",
    agentGuidance: ({ title }) =>
      `Install it again from its marketplace.\n${title}'s commit holds other files than were installed`,
  },
) {}

export class Preinstalled extends matterFailure<Preinstalled>()("QUARK_PREINSTALLED", {
  fields: { title: Schema.String },
  unsent: ["title"],
  message: ({ title }) =>
    `${title} comes with Matter, which installs the package it ships as it starts`,
  guidance: "Restart Matter to install it again.",
}) {}

export class SourceIsUpstream extends matterFailure<SourceIsUpstream>()(
  "QUARK_SOURCE_IS_UPSTREAM",
  {
    message: "This folder is Matter's copy of a quark's original",
    agentGuidance: `Bring what the person agreed to from it into the quark's own folder (its source in ${MATTER_TOOLS.quarks}({ quark })), then install that folder.`,
  },
) {}

export class SourceIsReview extends matterFailure<SourceIsReview>()("QUARK_SOURCE_IS_REVIEW", {
  message: "This folder is a copy under review",
  guidance: "Install it from its marketplace.",
  agentGuidance: `Install it from its Git source: ${MATTER_TOOLS.quarkInstall} with its url, ref and path, which the person reviews.`,
}) {}

/** No update of a changed quark's original to bring in, as asked. */
export class NoUpstreamUpdate extends matterFailure<NoUpstreamUpdate>()(
  "QUARK_NO_UPSTREAM_UPDATE",
  {
    fields: { title: Schema.String },
    unsent: ["title"],
    message: ({ title }) => `${title} has no update of what it was changed from`,
    agentGuidance: `Only a changed quark whose original has an update has one; ${MATTER_TOOLS.quarks} shows it as upstreamUpdate.`,
  },
) {}
/** An update asked for from a folder that isn't a changed quark's own. */
export class UpstreamNeedsOwnFolder extends matterFailure<UpstreamNeedsOwnFolder>()(
  "QUARK_NO_UPSTREAM_UPDATE",
  {
    message: "Only a changed quark's own folder brings in an update",
    agentGuidance: `Pass upstream only with the folder ${MATTER_TOOLS.quarks}({ quark }) names as a changed quark's source.`,
  },
) {}

export class NotTheOfferedUpdate extends matterFailure<NotTheOfferedUpdate>()("QUARK_CHANGED", {
  message: "That isn't the update Matter offers now",
  agentGuidance: `Read ${MATTER_TOOLS.quarks} for its upstreamUpdate, bring that one in, and pass its commit.`,
}) {}

/** A build that waits for providers that are installed from a marketplace
 * and only wait for their own update for this Matter. `names` is how the
 * person knows them; `again`, whether Matter builds this one again itself. */
export class ProvidersBehind extends matterFailure<ProvidersBehind>()("PROVIDER_MISSING", {
  fields: {
    providers: Schema.Array(Schema.String),
    names: Schema.String,
    again: Schema.Boolean,
  },
  unsent: ["names", "again"],
  message: ({ names }) => `It waits for ${names} to be updated`,
  guidance: ({ names, again }) =>
    again
      ? `Update ${names}; Matter builds this one again then.`
      : `Update ${names}, then install this one again.`,
}) {}
/** A build that needs providers that aren't installed or aren't working. */
export class ProvidersMissing extends matterFailure<ProvidersMissing>()("PROVIDER_MISSING", {
  fields: { providers: Schema.Array(Schema.String), names: Schema.String },
  unsent: ["names"],
  message: ({ names, providers }) =>
    `It needs ${names}, which ${providers.length > 1 ? "aren't installed or aren't working" : "isn't installed or isn't working"}`,
  guidance: ({ names }) => `Install or update ${names} first, then this one again.`,
}) {}

/** A build that waits for `providers`, by their IDs, named as the person
 * knows them among `installed`: an installed provider by its title, one not
 * installed, whose title Matter doesn't know, as the quark of its ID.
 * Providers from a marketplace, installed, that only wait for their own
 * update for this Matter (QUARK_NEEDS_UPDATE from Git) are waited for. Only
 * a build `again`, of an installed quark, is tried once more by itself when
 * they run (`provided`); any other is installed again. */
export function providerMissing(
  providers: readonly string[],
  installed: readonly InstalledQuark[],
  again: boolean,
): ProvidersBehind | ProvidersMissing {
  const found = providers.map((id) => installed.find((quark) => quark.manifest.id === id));
  const names = providers
    .map((id, at) => found[at]?.manifest.title ?? `the ${id} quark`)
    .join(" and ");
  const behind = found.every(
    (quark) => quark?.source.kind === "git" && quark.rebuild?.failed?.code === "QUARK_NEEDS_UPDATE",
  );
  return behind
    ? new ProvidersBehind({ providers, names, again })
    : new ProvidersMissing({ providers, names });
}

/** A marketplace written in a later version of its format than this Matter
 * reads: its `marketplace.json`, or the official marketplace's listing. */
export class MarketplaceNeedsNewerMatter extends matterFailure<MarketplaceNeedsNewerMatter>()(
  "MARKETPLACE_NEEDS_NEWER_MATTER",
  {
    fields: { report: Schema.optionalKey(Schema.String) },
    message: "This marketplace needs a newer Matter",
    guidance: "It can be read once Matter is updated.",
  },
) {}

/** A list's entry in a shape a later Matter reads: one row of its own. */
export class EntryNeedsNewerMatter extends matterFailure<EntryNeedsNewerMatter>()(
  "MARKETPLACE_ENTRY_NEWER",
  {
    fields: { url: Schema.optionalKey(Schema.String) },
    message: "Needs a newer Matter",
    guidance: "It can be installed once Matter is updated.",
    agentGuidance: ({ url }) =>
      `${url ?? "This entry"} is listed in a shape this Matter can't read; a newer Matter reads it.`,
  },
) {}

/** Another spelling of one of Matter's own repositories: it would reach Git
 * and follow a branch, which an official quark never does. Refused, never
 * rewritten: the source stays as the person or agent gave it. */
export class OfficialSpelling extends matterFailure<OfficialSpelling>()(
  "MARKETPLACE_OFFICIAL_URL",
  {
    fields: { url: Schema.String, canonical: Schema.String },
    message: ({ canonical }) =>
      `Matter's own quarks come only from Matter's marketplace, at ${canonical}`,
    guidance: "Install it from Matter's marketplace, or use that address exactly.",
    agentGuidance: ({ url, canonical }) =>
      `${url} names one of Matter's own repositories, which installs only as Matter's marketplace pins it: use ${canonical} exactly, or install it from the Marketplace.`,
  },
) {}

/** An address Git would take as something else than a repository: refused
 * before any process starts. */
export class RemoteRefused extends matterFailure<RemoteRefused>()("GIT_URL_REFUSED", {
  fields: { url: Schema.String, reason: Schema.String },
  unsent: ["reason"],
  message: "Matter can't reach this address",
  agentGuidance: ({ url, reason }) => `${reason}: ${url}`,
}) {}

/** An installed quark from a marketplace list that its list no longer pins:
 * it stays as it is. Absent `list` means Matter's own marketplace; `unpinned`
 * means the list still names the repository as a plain address instead of a pin. */
export class QuarkUnlisted extends matterFailure<QuarkUnlisted>()("MARKETPLACE_UNLISTED", {
  fields: {
    title: Schema.String,
    list: Schema.optionalKey(Schema.String),
    unpinned: Schema.optionalKey(Schema.Literal(true)),
  },
  unsent: ["title", "unpinned"],
  message: ({ title, list, unpinned }) =>
    list === undefined
      ? `Matter's marketplace no longer lists ${title}`
      : unpinned
        ? `Its marketplace no longer pins ${title}`
        : `Its marketplace no longer lists ${title}`,
  guidance: ({ list, unpinned }) =>
    list === undefined
      ? "It keeps running, with no updates from Matter's marketplace."
      : unpinned
        ? "That marketplace now lists it as a plain address instead of a pinned version, so Matter won't update it from there."
        : "It keeps running, with no updates from that marketplace.",
  agentGuidance: ({ list, unpinned }) =>
    list === undefined
      ? undefined
      : unpinned
        ? `${list} now lists this quark as a plain address instead of a pin.`
        : `${list} no longer lists this quark.`,
}) {}

/** The third-party marketplace list repository itself could not be found. */
export class MarketplaceListNotFound extends matterFailure<MarketplaceListNotFound>()(
  "GIT_REPO_NOT_FOUND",
  {
    fields: { list: Schema.String, report: Schema.optionalKey(Schema.String) },
    message: "Its marketplace's list couldn't be found",
    guidance: "Check the marketplace list's address. The quark stays installed.",
    agentGuidance: ({ list }) =>
      `The marketplace list repository ${list} was not found. Quarks installed from it keep running with no updates until the list is back.`,
  },
) {}

/** A pinned entry whose commit doesn't hold the tree its pin names. */
export class EntryPinMismatch extends matterFailure<EntryPinMismatch>()(
  "MARKETPLACE_PIN_MISMATCH",
  {
    fields: { url: Schema.String, commit: Schema.String, tree: Schema.String },
    message: "The marketplace pins a version its repository doesn't hold",
    guidance: "Ask the marketplace's creator to fix its list.",
    agentGuidance: ({ url, commit, tree }) =>
      `${url} at ${commit} doesn't hold the tree ${tree} marketplace.json pins it to.`,
  },
) {}

/** A list's entry that isn't a repository Matter reads. */
export class EntryRefused extends matterFailure<EntryRefused>()("MARKETPLACE_ENTRY_REFUSED", {
  fields: { url: Schema.String, reason: Schema.String },
  unsent: ["reason"],
  message: "Matter can't read the repository the marketplace lists here",
  guidance: "Ask the marketplace's creator to fix its list.",
  agentGuidance: ({ url, reason }) => `${reason}: ${url} in marketplace.json's quarks.`,
}) {}

/** A marketplace list whose marketplace.json can't be read. */
export class MarketplaceManifestInvalid extends matterFailure<MarketplaceManifestInvalid>()(
  "MARKETPLACE_MANIFEST_INVALID",
  {
    fields: { url: Schema.String, problem: Schema.String },
    unsent: ["problem"],
    message: "The marketplace's list can't be read",
    guidance: "Ask the marketplace's creator to fix its list.",
    agentGuidance: ({ url, problem }) => `${url}'s marketplace.json couldn't be read: ${problem}`,
  },
) {}

/** An installed or updated quark whose process failed to start: `reason` and
 * `step` are the quark's own plain words for the person (`error`), and
 * `report` is what its process said (`detail`), for agents and logs. */
export class QuarkStartFailed extends matterFailure<QuarkStartFailed>()("QUARK_START_FAILED", {
  fields: {
    title: Schema.String,
    reason: Schema.optionalKey(Schema.String),
    step: Schema.optionalKey(Schema.String),
    report: Schema.optionalKey(Schema.String),
  },
  unsent: ["title", "reason", "step"],
  message: ({ title, reason }) =>
    reason
      ? `${title} installed, but didn't start: ${reason}`
      : `${title} installed, but didn't start.`,
  guidance: ({ step }) => step,
  agentGuidance: ({ step }) => step ?? "Fix the error, then install it again from the same source.",
}) {}

/** `QuarkStartFailed` from the host's failed or unavailable descriptor: keeps
 * the quark's own plain lines (`error`) for the person and its process detail
 * (`detail`) in `report` for agents and logs. */
export function quarkStartFailed(
  title: string,
  descriptor: { readonly error?: string | undefined; readonly detail?: string | undefined },
): QuarkStartFailed {
  const own =
    descriptor.error && descriptor.error !== "It couldn't start" ? descriptor.error : undefined;
  const [first, ...rest] = own ? own.split("\n") : [];
  const reason = first || undefined;
  const step = rest.length ? rest.join(" ") : undefined;
  return new QuarkStartFailed({
    title,
    ...(reason ? { reason } : {}),
    ...(step ? { step } : {}),
    ...(descriptor.detail ? { report: descriptor.detail } : {}),
  });
}
