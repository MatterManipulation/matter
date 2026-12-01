import * as Schema from "effect/Schema";
import {
  type Appearance,
  type AppearanceSnapshot,
  DEFAULT_APPEARANCE,
  PALETTE_KEYS,
  parsePalette,
  type ThemeRecord,
  type Themes,
  themeName,
} from "../sdk/appearance.ts";
import { appearanceSchema } from "../sdk/appearance-schema.ts";
import { IPC_FAILURE, type IpcFailure } from "../sdk/ipc-failure.ts";
import type { ViewPreferences, ViewPreferencesSnapshot } from "../sdk/preferences.ts";
import { sparsePreferences } from "../sdk/preferences.ts";
import { viewPreferencesSchema } from "../sdk/preferences-schema.ts";
import { problemText } from "../sdk/problems.ts";

// The look and the view's preferences of a device with no computer of its own
// (a phone), in the page's storage beside its windows and drafts. Each is one
// record of a fixed shape, parsed by its schema as it is read and before it is
// written: the look holds one theme, whose words are bounded, and the view's
// preferences are bounded by their own schema, so neither grows with use.

/** The storage a phone's page keeps them in: its web view's. */
export type PageStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const LOOK_KEY = "matter:look:v1";
const VIEW_KEY = "matter:view-preferences:v1";

/** A theme's words as a phone keeps them: never more than a name. */
const WORDS = Schema.String.check(Schema.isBetweenCodePoints(1, 256));
const HEX = Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/));
const themeSchema = Schema.Struct({
  id: WORDS,
  name: WORDS,
  source: Schema.Literals(["built-in", "quark"]),
  quark: Schema.optional(Schema.Struct({ id: WORDS, title: WORDS })),
  palette: Schema.Struct({
    mode: Schema.Literals(["dark", "light"]),
    ...Object.fromEntries(PALETTE_KEYS.map((key) => [key, HEX])),
  } as { mode: Schema.Literals<readonly ["dark", "light"]> } & Record<
    (typeof PALETTE_KEYS)[number],
    typeof HEX
  >),
});
/** The look and the theme it is painted with, so it paints with no computer. */
const lookSchema = Schema.Struct({
  appearance: appearanceSchema,
  theme: themeSchema,
  other: Schema.optional(themeSchema),
});

/** What a phone keeps of its look: the person's choices and the chosen
 * theme, palette and all, with the other mode's last (`otherTheme`), so
 * turning back to it paints with every computer away. */
export interface KeptLook {
  readonly appearance: Appearance;
  readonly theme: ThemeRecord;
  readonly other?: ThemeRecord;
}

/** A key the start writes and removes, to learn whether the storage keeps anything. */
const PROBE = "matter:kept-probe";

/** Storage held in memory, for a page whose web view keeps none: it lasts
 * until the page closes. */
function heldStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, String(value)),
  };
}

/** What a phone says once when its page can keep nothing. */
const NOTHING_KEPT: IpcFailure = {
  [IPC_FAILURE]: true,
  code: "PHONE_STORAGE_UNAVAILABLE",
  message: "This phone can't keep Matter's windows, drafts or look",
  guidance:
    "They last until Matter closes. Check that the phone has free space, then open Matter again.",
};

/**
 * The page's storage on a phone, whatever its web view does: its own when it
 * can be had and keeps what is written, else storage held in memory, put in
 * its place on `page` so every reader of the page's storage (its windows,
 * drafts, look) goes on with it, with what to say once (`unkept`). The page
 * then starts all the same.
 */
export function pageStorageOf(page: { localStorage: Storage }): {
  storage: Storage;
  unkept: IpcFailure | null;
} {
  try {
    const own = page.localStorage;
    own.setItem(PROBE, "1");
    if (own.getItem(PROBE) !== "1") throw new Error("the storage kept nothing");
    own.removeItem(PROBE);
    return { storage: own, unkept: null };
  } catch (cause) {
    logged(PROBE, cause);
    const held = heldStorage();
    Object.defineProperty(page, "localStorage", { value: held, configurable: true });
    return { storage: held, unkept: NOTHING_KEPT };
  }
}

/** One record as the page's storage holds it. */
type Read<T> =
  | { readonly kind: "none" }
  | { readonly kind: "kept"; readonly value: T }
  | { readonly kind: "unreadable"; readonly problem: IpcFailure };

/** Why the page's storage didn't give a record back or take it, for the
 * page's log: the person reads what to do. */
const logged = (key: string, cause: unknown) =>
  console.error(`Matter's page storage, ${key}:`, problemText(cause));

const unreadable = (what: string): IpcFailure => ({
  [IPC_FAILURE]: true,
  code: "PHONE_STORAGE_UNREADABLE",
  message: `This phone can't read ${what}.`,
});
const notKept = (what: string): IpcFailure => ({
  [IPC_FAILURE]: true,
  code: "PHONE_STORAGE_WRITE_FAILED",
  message: `This phone couldn't keep ${what}.`,
  guidance: "Check that the phone has free space, then try again.",
});

function readRecord<T>(
  storage: PageStorage,
  key: string,
  decode: (raw: unknown) => T,
  what: string,
): Read<T> {
  try {
    const text = storage.getItem(key);
    if (text === null) return { kind: "none" };
    return { kind: "kept", value: decode(JSON.parse(text)) };
  } catch (cause) {
    logged(key, cause);
    return { kind: "unreadable", problem: unreadable(what) };
  }
}

function writeRecord<T>(
  storage: PageStorage,
  key: string,
  encode: (value: T) => unknown,
  value: T,
  what: string,
): void {
  try {
    storage.setItem(key, JSON.stringify(encode(value)));
  } catch (cause) {
    logged(key, cause);
    throw notKept(what);
  }
}

/** Matter's own themes, which come with the page: each folder of
 * `src/themes`, read as the build bundled it. */
const OWN_THEMES = Object.entries(
  import.meta.glob<string>("../themes/*/colors.toml", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
)
  .map(([path, text]): ThemeRecord => {
    const id = path.split("/").at(-2) ?? path;
    return { id, name: themeName(id), source: "built-in", palette: parsePalette(text) };
  })
  .sort((a, b) => a.id.localeCompare(b.id));

/** A phone's look before it keeps one, and what it starts from: Matter's own,
 * on no background, which is a quark's code, so a computer's; the stage is
 * then the theme's own colour. */
const PHONE_APPEARANCE: Appearance = { ...DEFAULT_APPEARANCE, backdrop: null };

/** Matter's own themes and the one kept, which paints with every computer
 * away; offered first in Appearance, the connected computers' quarks' after. */
const themesOf = (kept: ThemeRecord | undefined, other?: ThemeRecord): Themes => {
  const ours = [kept, other].filter((theme) => theme !== undefined);
  const own = OWN_THEMES.filter((theme) => !ours.some((each) => each.id === theme.id));
  const [first, ...rest] = [...ours, ...own];
  if (!first) throw new Error("Matter's page came with no theme");
  return [first, ...rest];
};

/** The parts of a computer's look a phone copies at its first pairing: the
 * theme (with its palette), the face, density, shape, the mark and the
 * background, which its computers' quarks draw. The glass stays the phone's. */
export const copiedLook = (from: Appearance, theme: ThemeRecord): KeptLook => ({
  appearance: {
    ...PHONE_APPEARANCE,
    theme: theme.id,
    font: from.font,
    density: from.density,
    shape: from.shape,
    mark: from.mark,
    backdrop: from.backdrop,
  },
  theme,
});

/** The phone's look, kept in `storage`: as `DeviceLook`'s `palette` kind says. */
export function keptLook(storage: PageStorage) {
  const what = "the look you chose";
  const read = readRecord(storage, LOOK_KEY, Schema.decodeUnknownSync(lookSchema), what);
  const snapshotOf = (look: KeptLook | undefined, notices: readonly string[]) => ({
    appearance: look?.appearance ?? PHONE_APPEARANCE,
    themes: themesOf(look?.theme, look?.other),
    notices,
  });
  let snapshot: AppearanceSnapshot = snapshotOf(
    read.kind === "kept" ? read.value : undefined,
    read.kind === "unreadable"
      ? [`${read.problem.message} Matter's own shows until you choose one here.`]
      : [],
  );
  /** Whether a look is kept, or one that can't be read: either way, no copy goes over it. */
  let held = read.kind !== "none";
  const listeners = new Set<(snapshot: AppearanceSnapshot) => void>();
  const keep = (look: KeptLook) => {
    writeRecord(storage, LOOK_KEY, Schema.encodeUnknownSync(lookSchema), look, what);
    held = true;
    snapshot = snapshotOf(look, []);
    for (const listener of listeners) listener(snapshot);
  };
  return {
    keeps: "palette" as const,
    get snapshot() {
      return snapshot;
    },
    save: async (appearance: Appearance, theme: ThemeRecord, other: ThemeRecord | undefined) =>
      keep({ appearance, theme, ...(other ? { other } : {}) }),
    adopt: async (from: Appearance, theme: ThemeRecord) => {
      if (!held) keep(copiedLook(from, theme));
    },
    onChange: (listener: (snapshot: AppearanceSnapshot) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** The phone's view preferences, kept in `storage`, as main keeps a
 * computer's: sparse, refused while they can't be read, and written anew
 * only by Restore defaults. */
export function keptView(storage: PageStorage) {
  const what = "your chat and view settings";
  const read = readRecord(storage, VIEW_KEY, Schema.decodeUnknownSync(viewPreferencesSchema), what);
  let snapshot: ViewPreferencesSnapshot =
    read.kind === "unreadable"
      ? { ok: false, problem: { message: read.problem.message } }
      : { ok: true, preferences: read.kind === "kept" ? read.value : {} };
  const listeners = new Set<(snapshot: ViewPreferencesSnapshot) => void>();
  const told = (next: ViewPreferencesSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener(next);
    return next;
  };
  return {
    get snapshot() {
      return snapshot;
    },
    save: async (chosen: ViewPreferences) => {
      if (!snapshot.ok) throw unreadable(what);
      const preferences = sparsePreferences(chosen);
      writeRecord(
        storage,
        VIEW_KEY,
        Schema.encodeUnknownSync(viewPreferencesSchema),
        preferences,
        what,
      );
      told({ ok: true, preferences });
    },
    restoreDefaults: async (): Promise<ViewPreferencesSnapshot> => {
      try {
        storage.removeItem(VIEW_KEY);
      } catch (cause) {
        logged(VIEW_KEY, cause);
        throw notKept(what);
      }
      return told({ ok: true, preferences: {} });
    },
    onChange: (listener: (snapshot: ViewPreferencesSnapshot) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
