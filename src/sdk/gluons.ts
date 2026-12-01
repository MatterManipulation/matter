import type { QuarkDescriptor } from "./contracts.ts";

import type { Problem } from "./problems.ts";

import { quarkStanding } from "./quark-standing.ts";

export const GLUON_LIMITS = {
  /** An item's ID, as its owner makes it. */
  id: 512,
  /** A title, as its owner gives it and a holder keeps it. */
  title: 200,
  /** The owner's one status line. */
  status: 200,
  /** What a search looks for. */
  query: 200,
  /** The references one page of a search holds: with each field's cap, a
   * page is at most about 40 KB of JSON. */
  page: 50,
  /** The gluons Matter's page watches at once. */
  watches: 1_024,
  /** The gluons one message, or one tool's answer, carries. */
  carried: 10,
} as const;

export type { GluonAddress } from "./gluons-schema.ts";

import type { GluonAddress } from "./gluons-schema.ts";

/** One key per gluon, for maps of them: never parsed back. */
export const gluonKey = ({ quark, kind, id }: GluonAddress) =>
  JSON.stringify([quark.installation, quark.id, kind, id]);

export type GluonRef = typeof import("./gluons-schema.ts").gluonRefSchema.Type;

/** One gluon as an agent reads it: a pointer to follow with its quark's
 * tools, which take its ID, naming the quark by its ID, never by the title
 * a reference carries, which a holder keeps. */
function gluonPointer({ quark, kind, id, title }: GluonRef): string {
  const article = /^[aeiou]/i.test(kind) ? "an" : "a";
  return `${JSON.stringify(title)}, ${article} ${kind} of quark ${quark.id} (id ${JSON.stringify(id)})`;
}

/** Gluons as an agent reads them, a pointer a line: what Matter adds to a
 * message, and what a holder puts in its agents' instructions. Each one
 * given is named: a holder bounds its own list. */
export function gluonLines(gluons: readonly GluonRef[]): string {
  return [
    "Gluons, live items of quarks: read each with its quark's tools.",
    ...gluons.map((gluon) => `- ${gluonPointer(gluon)}`),
  ].join("\n");
}

export type GluonItem = typeof import("./gluons-schema.ts").gluonItemSchema.Type;

/** A tool answer's `_meta` key naming its quark's own items Matter shows
 * under the call, each drawn live by that quark: what its handler attached
 * (`Call.attach({ gluon })`), at most `GLUON_LIMITS.carried`. Matter writes
 * it; the agent reads the answer unchanged. */
export const GLUONS_META = "matter/gluons";

export type { GluonDescription } from "./gluons-schema.ts";

import type { GluonDescription } from "./gluons-schema.ts";

export type { GluonSearch } from "./gluons-schema.ts";

/** One quark's answer to a search, its items stamped with whose they are;
 * `more` when it has more than it answered. */
export interface GluonPage {
  items: GluonRef[];
  more: boolean;
}

/** What a gluon's owner answers about it now: its description, gone, or why
 * it can't tell now (its upstream unreachable, a dependency down). */
export type GluonState =
  | { type: "described"; description: GluonDescription }
  | { type: "gone" }
  | { type: "failed"; problem: Problem };

/** The quarks a search of gluons reaches: of `quarks`, those offering
 * gluons that `asked` takes, each one on with why it can't answer now while
 * it doesn't run, and those off, which it only names. */
export function gluonSearchReach(
  quarks: readonly QuarkDescriptor[],
  asked: (quark: QuarkDescriptor) => boolean,
): { on: { quark: QuarkDescriptor; down?: string }[]; off: QuarkDescriptor[] } {
  const on: { quark: QuarkDescriptor; down?: string }[] = [];
  const off: QuarkDescriptor[] = [];
  for (const quark of quarks) {
    if (!quark.manifest.gluons || !asked(quark)) continue;
    const standing = quarkStanding(quark);
    if (standing.kind === "off") off.push(quark);
    else on.push({ quark, ...(standing.kind === "up" ? {} : { down: standing.text }) });
  }
  return { on, off };
}

/** What a search answers when a newer one of the same quark, from any
 * caller, replaced it: searches of one quark go one at a time. */
export const GLUON_SEARCH_SUPERSEDED = "GLUON_SEARCH_SUPERSEDED";

/** One page of a search, as Matter's page gets it, or why there is none. */
export type GluonSearchReply = { ok: true; page: GluonPage } | { ok: false; problem: Problem };

/** A gluon Matter's page watches, and its state now: null while its owner
 * hasn't answered, and once it stops, until it answers again. */
export interface GluonChange {
  gluon: GluonAddress;
  state: GluonState | null;
}
