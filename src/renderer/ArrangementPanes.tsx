import { memo } from "react";
import type { WindowLayout } from "./window-layout.ts";

const PANES: Record<WindowLayout, readonly string[]> = {
  tiles: ["main", "top", "bottom"],
  columns: ["left", "right"],
  threeColumns: ["left", "middle", "right"],
  grid: ["top left", "top right", "bottom left", "bottom right"],
  floating: ["back", "front"],
};

/** How windows sit, drawn as its panes, the same in the menu's row and the
 * first open: each tiled arrangement as its slots, floating as two windows
 * over each other. */
export const ArrangementPanes = memo(function ArrangementPanes({
  arrangement,
}: {
  arrangement: WindowLayout;
}) {
  return (
    <span className="matter-arrangement" data-arrangement={arrangement} aria-hidden="true">
      {PANES[arrangement].map((pane) => (
        <i key={pane} />
      ))}
    </span>
  );
});
