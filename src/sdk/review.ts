import type { QuarkReview } from "./desktop.ts";
import { OFFICIAL_MARKETPLACE, officialRepository } from "./marketplace.ts";

const isOfficialQuarkRepo = (url: string) => {
  const name = officialRepository(url);
  return (
    name !== undefined &&
    name === name.toLowerCase() &&
    name !== OFFICIAL_MARKETPLACE.repository &&
    name !== "matter"
  );
};

/** One fact of an install's review, or a link to its code where the Git host
 * has one. */
export interface ReviewRow {
  label: string;
  value: string;
  link?: string;
  /** What the person should see before anything else. */
  warn?: true;
}

const titles = (items: readonly { title: string }[]) => items.map((item) => item.title).join(", ");

/** What every install says first when it takes up the data a removed quark left. */
const keptRows = (kept: { id: string } | undefined, title: string): ReviewRow[] =>
  kept
    ? [{ label: "Data", value: `Uses the data an earlier ${title} left behind`, warn: true }]
    : [];

/** What a review shows the person, in order: the data it takes up, where the
 * quark is from, a link to the exact code it installs (or the changes to it)
 * where its host has one, its version, and what it may ask to do. The install
 * card and an agent's install request both show these; the request, which
 * can't open a link, leaves the link out. Either way the answer binds the
 * reviewed commit, which the link names. */
export function reviewRows(review: QuarkReview): ReviewRow[] {
  const { quark, source, changes } = review;
  const from = review.current?.source.kind === "git" ? review.current.source : undefined;
  const code =
    from && from.commit !== source.commit
      ? changes?.diff && { value: "See the changes", link: changes.diff }
      : source.link && { value: "See the code", link: source.link };
  const permissions = changes
    ? [
        ...(changes.permissionsAdded.length
          ? [{ label: "Allowed actions added", value: titles(changes.permissionsAdded) }]
          : []),
        ...(changes.permissionsRemoved.length
          ? [{ label: "Allowed actions removed", value: titles(changes.permissionsRemoved) }]
          : []),
      ]
    : review.permissions.length
      ? [{ label: "Allowed actions", value: titles(review.permissions) }]
      : [];
  const officialBranch =
    source.list === undefined && isOfficialQuarkRepo(source.url) ? source.ref : undefined;
  const fromOfficialMarketplace =
    from?.list?.url === OFFICIAL_MARKETPLACE.url && from.list.ref === undefined;
  const toOfficialMarketplace =
    source.list?.url === OFFICIAL_MARKETPLACE.url && source.list.ref === undefined;
  const fromOfficialBranch =
    from !== undefined && from.list === undefined && isOfficialQuarkRepo(from.url);
  const trackRow: ReviewRow | undefined = officialBranch
    ? {
        label: "Test branch",
        value: fromOfficialMarketplace
          ? `Switches from Matter's marketplace to ${officialBranch}`
          : officialBranch,
        warn: true,
      }
    : fromOfficialBranch && toOfficialMarketplace
      ? { label: "Source", value: "Switches back to Matter's marketplace" }
      : undefined;
  return [
    ...keptRows(review.kept, quark.title),
    ...(trackRow ? [trackRow] : []),
    ...(review.returning
      ? [
          {
            label: "Replaces",
            value: `Your version (${review.returning.version}). Its data is kept, and its allowed actions are switched off`,
            warn: true as const,
          },
        ]
      : []),
    { label: "From", value: source.url },
    ...(source.path ? [{ label: "Folder", value: source.path }] : []),
    ...(code ? [{ label: "Code", ...code }] : []),
    {
      label: "Version",
      value:
        changes && changes.version.from !== changes.version.to
          ? `${changes.version.from} → ${changes.version.to}`
          : quark.version,
    },
    ...permissions,
  ];
}

/** What an install from a folder shows the person when it asks: the data it
 * takes up, the folder, the version, and what the quark may ask to do. */
export function folderRows(
  folder: string,
  quark: { title: string; version: string; permissions?: readonly { title: string }[] },
  kept?: { id: string },
): ReviewRow[] {
  return [
    ...keptRows(kept, quark.title),
    { label: "From", value: folder },
    { label: "Version", value: quark.version },
    ...(quark.permissions?.length
      ? [{ label: "Allowed actions", value: titles(quark.permissions) }]
      : []),
  ];
}

/** What a first install's review says last: a quark is trusted code. An
 * update says nothing of it, as the quark is installed, and trusted, already. */
export const LIKE_ANY_APP = "It can do anything an app on your computer can.";

/** What removing a quark deletes besides the quark, which every removal says
 * before the person confirms: main's collection deletes each of them. */
export const REMOVAL_TAKES =
  "Removing it also deletes its saved passwords and keys, its allowed actions, its agents and their chats, and its notification setting.";
