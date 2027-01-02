import * as Schema from "effect/Schema";
import { matterFailure } from "./coded-error.ts";
import type { Problem } from "./errors.ts";
import type { JsonValue } from "./json.ts";
import { isJsonValue } from "./json.ts";

/** How much one quark's palette index holds: a bounded, replaced-whole
 * snapshot Matter searches in memory, never contents. */
export const PALETTE_LIMITS = {
  entries: 500,
  /** The whole index as JSON. */
  bytes: 256 * 1024,
  /** The actions one entry offers beside its own (Tab or → shows them). */
  actionsPerEntry: 8,
  idChars: 128,
  titleChars: 120,
  /** Other words an entry is found by, beside its title and kind. */
  keywords: 8,
  keywordChars: 40,
  kindChars: 40,
  detailChars: 160,
} as const;

class PaletteIndexInvalid extends matterFailure<PaletteIndexInvalid>()("INVALID_INPUT", {
  message: "The palette index doesn't fit.",
  guidance:
    "Give each entry and action its own ID and target, and at most eight actions per entry.",
}) {}

const text = (max: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(max));
const idSchema = text(PALETTE_LIMITS.idChars);
const line = (max: number) =>
  text(max).check(Schema.makeFilter((value) => value === value.trim() && !/[\r\n]/.test(value)));
const json = Schema.declare<JsonValue>(isJsonValue, { toCodecJson: () => undefined });
const ownIds = (items: readonly { id: string }[]) =>
  new Set(items.map(({ id }) => id)).size === items.length;
/** One place in the quark's window, as `Palette.open` gives it. */
export const placeTargetSchema = Schema.Struct({
  kind: Schema.Literal("place"),
  view: text(64),
  params: Schema.optionalKey(json),
});
const paletteTargetSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("method"),
    service: text(64),
    member: text(64),
    input: Schema.optionalKey(json),
  }),
  placeTargetSchema,
  Schema.Struct({
    kind: Schema.Literal("operation"),
    operation: text(64),
    input: Schema.optionalKey(json),
  }),
]);
export type PaletteTarget = typeof paletteTargetSchema.Type;
const actionSchema = Schema.Struct({
  id: idSchema,
  title: line(PALETTE_LIMITS.titleChars),
  target: paletteTargetSchema,
});
const paletteEntrySchema = Schema.Struct({
  id: idSchema,
  title: line(PALETTE_LIMITS.titleChars),
  kind: line(PALETTE_LIMITS.kindChars),
  detail: Schema.optionalKey(line(PALETTE_LIMITS.detailChars)),
  keywords: Schema.optionalKey(
    Schema.Array(line(PALETTE_LIMITS.keywordChars)).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(PALETTE_LIMITS.keywords),
    ),
  ),
  target: paletteTargetSchema,
  actions: Schema.optionalKey(
    Schema.Array(actionSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(PALETTE_LIMITS.actionsPerEntry),
      Schema.makeFilter(ownIds),
    ),
  ),
});
export type PaletteEntry = typeof paletteEntrySchema.Type;
const paletteSearchSchema = Schema.Struct({ view: text(64), param: text(64) });
export type PaletteSearch = typeof paletteSearchSchema.Type;
export const palettePublishSchema = Schema.Struct({
  entries: Schema.Array(paletteEntrySchema).check(
    Schema.isMaxLength(PALETTE_LIMITS.entries),
    Schema.makeFilter(ownIds),
    Schema.makeFilter(
      (entries) => new TextEncoder().encode(JSON.stringify(entries)).length <= PALETTE_LIMITS.bytes,
    ),
  ),
  search: Schema.optionalKey(paletteSearchSchema),
});
const givenEntry = Schema.Struct({
  id: idSchema,
  title: Schema.String,
  kind: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  keywords: Schema.optionalKey(Schema.Array(Schema.String)),
  target: paletteTargetSchema,
  actions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ id: idSchema, title: Schema.String, target: paletteTargetSchema }),
    ).check(Schema.isMaxLength(PALETTE_LIMITS.actionsPerEntry), Schema.makeFilter(ownIds)),
  ),
});
function fitted(text: string, max: number): string {
  const chars = Array.from(text.replace(/[\p{Cc}\s]+/gu, " ").trim());
  return chars.length <= max
    ? chars.join("")
    : `${chars
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
}
/** Fit display text and keep the quark's order as priority; identity and targets never change. */
export function fitPalette(entries: unknown, search?: unknown): typeof palettePublishSchema.Type {
  try {
    const given = Schema.decodeUnknownSync(
      Schema.Array(givenEntry).check(Schema.makeFilter(ownIds)),
    )(entries, { onExcessProperty: "error" });
    const route =
      search === undefined
        ? undefined
        : Schema.decodeUnknownSync(paletteSearchSchema)(search, { onExcessProperty: "error" });
    const kept: PaletteEntry[] = [];
    for (const entry of given) {
      const title = fitted(entry.title, PALETTE_LIMITS.titleChars);
      const kind = fitted(entry.kind, PALETTE_LIMITS.kindChars);
      if (!title || !kind) continue;
      const detail = entry.detail && fitted(entry.detail, PALETTE_LIMITS.detailChars);
      const keywords = entry.keywords
        ?.map((word) => fitted(word, PALETTE_LIMITS.keywordChars))
        .filter(Boolean)
        .slice(0, PALETTE_LIMITS.keywords);
      const actions = entry.actions
        ?.map((action) => ({ ...action, title: fitted(action.title, PALETTE_LIMITS.titleChars) }))
        .filter((action) => action.title);
      kept.push({
        id: entry.id,
        title,
        kind,
        target: entry.target,
        ...(detail ? { detail } : {}),
        ...(keywords?.length ? { keywords } : {}),
        ...(actions?.length ? { actions } : {}),
      });
      if (kept.length === PALETTE_LIMITS.entries) break;
    }
    while (new TextEncoder().encode(JSON.stringify(kept)).length > PALETTE_LIMITS.bytes) kept.pop();
    return { entries: kept, ...(route ? { search: route } : {}) };
  } catch {
    throw new PaletteIndexInvalid();
  }
}

/** One quark's index as Matter's window reads it. Main stamps it: the
 * installation and package revision that published it, and a generation
 * that grows with each publish, which a run names so a stale one is refused.
 * The entries stay while the quark doesn't run, which the window
 * reads from the quark's status, until it is removed or replaced by another
 * revision. `search`: the quark's own full
 * search, for what the index leaves out. */
export interface PaletteIndex {
  quark: string;
  installation: string;
  revision: string;
  generation: number;
  entries: readonly PaletteEntry[];
  search?: PaletteSearch;
}
/** A change to one quark's index: the index whole, or its quark's gone. */
export type PaletteChange = PaletteIndex | { quark: string; gone: true };

/** One of an index's entries, or one of its actions, as the window asks to run it. */
export interface PaletteRun {
  quark: string;
  generation: number;
  entry: string;
  action?: string;
}
type PaletteRunResult = { ok: true } | { ok: false; problem: Problem };

/** The palette as Matter's window reads it. */
export interface PaletteBridge {
  /** Every quark's index now. */
  snapshot(): Promise<PaletteIndex[]>;
  /** Each quark's index as it changes. */
  subscribe(listener: (change: PaletteChange) => void): () => void;
  /** Runs an entry's operation, or one of its actions', with the input the
   * quark published: refused (`PALETTE_STALE`) once its index is another
   * generation, and through the operation's allowed action and
   * confirmation as any call is. A place target opens in the window instead. */
  run(run: PaletteRun): Promise<PaletteRunResult>;
}
