import type { HTMLAttributes, ReactElement } from "react";
import { HoverBubble } from "./hover-bubble.tsx";

/** The side of its control a tooltip opens on. */
export type TooltipSide = "top" | "right" | "bottom" | "left";

interface Box {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

/** How far a tooltip keeps from its control and from the window's edges. */
const GAP = 6;
const EDGE = 8;

/** Where a tooltip of `box`'s size goes by `anchor`, its control: on `side`
 * while it fits there, else on the opposite side, and moved along that side
 * to stay inside a `width` by `height` window. */
export function tooltipPlace(
  anchor: Box,
  box: Pick<Box, "width" | "height">,
  side: TooltipSide,
  { width, height }: { width: number; height: number },
): { top: number; left: number } {
  const clamp = (at: number, size: number, room: number) =>
    Math.max(EDGE, Math.min(at, room - size - EDGE));
  if (side === "top" || side === "bottom") {
    const above = anchor.top - box.height - GAP;
    const below = anchor.top + anchor.height + GAP;
    const fits = side === "top" ? above >= EDGE : below + box.height <= height - EDGE;
    const top = (side === "top") === fits ? above : below;
    return {
      top: clamp(top, box.height, height),
      left: clamp(anchor.left + (anchor.width - box.width) / 2, box.width, width),
    };
  }
  const before = anchor.left - box.width - GAP;
  const after = anchor.left + anchor.width + GAP;
  const fits = side === "left" ? before >= EDGE : after + box.width <= width - EDGE;
  const left = (side === "left") === fits ? before : after;
  return {
    top: clamp(anchor.top + (anchor.height - box.height) / 2, box.height, height),
    left: clamp(left, box.width, width),
  };
}

/** Names its one control on hover or keyboard focus. The child keeps its
 * handlers and ref; `shortcut` supplies the printed keys and aria-keyshortcuts.
 * The name is the control's accessible name, so the visual label is not read twice;
 * a control one of many alike keeps its own fuller `aria-label` ("Remove notes.md")
 * under the short name shown ("Remove").
 * With an empty `label` it shows none: its control's words say it all for now.
 * A control whose own menu is open (`aria-expanded`) shows none: the label would lie over it.
 * It opens under its control, or on `side` (a vertical toolbar's, say, so it
 * covers no neighbour), and on the other side where that has no room. */
export function Tooltip({
  label,
  shortcut,
  side = "bottom",
  children,
}: {
  label: string;
  shortcut?: { label: string; keys: string };
  side?: TooltipSide;
  children: ReactElement<HTMLAttributes<HTMLElement> & { disabled?: boolean }>;
}) {
  const props = children.props;
  return (
    <HoverBubble
      side={side}
      delay={500}
      place={tooltipPlace}
      className="matter-tooltip"
      measure={`${label}\n${shortcut?.label ?? ""}`}
      trigger={{
        "aria-label": props["aria-label"] ?? label,
        title: undefined,
        "aria-keyshortcuts": shortcut?.keys ?? props["aria-keyshortcuts"],
      }}
      content={
        label !== "" && (
          <>
            <span>{label}</span>
            {shortcut && <span className="matter-tooltip-keys">{shortcut.label}</span>}
          </>
        )
      }
    >
      {children}
    </HoverBubble>
  );
}
