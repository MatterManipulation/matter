import { useContext } from "react";
import { WindowFrameContext } from "./frame.tsx";

/** Whether the page is compact, a phone's or one as narrow, which one window
 * fills: what has a place of its own on a computer, as a search at a sidebar's
 * head, goes there and not in the dock (`WindowDock`). False outside Matter's
 * window. */
export const useCompact = (): boolean => useContext(WindowFrameContext)?.compact === true;
