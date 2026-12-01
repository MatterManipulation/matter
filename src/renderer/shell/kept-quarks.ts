import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { manifestObject } from "../../sdk/build/manifest.ts";
import { windowStore } from "../../ui/conversation/window-store.ts";
import type { KeptQuark, PlacedQuark } from "../connections.ts";

// What the device keeps of each other computer's quarks, so the page draws its
// frame at once as it opens, before any computer answers: its tiles, and each
// window's frame with its name and icon over "Connecting to studio…". Only what
// the frame draws, as the package says it: no address its UI loads from (a
// renderer or a stylesheet is only ever what the computer said in this run),
// no source (where it came from, which may be a path of the person's), no text
// of the person's. In the page's storage beside its windows and drafts, one
// record per computer, dropped as that computer is removed or revokes this
// device.

const { id, title, window, views } = manifestObject.fields;
/** An ID or revision the page reads, never a page of words. */
const NAME = Schema.String.check(Schema.isBetweenCodePoints(1, 200));
/** One quark as kept: decoded strictly, each field as the frame reads it. */
const keptQuarkSchema = Schema.Struct({
  installation: NAME,
  revision: NAME,
  iconUrl: Schema.optional(Schema.String.check(Schema.isMaxCodePoints(2048))),
  manifest: Schema.Struct({ id, title, window, views }),
});
/** At most so many quarks a computer's record holds. */
const KEPT_QUARKS = 200;
const keptSchema = Schema.Struct({
  at: Schema.Number,
  quarks: Schema.Array(keptQuarkSchema).check(Schema.isMaxLength(KEPT_QUARKS)),
});
type Kept = typeof keptSchema.Type;

/** At most so many computers' records: the oldest kept goes first. */
const KEPT_COMPUTERS = 32;
/** At most so many bytes a computer's record takes: one larger isn't kept. */
const KEPT_BYTES = 64 * 1024;
const PREFIX = "matter:ui:quarks:v1:";
const store = windowStore(PREFIX, keptSchema, KEPT_COMPUTERS);
/** The page's storage, where it has one: none in a page that keeps nothing. */
const storage = () => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/** `quark` as the device keeps it: a tile and a window's frame, nothing more. */
const keptOf = (quark: PlacedQuark): Kept["quarks"][number] => ({
  installation: quark.installation,
  revision: quark.revision,
  ...(quark.iconUrl === undefined ? {} : { iconUrl: quark.iconUrl }),
  manifest: {
    id: quark.manifest.id,
    title: quark.manifest.title,
    ...(quark.manifest.window ? { window: quark.manifest.window } : {}),
    ...(quark.manifest.views ? { views: quark.manifest.views } : {}),
  },
});

/** A kept quark as the frame reads it, of `computer`. */
const framed = (computer: string, quark: Kept["quarks"][number]): KeptQuark => ({
  kept: true,
  computer,
  installation: quark.installation,
  revision: quark.revision,
  enabled: true,
  ...(quark.iconUrl === undefined ? {} : { iconUrl: quark.iconUrl }),
  manifest: quark.manifest,
});

const NONE: readonly KeptQuark[] = [];

/** `computer`'s record as kept, whole or not at all: one larger than
 * `KEPT_BYTES`, or that doesn't decode, is refused. */
function readKept(computer: string): Kept | undefined {
  const own = storage();
  try {
    const raw = own?.getItem(PREFIX + computer);
    if (raw === null || raw === undefined || raw.length > KEPT_BYTES) return undefined;
  } catch {
    return undefined;
  }
  return store.read(computer, own);
}

/** `computer`'s quarks as the device kept them, read as the page opens, and
 * again only as what is kept of it is dropped: none where nothing is kept. */
export const keptQuarksAtom = Atom.family((computer: string) =>
  Atom.keepAlive(
    Atom.make((): readonly KeptQuark[] => {
      const read = readKept(computer);
      return read ? read.quarks.map((quark) => framed(computer, quark)) : NONE;
    }),
  ),
);

/** Keeps `computer`'s quarks as its Matter says them now: those with a window
 * that are on, which the frame draws. A record over `KEPT_BYTES` isn't kept,
 * and what was kept goes with it. */
export function keepQuarks(computer: string, quarks: readonly PlacedQuark[]): void {
  const list = quarks
    .filter(
      (quark) =>
        quark.enabled && quark.rendererUrl !== undefined && quark.manifest.window !== undefined,
    )
    .slice(0, KEPT_QUARKS)
    .map(keptOf);
  const text = JSON.stringify(list);
  // A push that changed nothing of what is kept writes nothing.
  if (JSON.stringify(readKept(computer)?.quarks) === text) return;
  const own = storage();
  if (text.length > KEPT_BYTES) {
    try {
      store.remove(computer, own);
    } catch {
      // Storage that refuses even that keeps what it had.
    }
    return;
  }
  store.write(computer, { at: Date.now(), quarks: list }, own);
}

/** Drops what is kept of `computer`, from the storage and from this run's frame. */
export function dropKeptQuarks(computer: string, refresh: (computer: string) => void): void {
  try {
    store.remove(computer, storage());
  } catch {
    // Storage that refuses even that keeps what it had.
  }
  refresh(computer);
}

/** The computers anything is kept of. */
export function keptComputers(): readonly string[] {
  const own = storage();
  try {
    return own ? store.keys(own) : [];
  } catch {
    return [];
  }
}
