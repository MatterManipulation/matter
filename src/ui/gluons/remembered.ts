import { useCallback, useState } from "react";

const storeKey = (list: string) => `matter.gluons.${list}`;

/** The open boxes the person left in a list, on this machine. */
function read(list: string): string[] {
  try {
    const open: unknown = JSON.parse(localStorage.getItem(storeKey(list)) ?? "null")?.open;
    return Array.isArray(open) ? open.filter((item) => typeof item === "string") : [];
  } catch {
    // Nothing kept, or storage refused: everything starts closed.
    return [];
  }
}
function write(list: string, open: readonly string[]) {
  try {
    localStorage.setItem(storeKey(list), JSON.stringify({ open }));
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
        const others = before.filter((item) => item !== gluon);
        const next = on ? [...others, gluon] : others;
        write(list, next);
        return next;
      }),
    [list],
  );
  return { open: (gluon: string) => left.includes(gluon), setOpen };
}
