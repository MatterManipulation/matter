import * as Schema from "effect/Schema";
import {
  EMPTY_AREA,
  quarkWindowId,
  type WindowArea,
  type WindowId,
} from "../contract/window-area.ts";
import { isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import { problemText } from "../sdk/errors.ts";
import { MATTER_WINDOWS, type MatterWindow, WINDOW_ARRANGEMENTS } from "../sdk/windows.ts";

const positive = Schema.Finite.check(Schema.isGreaterThan(0));
const ratio = Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThan(1));
const strings = Schema.Array(Schema.String);
const widths = Schema.Record(Schema.String, positive);
// Browser storage is scoped to this Matter home; its format has the same
// owner as the files in the home, and accepts only the current shape.
const KEY = "matter:ui:window-area:v1";
/** Each window's page in the hand, apart: a phone's pages come from more than
 * one computer, and an older Matter's refuses an area with a key it doesn't know. */
const PAGES_KEY = "matter:ui:window-pages:v1";
const pagesSchema = Schema.Record(Schema.String, Schema.Literals(["list", "item"]));
const formatSchema = Schema.Struct({
  open: strings,
  active: Schema.NullOr(Schema.String),
  recent: strings,
  minimized: strings,
  zoomed: Schema.NullOr(Schema.String),
  order: strings,
  quarks: Schema.Record(
    Schema.String,
    Schema.Struct({
      quarkId: Schema.String.check(Schema.isMinCodePoints(1)),
      number: Schema.Int.check(Schema.isGreaterThan(0)),
    }),
  ),
  geometry: Schema.Record(
    Schema.String,
    Schema.Struct({ x: Schema.Finite, y: Schema.Finite, width: positive, height: positive }),
  ),
  places: Schema.Record(
    Schema.String,
    Schema.Struct({ view: Schema.String, params: Schema.Unknown }),
  ),
  // Each quark window's computer, by the ID its home made.
  computers: Schema.Record(Schema.String, Schema.String.check(Schema.isMinCodePoints(1))),
  arrangement: Schema.Literals(WINDOW_ARRANGEMENTS),
  ratios: Schema.Struct({
    tiles: ratio,
    stack: ratio,
    columns: ratio,
    threeColumnsLeft: ratio,
    threeColumnsRight: ratio,
    gridColumns: ratio,
    gridLeft: ratio,
    gridRight: ratio,
  }),
  collapsed: strings,
  sidebarWidths: widths,
  endPanelCollapsed: Schema.Record(Schema.String, Schema.Boolean),
  endPanelWidths: widths,
  away: Schema.NullOr(strings),
  // Whether home showed, where home is the page's root.
  home: Schema.Boolean,
  mini: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      rect: Schema.optional(
        Schema.Struct({ x: Schema.Finite, y: Schema.Finite, width: positive, height: positive }),
      ),
    }),
  ),
});
type Format = typeof formatSchema.Type;

function definedEntries<T>(table: Readonly<Record<string, T | undefined>>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(table).flatMap(([id, value]) => (value === undefined ? [] : [[id, value]])),
  );
}

const toFormat = ({ pages: _pages, ...area }: WindowArea): Format => ({
  ...area,
  quarks: definedEntries(area.quarks),
  geometry: definedEntries(area.geometry),
  endPanelCollapsed: Object.fromEntries(area.endPanelCollapsed.map((id) => [id, true])),
});

/** The pages of `open`'s windows as saved: none, or none that reads, is each at its item. */
function savedPages(text: string | null, open: readonly string[]): WindowArea["pages"] {
  try {
    const pages = Schema.decodeUnknownSync(pagesSchema)(JSON.parse(text ?? "{}"));
    return Object.fromEntries(Object.entries(pages).filter(([id]) => open.includes(id)));
  } catch {
    return {};
  }
}

function fromFormat(value: Format): WindowArea {
  const known = new Map<string, WindowId>(
    (Object.keys(MATTER_WINDOWS) as MatterWindow[]).map((id) => [id, id]),
  );
  for (const [id, which] of Object.entries(value.quarks)) {
    const made = quarkWindowId(which);
    if (id !== made) throw new Error(`Window ${id} has another window's record.`);
    known.set(id, made);
  }
  const readId = (id: string): WindowId => {
    const found = known.get(id);
    if (!found) throw new Error(`Window ${id} has no identity record.`);
    return found;
  };
  const open = value.open.map(readId);
  for (const id of open)
    if (Object.hasOwn(value.quarks, id) && !Object.hasOwn(value.computers, id))
      throw new Error(`Window ${id} has no computer.`);
  const readOpen = (id: string): WindowId => {
    const found = readId(id);
    if (!open.includes(found)) throw new Error(`Window ${id} isn't open.`);
    return found;
  };
  return {
    ...value,
    pages: {},
    open,
    active: value.active === null ? null : readOpen(value.active),
    recent: value.recent.map(readOpen),
    minimized: value.minimized.map(readOpen),
    zoomed: value.zoomed === null ? null : readOpen(value.zoomed),
    order: value.order.map(readOpen),
    endPanelCollapsed: Object.entries(value.endPanelCollapsed)
      .filter(([, collapsed]) => collapsed)
      .map(([id]) => id),
    away: value.away ? value.away.map(readOpen) : null,
    mini: value.mini && { ...value.mini, id: readOpen(value.mini.id) },
  };
}

class WindowAreaUnreadable extends matterFailure<WindowAreaUnreadable>()("WINDOW_AREA_UNREADABLE", {
  fields: { report: Schema.String },
  message: "Matter couldn't restore your windows.",
}) {}
class WindowAreaWriteFailed extends matterFailure<WindowAreaWriteFailed>()(
  "WINDOW_AREA_WRITE_FAILED",
  {
    fields: { report: Schema.String },
    message: "Matter couldn't save your windows.",
    guidance: "Check there's free disk space, then try again.",
  },
) {}

const unreadable = (error: unknown) =>
  isCodedFailure(error) ? error : new WindowAreaUnreadable({ report: problemText(error) });

export function restoredArea(raw: unknown): WindowArea {
  try {
    return fromFormat(Schema.decodeUnknownSync(formatSchema)(raw, { onExcessProperty: "error" }));
  } catch (error) {
    throw unreadable(error);
  }
}

/** The window area this page saved, or `first` where it has saved none. */
export function savedArea(
  storage: Pick<Storage, "getItem"> = localStorage,
  first: WindowArea = EMPTY_AREA,
): WindowArea {
  try {
    const text = storage.getItem(KEY);
    if (text === null) return first;
    const area = restoredArea(JSON.parse(text));
    return { ...area, pages: savedPages(storage.getItem(PAGES_KEY), area.open) };
  } catch (error) {
    throw unreadable(error);
  }
}

export function saveArea(area: WindowArea, storage: Pick<Storage, "setItem"> = localStorage): void {
  try {
    storage.setItem(
      KEY,
      JSON.stringify(
        Schema.decodeUnknownSync(formatSchema)(toFormat(area), { onExcessProperty: "error" }),
      ),
    );
    // The end panel is shut as the page starts: its item shows.
    const pages = Object.entries(area.pages).map(([id, page]) => [
      id,
      page === "end" ? "item" : page,
    ]);
    storage.setItem(PAGES_KEY, JSON.stringify(Object.fromEntries(pages)));
  } catch (error) {
    throw new WindowAreaWriteFailed({ report: problemText(error) });
  }
}
