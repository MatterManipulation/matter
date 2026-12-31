import { useSheets } from "@matter/ui/host";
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
 * which shows it again for everything waiting. On a phone what is put away
 * waits on Home alone: the card shows what came since, or what they pick.
 */
export function useWaiting(
  /** The computers whose items wait: a notification's click on one names its own. */
  held: readonly Connection[],
  waiting: readonly WaitingItem[],
) {
  const hand = useSheets();
  /** What waited when the person last put the dialog away; null while it shows.
   * On a phone, each one they put away. */
  const [putAway, setPutAway] = useState<ReadonlySet<string> | null>(null);
  if (!hand && putAway !== null && arrived(waiting, putAway)) setPutAway(null);
  /** The request a clicked notification named, picked as the queue shows. */
  const [picked, setPicked] = useState<{ id: string | null } | null>(null);
  /** The ask the person picked last, past the pick's own time: on a phone it shows
   * over a page that asks too, until it is answered or put away. */
  const [called, setCalled] = useState<string>();
  const pick = (id: string | null) => {
    // A notice of several opens on the oldest, on a phone of those not put away.
    const to = id ?? (waiting.find((item) => !putAway?.has(item.id)) ?? waiting[0])?.id;
    setPutAway(hand && putAway ? new Set([...putAway].filter((each) => each !== to)) : null);
    setPicked({ id });
    setCalled(to);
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
    /** Puts the card away, with the items it holds. */
    later: (card: readonly WaitingItem[]) => {
      const away = hand
        ? [...(putAway ?? []), ...card.map(({ id }) => id)]
        : waiting.map(({ id }) => id);
      setPutAway(new Set(away));
      // Picked once: what arrives next shows as anything unpicked does.
      setPicked(null);
      setCalled(undefined);
    },
  };
}
