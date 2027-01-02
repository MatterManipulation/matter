import { useContext } from "react";
import { WindowFrameContext } from "./frame.tsx";

/** Whether the page is compact, a phone's or one as narrow, which one window
 * fills: what has a place of its own on a computer, as a search at a sidebar's
 * head, goes there and not in the dock (`WindowDock`). False outside Matter's
 * window. */
export const useCompact = (): boolean => useContext(WindowFrameContext)?.compact === true;

/** Whether the page is in the hand: compact, and its pointer a finger. There
 * a window is a list and the item over it, each a page of its own. A narrow
 * window on a computer is compact and not in the hand. False outside Matter's
 * window. */
export const useInHand = (): boolean => useContext(WindowFrameContext)?.hand === true;

/** The same of the page itself, as Matter marks it (`useFrame`), for a part
 * that may stand in no window. */
export const pageInHand = (): boolean => document.documentElement.hasAttribute("data-hand");
