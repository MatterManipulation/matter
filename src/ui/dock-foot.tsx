import { createContext, type ReactNode, useState } from "react";

/** The foot of the side (or the window's body) a view is drawn in, where its
 * dock goes (`WindowDock`): none off a compact page, and until it is drawn. */
export const DockFootContext = createContext<HTMLElement | null>(null);

/** A side and, on a compact page, its foot, last in it: empty, and no band,
 * until something in the side draws a dock. */
export function DockSide({ compact, children }: { compact: boolean; children: ReactNode }) {
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  return (
    <DockFootContext.Provider value={foot}>
      {children}
      {compact && <div ref={setFoot} className="matter-dock-foot" />}
    </DockFootContext.Provider>
  );
}
