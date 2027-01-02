import { useContext } from "react";
import { WindowFrameContext } from "./frame.tsx";
import { Icon } from "./icons.tsx";
import { offOf } from "./menu-level.tsx";
import { Button } from "./primitives.tsx";
import { Tooltip } from "./Tooltip.tsx";
import type { WindowLead } from "./window-actions.tsx";

/** A lead act's button, at the top of a page (`WindowActions`) or in its dock
 * (`WindowDock`): the page's one filled button while it can be pressed. Why it
 * is off, or what it does, is its tooltip; a press on it off is `onOff`'s. */
export function LeadButton({
  action,
  size,
  glyph = false,
  quiet = false,
  onOff,
}: {
  action: WindowLead;
  size?: "sm";
  /** Drawn by its icon alone, its words its name; else by its words alone. */
  glyph?: boolean;
  /** Never filled: an act for now and then (`WindowLead.quiet`). */
  quiet?: boolean;
  onOff?: () => void;
}) {
  const keysOf = useContext(WindowFrameContext)?.keysOf;
  const { off, why } = offOf(action);
  const shortcut = action.keys && keysOf?.(action.keys.key);
  const says = why ?? action.detail;
  // Always in its tooltip, shown or not: the button is one whatever it says.
  return (
    <Tooltip
      label={says ?? (shortcut || glyph ? action.label : "")}
      {...(shortcut ? { shortcut } : {})}
    >
      <Button
        size={size}
        variant={action.danger ? "danger" : off || quiet ? undefined : "primary"}
        aria-label={action.label}
        aria-description={says}
        aria-pressed={action.pressed}
        // Never `disabled`, which loses the focus and says nothing on hover.
        aria-disabled={off || undefined}
        active={action.pressed}
        busy={action.busy}
        icon={glyph && action.icon ? <Icon name={action.icon} /> : undefined}
        onClick={off ? onOff : action.onSelect}
      >
        {glyph ? undefined : action.label}
      </Button>
    </Tooltip>
  );
}
