/** Where the build writes what it runs: inside the quark's folder (and
 * ignored by Git there), so those modules resolve the quark's own packages. */
export const SCRATCH = ".matter-build";
/** The prefix of a package being written beside its folder, before it replaces it;
 * the repository template's .gitignore names it too. */
export const STAGING = ".matter-staging-";
const GENERATED = new Set(["node_modules", "dist", SCRATCH, ".git"]);

/** A path part that tools make in a quark's folder, never its source: its
 * packages, builds, scratch and staging copies, and Git. Copies and watches of a quark's folder leave them out. */
export const isGenerated = (part: string) => GENERATED.has(part) || part.startsWith(STAGING);
