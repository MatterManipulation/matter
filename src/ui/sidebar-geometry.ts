/** The least each column of a `SidebarLayout` is drawn at, so each reads: a
 * sidebar's names, the main area's content (a conversation, a page of
 * settings), and an end panel's (a diff's lines). */
export const SIDEBAR_LEAST = 140;
const MAIN_LEAST = 360;
export const END_PANEL_LEAST = 320;

/** Whether a layout `room` wide is too narrow for its sidebar beside the main
 * area and, where one shows (`endShown`), the end panel: the window then
 * draws the sidebar behind its toggle, and opened, over the content. */
export const isNarrow = (room: number, endShown: boolean) =>
  room < SIDEBAR_LEAST + MAIN_LEAST + (endShown ? END_PANEL_LEAST : 0);

/** Whether a layout `room` wide is too narrow for the main area and an end
 * panel side by side: the window then draws the panel as a drawer over the
 * main area, shut until the person opens it, so the main area shows first. */
export const isEndNarrow = (room: number) => room < MAIN_LEAST + END_PANEL_LEAST;

export const fitPanelWidth = (width: number, most: number, least = SIDEBAR_LEAST) =>
  Math.round(Math.min(most, Math.max(least, width)));

/** Fitting never writes a preference. Where the sidebar, the main area and an
 * end panel can't all have their least, the sidebar lies over the content
 * while it is open (the window shows it behind its toggle); where the main
 * area and the panel can't both, the panel is a drawer over all of the main
 * area, one at a time, the main area first. Dragging never changes which: it
 * takes no more than the room left. On a compact page (`fills`) a sidebar that
 * would lie over the content fills the room, shut or open, so its rows are
 * laid out once; what it covers keeps its own width under it. */
export function sidebarGeometry({
  room,
  fills = false,
  sidebar,
  endPanel,
}: {
  room: number;
  /** The page is compact: a sidebar with no room beside the content covers it whole. */
  fills?: boolean;
  sidebar: { width: number; collapsed: boolean; railWidth: number };
  /** `drawer`: it is a drawer over the main area (`isEndNarrow`), never beside it. */
  endPanel?: { width: number; collapsed: boolean; drawer?: boolean };
}) {
  const endShown = endPanel !== undefined && !endPanel.collapsed && !endPanel.drawer;
  const narrow = isNarrow(room, endShown);
  const startOverlay = !sidebar.collapsed && narrow;
  const whole = fills && narrow;
  // What sits beside the main area at its start: nothing under a sidebar lying over it.
  const besideLeast = sidebar.collapsed ? sidebar.railWidth : startOverlay ? 0 : SIDEBAR_LEAST;
  const overlay =
    endPanel !== undefined &&
    (endPanel.drawer === true || room < besideLeast + MAIN_LEAST + END_PANEL_LEAST);
  const endSpace = endShown && !overlay ? END_PANEL_LEAST : 0;
  const sidebarMost = startOverlay
    ? Math.max(SIDEBAR_LEAST, room)
    : Math.max(SIDEBAR_LEAST, room - MAIN_LEAST - endSpace);
  const sidebarWidth = whole ? Math.round(room) : fitPanelWidth(sidebar.width, sidebarMost);
  // Beside the main area, the panel has what the start leaves it; lying over
  // it, the rest beside what the sidebar shows, so neither covers the other,
  // unless the sidebar covers everything.
  const shownStart = sidebar.collapsed ? sidebar.railWidth : whole ? 0 : sidebarWidth;
  const besideStart = startOverlay ? 0 : shownStart;
  const endPanelMost = overlay
    ? Math.max(0, room - shownStart)
    : Math.max(END_PANEL_LEAST, room - besideStart - MAIN_LEAST);
  return {
    sidebarWidth,
    sidebarMost,
    endPanelWidth: !endPanel
      ? 0
      : overlay
        ? Math.round(endPanelMost)
        : fitPanelWidth(endPanel.width, endPanelMost, END_PANEL_LEAST),
    endPanelMost,
    overlay,
    startOverlay,
  };
}
