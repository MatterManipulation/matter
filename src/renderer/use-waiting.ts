import { useEffect, useEffectEvent, useState } from "react";
import type { Connection } from "./connections.ts";
import { arrived, itemId, type WaitingItem } from "./waiting.ts";

/** How long a pick lasts: enough for its card to show. One no card took by then,
 * as its conversation shows it, or left since, is no pick of what shows later:
 * that takes no focus, and its answers wait before they take a press. */
const PICK_MS = 2_000;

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
  /** The ask the person picked last, past the pick's own time: on a phone it shows
   * over a page that asks too, until it is answered or put away. */
  const [called, setCalled] = useState<string>();
  const pick = (id: string | null) => {
    setPutAway(null);
    setPicked({ id });
    // A notice of several opens on the oldest.
    setCalled(id ?? waiting[0]?.id);
  };
  const noticed = useEffectEvent(pick);
  useEffect(() => {
    if (!picked) return;
    const timer = setTimeout(() => setPicked(null), PICK_MS);
    return () => clearTimeout(timer);
  }, [picked]);
  useEffect(() => {
    const stops = held.map(({ matter, computer }) =>
      matter.onShowWaiting((id) => noticed(id === null ? null : itemId(computer.id, id))),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }, [held]);
  return {
    putAway,
    picked,
    called,
    show: () => setPutAway(null),
    /** Shows the card at the item `id`, as a notification's click does. */
    pick,
    later: () => {
      setPutAway(new Set(waiting.map((item) => item.id)));
      // Picked once: what arrives next shows as anything unpicked does.
      setPicked(null);
      setCalled(undefined);
    },
  };
}
