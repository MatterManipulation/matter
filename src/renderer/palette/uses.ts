import { useCallback, useState } from "react";
import type { Use } from "./rank.ts";
import { readUsesValue } from "./uses-schema.ts";

/** The most entries whose use the palette remembers: the least recent go first. */
export const REMEMBERED_USES = 200;
const KEY = "matter.palette.uses";

/** What this window remembers of the palette's picks; a store it can't read
 * starts empty, as it is only an ordering. */
export function readUses(storage: Pick<Storage, "getItem"> | undefined): Map<string, Use> {
  try {
    return new Map(readUsesValue(JSON.parse(storage?.getItem(KEY) ?? "[]")) ?? []);
  } catch {
    return new Map();
  }
}

/** The uses with `id` picked at `now`, the least recent dropped past the bound. */
export function used(uses: ReadonlyMap<string, Use>, id: string, now: number): Map<string, Use> {
  const next = new Map(uses);
  next.set(id, { count: (uses.get(id)?.count ?? 0) + 1, last: now });
  if (next.size <= REMEMBERED_USES) return next;
  const kept = [...next].sort((a, b) => b[1].last - a[1].last).slice(0, REMEMBERED_USES);
  return new Map(kept);
}

/** The palette's picks, remembered in this window across restarts. */
export function usePaletteUses(storage: Storage | undefined = globalThis.localStorage) {
  const [uses, setUses] = useState(() => readUses(storage));
  const pick = useCallback(
    (id: string) =>
      setUses((current) => {
        const next = used(current, id, Date.now());
        try {
          storage?.setItem(KEY, JSON.stringify([...next]));
        } catch {
          // Full or blocked: the order lasts while the window does.
        }
        return next;
      }),
    [storage],
  );
  return { uses, pick };
}
