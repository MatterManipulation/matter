import type { Hand, Touch } from "@matter/ui/host";
import { useEffect, useEffectEvent, useRef } from "react";
import type { Device } from "./bridges.ts";

/** The least time between two touches: a phone's shell drops one sooner. */
export const TOUCH_GAP_MS = 100;

/**
 * The one owner of the device's touch and share for the shared parts
 * (`HandContext`): a touch only under a finger (`coarse`), never two within
 * `TOUCH_GAP_MS`, and never as an answer streams (no part asks it then);
 * sharing as the device does it, or not at all.
 */
export function handOf(
  device: Pick<Device, "haptic" | "sharing">,
  coarse: boolean,
  now: () => number = () => performance.now(),
): Hand {
  let last = Number.NEGATIVE_INFINITY;
  return {
    touched: (touch: Touch) => {
      if (!coarse) return;
      const at = now();
      if (at - last < TOUCH_GAP_MS) return;
      last = at;
      device.haptic(touch);
    },
    sharing: device.sharing,
  };
}

/**
 * Touches `ask` once a card that waits for the person arrives on a computer
 * (`heard`, each computer's waiting IDs once it has answered:
 * `heardWaitingAtom`) while the page is in front. What a computer shows as
 * the page first hears it, or hears it again after it was away, has arrived
 * already: it is taken in without a touch.
 */
export function useAskTouch(
  heard: readonly { readonly computer: string; readonly ids: readonly string[] }[],
  hand: Hand,
): void {
  const seen = useRef(new Map<string, ReadonlySet<string>>());
  const key = JSON.stringify(heard);
  const arrived = useEffectEvent(() => {
    const before = seen.current;
    const now = new Map(heard.map(({ computer, ids }) => [computer, new Set(ids)] as const));
    seen.current = now;
    const fresh = heard.some(({ computer, ids }) => {
      const was = before.get(computer);
      return was !== undefined && ids.some((id) => !was.has(id));
    });
    if (fresh && document.visibilityState === "visible") hand.touched("ask");
  });
  useEffect(() => arrived(), [key]);
}
