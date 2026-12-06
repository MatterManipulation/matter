import type { Replaced } from "../installer/fetch.ts";
import type { PreparedFolder } from "../installer/folders.ts";
import type { PreparedInstall } from "../installer/reviews.ts";
import type { ConfirmationInput, ConfirmationRow } from "../sdk/confirmations.ts";
import { folderRows, LIKE_ANY_APP, type ReviewRow, reviewRows } from "../sdk/review.ts";

/** What an install asked from another computer says before the person accepts:
 * installing builds and runs its code on that named computer, not the asking one. */
const runsOn = (computer: string) => `Installing runs its code on ${computer}.`;

/** Destination and asking computer names for an install card raised through
 * `POST /computer/tool`: both authenticated by Matter, never from the request. */
export interface RemoteInstallAsk {
  readonly computer: string;
  readonly from: string;
}

/** The allowed actions the person's own version keeps on, each by its
 * title, whole: a card that warns is never cut (`.confirm-row[data-warn]`). */
const staysOn = (keeps: readonly { title: string }[]) =>
  keeps.length
    ? `${keeps.map(({ title }) => `“${title}”`).join(", ")}. Every other allowed action starts off`
    : "No allowed action: each starts off";

/** What an install asks the person: what installs, from where, the data a
 * removed quark left that it takes up, and the quark installed from
 * elsewhere it replaces. */
function installConfirmation(
  quark: { title: string; summary: string },
  rows: readonly ReviewRow[],
  verb: "Install" | "Update" | "Replace",
  replaces?: Replaced,
  remote?: RemoteInstallAsk,
): ConfirmationInput {
  const replacing: ConfirmationRow[] = replaces
    ? [
        {
          label: "Replaces",
          value: `${replaces.title}, which you installed from somewhere else`,
          warn: true,
        },
        ...(replaces.keeps
          ? [{ label: "Stays on", value: staysOn(replaces.keeps), warn: true }]
          : []),
      ]
    : [];
  const prefix = remote ? `Requested by an agent on ${remote.from}. ` : "";
  const warning = [
    ...(remote ? [runsOn(remote.computer)] : []),
    // Locally, an update's quark is installed, and trusted, already.
    ...(verb === "Update" ? [] : [LIKE_ANY_APP]),
  ].join(" ");
  return {
    title: remote ? `${verb} ${quark.title} on ${remote.computer}?` : `${verb} ${quark.title}?`,
    summary: warning ? `${prefix}${quark.summary} ${warning}` : `${prefix}${quark.summary}`,
    rows: [
      // What it replaces, and what of it stays on, before anything else.
      ...replacing,
      // A confirmation can't open a link, so the code's link stays on the install card.
      ...rows
        .filter((row) => !row.link)
        .map(({ label, value, warn }) => ({ label, value, ...(warn ? { warn } : {}) })),
    ],
    confirmLabel: verb,
  };
}

/** What the person is asked before a prepared install builds, if anything:
 * a Git source always, a folder when it came from another computer, replaces
 * a quark, or takes up the data a removed one left. `what` names it in a
 * refusal. */
export function installQuestion(
  prepared: PreparedFolder | PreparedInstall,
  { remote }: { remote?: RemoteInstallAsk } = {},
): { input: ConfirmationInput; what: string } | undefined {
  if ("review" in prepared) {
    const { review, replaces } = prepared;
    const base = reviewRows(review);
    const versionAt = base.findIndex((row) => row.label === "Version");
    const commitRow: ReviewRow = { label: "Commit", value: review.source.commit };
    const rows =
      versionAt === -1
        ? [...base, commitRow]
        : [...base.slice(0, versionAt), commitRow, ...base.slice(versionAt)];
    return {
      input: installConfirmation(
        review.quark,
        rows,
        replaces ? "Replace" : review.kind === "update" ? "Update" : "Install",
        replaces,
        remote,
      ),
      what: `installing ${review.quark.title}`,
    };
  }
  const { folder, quark, updating, replaces, kept } = prepared;
  if (!remote && !replaces && !kept) return undefined;
  return {
    input: installConfirmation(
      { title: quark.title, summary: quark.description },
      folderRows(folder, quark, kept),
      replaces ? "Replace" : updating ? "Update" : "Install",
      replaces,
      remote,
    ),
    what: replaces ? `replacing ${replaces.title}` : `installing ${quark.title}`,
  };
}
