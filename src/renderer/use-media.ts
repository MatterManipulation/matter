import { useEffect, useState } from "react";
import { REDUCED_MOTION } from "./motion.ts";

/** A media query's answer, kept current. */
function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia?.(query).matches === true);
  useEffect(() => {
    const list = window.matchMedia?.(query);
    if (!list) return;
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/** Whether the person asked for less motion, kept current: what moves stops
 * the moment they ask. */
export const useStill = () => useMedia(REDUCED_MOTION);

/** A device where nothing hovers and the pointer is a finger: no keyboard
 * is likely, so what is only about keys is left out (a tablet with its
 * keyboard case hovers, and keeps them). Draw leaves out its Keyboard
 * shortcuts by the same rule. */
const KEYLESS = "(hover: none) and (pointer: coarse)";
export const useKeyless = () => useMedia(KEYLESS);

/** Whether the pointer is a finger, kept current (a tablet's keyboard case
 * attached or not): with the room, it decides compact (`isCompact`). */
export const useCoarse = () => useMedia("(pointer: coarse)");
