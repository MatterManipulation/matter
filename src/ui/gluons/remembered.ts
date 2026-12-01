import { useCallback, useState } from "react";

/** What a list's person left: its open boxes, on this machine. */
interface Left {
  open: string[];
}
const storeKey = (list: string) => `matter.gluons.${list}`;

function read(list: string): Left {
  try {
    const value = JSON.parse(
      localStorage.getItem(storeKey(list)) ?? "null",
    ) as Partial<Left> | null;
    const strings = (items: unknown) =>
      Array.isArray(items) ? items.filter((item): item is string => typeof item === "string") : [];
    return { open: strings(value?.open) };
  } catch {
    // Nothing kept, or storage refused: everything starts closed.
    return { open: [] };
  }
}
function write(list: string, left: Left) {
  try {
    localStorage.setItem(storeKey(list), JSON.stringify(left));
  } catch {
    // A convenience only: losing it costs the person a click.
  }
}

/** Which boxes of list `list` are open, kept as the person leaves them. Its
 * user is one list for its whole life (`GluonList` keys it by `list`). */
export function useRemembered(list: string) {
  const [left, setLeft] = useState(() => read(list));
  const setOpen = useCallback(
    (gluon: string, on: boolean) =>
      setLeft((before) => {
        const others = before.open.filter((item) => item !== gluon);
        const next = { open: on ? [...others, gluon] : others };
        write(list, next);
        return next;
      }),
    [list],
  );
  return { open: (gluon: string) => left.open.includes(gluon), setOpen };
}
