import { createContext, type ReactNode, useState } from "react";
import { useOverDock } from "./over-dock.ts";
import { useInHand } from "./use-compact.ts";

/** The foot of the side (or the window's body) a view is drawn in, where its
 * dock goes (`WindowDock`): none off a compact page, and until it is drawn. */
export const DockFootContext = createContext<HTMLElement | null>(null);

/** A side and, on a compact page, its foot, last in it: empty, and no band,
 * until something in the side draws a dock. In the hand it has the bar's room
 * from the start, as the mark stands there on every page. */
export function DockSide({ compact, children }: { compact: boolean; children: ReactNode }) {
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  useOverDock(useInHand() ? foot : null);
  return (
    <DockFootContext.Provider value={foot}>
      {children}
      {compact && <div ref={setFoot} className="matter-dock-foot" />}
    </DockFootContext.Provider>
  );
}
