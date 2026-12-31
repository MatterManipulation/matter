import { useEffect, useState } from "react";
import type { Connection } from "./connections.ts";
import { arrived, itemId, type WaitingItem } from "./waiting.ts";

/**
 * Whether the waiting dialog is put away, and which request a clicked
 * notification picked. Put away, it stays so until something new arrives,
 * which shows it again for everything waiting.
 */
export function useWaiting(
  /** The computers whose items wait: a notification's click on one names its own. */
  held: readonly Connection[],
  waiting: readonly WaitingItem[],
) {
  /** What waited when the person last put the dialog away; null while it shows. */
  const [putAway, setPutAway] = useState<ReadonlySet<string> | null>(null);
  if (putAway !== null && arrived(waiting, putAway)) setPutAway(null);
  /** The request a clicked notification named, picked as the queue shows. */
  const [picked, setPicked] = useState<{ id: string | null } | null>(null);
  useEffect(() => {
    const stops = held.map(({ matter, computer }) =>
      matter.onShowWaiting((id) => {
        setPutAway(null);
        setPicked({ id: id === null ? null : itemId(computer.id, id) });
      }),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }, [held]);
  return {
    putAway,
    picked,
    /** The card shows the picked one: a pick counts once, so a card that comes
     * back later comes as one the person didn't pick. */
    onPicked: () => setPicked(null),
    show: () => setPutAway(null),
    /** Shows the card at the item `id`, as a notification's click does. */
    pick: (id: string) => {
      setPutAway(null);
      setPicked({ id });
    },
    later: () => setPutAway(new Set(waiting.map((item) => item.id))),
  };
}
