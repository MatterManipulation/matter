import type { QuarkDescriptor } from "../sdk/contracts.ts";

type Installed = Pick<
  QuarkDescriptor,
  "installation" | "manifest" | "source" | "revision" | "rebuild" | "error"
>;

/** A quark that comes with Matter, as its computer's Matter brought it to
 * the package it ships: a start installs that package wherever the one
 * installed differs (`installPreinstalledQuarks`), so a copy that isn't
 * current is one whose update failed or that waits to be built again. */
const current = (quark: Installed) => !quark.error && !quark.rebuild;

/**
 * Whether two installations of a quark run the same code, so a window or a
 * row drawn by one's code may read the other: the same installation always;
 * from Git, the same quark at the same address, folder inside it, commit and
 * tree, so two quarks of one commit are two; from a folder, never, since its
 * files change under it. A quark that comes with Matter is the same where
 * both copies are current and their packages hash the same (`revision`, the
 * package's own hash): two computers connect only at the same Matter, whose
 * packages are the same unless one computer's copy is stale.
 */
export function sameSource(a: Installed, b: Installed): boolean {
  if (a.installation === b.installation) return true;
  if (a.manifest.id !== b.manifest.id) return false;
  const [one, other] = [a.source, b.source];
  if (one.kind === "matter" && other.kind === "matter")
    return current(a) && current(b) && a.revision === b.revision;
  return (
    one.kind === "git" &&
    other.kind === "git" &&
    one.url === other.url &&
    (one.path ?? "") === (other.path ?? "") &&
    one.commit === other.commit &&
    one.tree === other.tree
  );
}
