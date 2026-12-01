/** Matter marks every element a quark's UI draws in (its windows' views, its
 * settings pages, its Controller, a dialog it opens) with the quark's ID, and
 * the build scopes the quark's CSS to that mark, so its styles reach nothing
 * of Matter's or another quark's. */
export const scopeMark = (quark: string) => ({ "data-quark": quark }) as const;
/** What `scopeMark` marks, as a selector. */
export const scopeSelector = (quark: string) => `[data-quark="${quark}"]`;
