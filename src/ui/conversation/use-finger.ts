import { useSyncExternalStore } from "react";

/** A finger's pointer (`pointer: coarse`), kept current: the boxes that send
 * on Enter read it (`enterSends`), the message box's hint keeps to its first
 * words under it, and a quark's part reads it from `@matter/ui`. */
const FINGER = "(pointer: coarse)";
const fingerNow = () => window.matchMedia?.(FINGER).matches === true;
function onFinger(changed: () => void) {
  const list = window.matchMedia?.(FINGER);
  list?.addEventListener("change", changed);
  return () => list?.removeEventListener("change", changed);
}

export const useFinger = (): boolean => useSyncExternalStore(onFinger, fingerNow);
