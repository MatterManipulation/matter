import * as Result from "effect/Result";
import * as Atom from "effect/reactivity/Atom";
import * as Stream from "effect/Stream";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import type {
  PaletteChange,
  PaletteIndex,
  PaletteTarget as PublishedTarget,
} from "../../sdk/palette.ts";
import { heard, latest } from "../shell/main.ts";
import { quarksOfAtom } from "../shell/matter-state.ts";
import { connectionsAtom, matterOn } from "../shell/registry.tsx";
import { type PaletteAction, type PaletteEntry, quarkName, standing } from "./entries.ts";

type Said = { all: readonly PaletteIndex[] } | { change: PaletteChange };
type Indexes = ReadonlyMap<string, PaletteIndex>;
const NO_INDEXES: readonly PaletteIndex[] = [];
/** The quarks' changes that may wait unread at once, at any time: the page
 * reads them as they come, so more is a bug, which the page says with Reload
 * (`latest`). */
const CHANGES_WAITING = 1024;

const after = (indexes: Indexes, said: Said): Indexes => {
  if ("all" in said) return new Map(said.all.map((index) => [index.quark, index]));
  const next = new Map(indexes);
  if ("gone" in said.change) next.delete(said.change.quark);
  else next.set(said.change.quark, said.change);
  return next;
};

/** A computer's published indexes: every quark's as its Matter has them,
 * then each quark's change since the page began listening (`heard`), a
 * removal included. A refused read leaves them as they stand; a computer the
 * page holds no connection to publishes none. */
export const publishedPaletteAtom = Atom.family((computer: string) =>
  latest((get): Stream.Stream<readonly PaletteIndex[]> => {
    const palette = matterOn(get, computer)?.palette;
    if (!palette) return Stream.make(NO_INDEXES);
    return heard<Said>(
      {
        snapshot: () => palette.snapshot().then((all) => ({ all })),
        subscribe: (listener) => palette.subscribe((change) => listener({ change })),
      },
      CHANGES_WAITING,
    ).pipe(
      Stream.scan(
        (): Indexes => new Map(),
        (indexes, said) => (Result.isSuccess(said) ? after(indexes, said.success) : indexes),
      ),
      Stream.map((indexes) => [...indexes.values()]),
    );
  }, NO_INDEXES),
);

/** Every computer's published indexes the page holds, with the computer, its
 * quarks and what names it (`PublishedOn`): the page's own first. */
export const everyPaletteAtom = Atom.readable((get) => {
  const { all } = get(connectionsAtom);
  return all.map(({ computer }) => ({
    computer,
    on: { computer: computer.id, name: all.length > 1 ? computer.name : undefined },
    indexes: get(publishedPaletteAtom(computer.id)),
    quarks: get(quarksOfAtom(computer.id)),
  }));
});

/** What a published target does from the palette: a place opens in a
 * window; an operation runs in main by the entry's ID and its index's
 * generation, never by what the page says it does. */
function targetOf(
  computer: string,
  index: PaletteIndex,
  target: PublishedTarget,
  entry: string,
  action?: string,
): PaletteAction["target"] {
  return target.kind === "place"
    ? {
        kind: "place",
        quark: index.quark,
        view: target.view,
        params: target.params ?? {},
        computer,
      }
    : {
        kind: "operation",
        computer,
        run: {
          quark: index.quark,
          generation: index.generation,
          entry,
          ...(action ? { action } : {}),
        },
      };
}

/** The computer a quark's published entries are of: its ID, and its name
 * while the palette holds several computers' (none with one). */
export interface PublishedOn {
  readonly computer: string;
  readonly name: string | undefined;
}

/** A quark's name, its computer after it while there are several. */
const nameOn = (quark: QuarkDescriptor, on: PublishedOn) =>
  on.name ? `${quarkName(quark)} · ${on.name}` : quarkName(quark);

/**
 * One computer's quarks' published entries as the palette lists them: an
 * item (its target a place) under Items, an action (an operation) under
 * Actions, each with its quark's icon and what tells it apart, opened or run
 * on that computer. While its quark doesn't run, an entry is dimmed with
 * why, and Enter opens the quark's settings, where it is turned on, instead.
 */
export function publishedEntries(
  indexes: readonly PaletteIndex[],
  quarks: readonly QuarkDescriptor[],
  on: PublishedOn,
): PaletteEntry[] {
  return indexes.flatMap((index) => {
    const quark = quarks.find((each) => each.manifest.id === index.quark);
    if (!quark) return [];
    const name = nameOn(quark, on);
    const why = standing(quark);
    return index.entries.map((entry): PaletteEntry => {
      const own: PaletteAction = {
        id: "",
        title: entry.target.kind === "place" ? "Open" : "Run",
        target: targetOf(on.computer, index, entry.target, entry.id),
      };
      const more = (entry.actions ?? []).map(
        (action): PaletteAction => ({
          id: action.id,
          title: action.title,
          target: targetOf(on.computer, index, action.target, entry.id, action.id),
        }),
      );
      return {
        id: `${on.computer}\n${index.quark}\n${entry.id}`,
        section: entry.target.kind === "operation" ? "actions" : "items",
        title: entry.title,
        kind: entry.kind,
        ...(entry.detail ? { detail: entry.detail } : {}),
        owner: name,
        quark: index.quark,
        ...(entry.keywords ? { keywords: entry.keywords } : {}),
        ...(why
          ? {
              unavailable: why,
              actions: [
                {
                  id: "settings",
                  title: `Open ${quarkName(quark)}'s settings`,
                  // At the quark's own computer, on its page.
                  target: {
                    kind: "settings",
                    target: { quark: index.quark },
                    on: { computer: on.computer },
                  },
                },
              ],
            }
          : { actions: [own, ...more] }),
      };
    });
  });
}

/** A quark's own full search, for what its index leaves out: the place it
 * opens with what was typed. */
export interface QuarkSearch {
  /** The computer whose quark it searches. */
  computer: string;
  quark: string;
  owner: string;
  view: string;
  param: string;
}

/** The searches the quarks that run offer, each named by its quark. */
export function quarkSearches(
  indexes: readonly PaletteIndex[],
  quarks: readonly QuarkDescriptor[],
  on: PublishedOn,
): QuarkSearch[] {
  return indexes.flatMap((index) => {
    const quark = quarks.find((each) => each.manifest.id === index.quark);
    if (!quark || !index.search || standing(quark)) return [];
    return [
      { computer: on.computer, quark: index.quark, owner: nameOn(quark, on), ...index.search },
    ];
  });
}

/** The row that searches a quark for `query`, at the end of Items. */
export const searchEntry = (search: QuarkSearch, query: string): PaletteEntry => ({
  id: `search\n${search.computer}\n${search.quark}`,
  section: "items",
  title: `Search ${search.owner} for “${query.trim()}”`,
  kind: "Search",
  quark: search.quark,
  actions: [
    {
      id: "",
      title: "Search",
      target: {
        kind: "place",
        quark: search.quark,
        view: search.view,
        params: { [search.param]: query.trim() },
        computer: search.computer,
      },
    },
  ],
});
