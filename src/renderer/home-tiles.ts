import type { Use } from "./palette/rank.ts";
import type { WindowArea } from "./window-area.ts";

/** Home's tiles in the hand: two rows of four. */
const HOME_TILES = 8;
/** With more quarks than fit, those beside Settings and "All". */
const USED_LAST = HOME_TILES - 2;

/** The quarks in the order the person used them, the last first: those whose
 * windows are open by when each was raised, then those picked in a search or on
 * a tile, as the palette remembers them (`quarkEntries`' IDs). */
export function usedQuarks(
  { recent, quarks }: Pick<WindowArea, "recent" | "quarks">,
  uses: ReadonlyMap<string, Use>,
): string[] {
  const open = recent.toReversed().flatMap((id) => quarks[id]?.quarkId ?? []);
  const picked = [...uses]
    .filter(([id]) => id.startsWith("quark:"))
    .sort(([, a], [, b]) => b.last - a.last)
    .flatMap(([id]) => id.split("\n").at(1) ?? []);
  return [...new Set([...open, ...picked])];
}

/** The quarks home shows as tiles beside Settings, which always has one: all of
 * them where they fit, else those used last, or the first until there is a
 * history. They keep their order, so a tile moves only as another takes a
 * place. `more` says the last tile is "All". */
export function homeTiles<Quark>(
  quarks: readonly Quark[],
  idOf: (quark: Quark) => string,
  used: readonly string[],
): { readonly shown: readonly Quark[]; readonly more: boolean } {
  if (quarks.length + 1 <= HOME_TILES) return { shown: quarks, more: false };
  const ids = quarks.map(idOf);
  const first = new Set(
    [...used.filter((id) => ids.includes(id)), ...ids.filter((id) => !used.includes(id))].slice(
      0,
      USED_LAST,
    ),
  );
  return { shown: quarks.filter((quark) => first.has(idOf(quark))), more: true };
}
