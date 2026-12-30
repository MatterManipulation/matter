import { Children, type ReactNode, useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { scopeMark } from "../sdk/quark-scope.ts";
import { DockFootContext } from "./dock-foot.tsx";
import { WindowFrameContext } from "./frame.tsx";
import { LeadButton } from "./lead-button.tsx";
import { offOf } from "./menu-level.tsx";
import { useOverDock } from "./over-dock.ts";
import { usePopover } from "./popover.ts";
import { QuarkScopeContext } from "./scope.tsx";
import { useInHand } from "./use-compact.ts";
import type { WindowLead } from "./window-actions.tsx";

/** What the person reaches for most on a compact page: a search, keys,
 * previous and next (`children`), and `lead`, the page's one act, drawn by its
 * icon where it has one and in words where it has none. It stands at the foot
 * of the side that draws it (the sidebar, the page or the end panel of a
 * `SidebarLayout`, else the window), over nothing. In the hand it is the bar,
 * beside Matter's mark: what it holds is its field (a `textarea` in it grows
 * upwards with its lines, to five) and `lead` a round button after it, or in
 * words and as wide as the bar where there is no field. Off a compact page, and
 * outside Matter's window, it draws nothing. `label` names it aloud. One for a
 * side; a conversation has its own, the message box. Its state is the view's. */
export function WindowDock({
  label,
  children,
  lead,
}: {
  label: string;
  children?: ReactNode;
  lead?: WindowLead;
}) {
  const foot = useContext(DockFootContext);
  const scope = useContext(QuarkScopeContext);
  const inHand = useInHand();
  // In the hand each side's foot sees to it itself, with a dock or without.
  useOverDock(inHand ? null : foot);
  if (!foot) return null;
  const field = Children.toArray(children).length > 0;
  return createPortal(
    // At a foot outside the quark's own element, its styles still reach it.
    <section aria-label={label} className="matter-dock" {...(scope ? scopeMark(scope.id) : {})}>
      {inHand ? field && <div className="matter-dock-field">{children}</div> : children}
      {lead && (
        <DockLead
          lead={lead}
          glyph={lead.icon !== undefined && (field || !inHand)}
          quiet={inHand && lead.quiet === true}
        />
      )}
    </section>,
    foot,
  );
}

/** The dock's act: off with a reason, a press says it over the dock, where a
 * finger has no tooltip, until a press elsewhere or Back. */
function DockLead({
  lead,
  glyph,
  quiet,
}: {
  lead: WindowLead;
  /** Drawn by its icon alone. */
  glyph: boolean;
  quiet: boolean;
}) {
  const show = useContext(WindowFrameContext)?.showDockLead;
  useLayoutEffect(() => show?.(lead), [show, lead]);
  const [asked, setAsked] = useState(false);
  const part = useRef<HTMLDivElement>(null);
  const { why } = offOf(lead);
  // Off no more, it is asked no more.
  if (asked && why === undefined) setAsked(false);
  const says = asked ? why : undefined;
  usePopover([part], says !== undefined, () => setAsked(false));
  return (
    <div ref={part} className="matter-dock-lead">
      {says !== undefined && (
        <p role="status" className="matter-dock-said">
          {says}
        </p>
      )}
      <LeadButton
        action={lead}
        glyph={glyph}
        quiet={quiet}
        onOff={why === undefined ? undefined : () => setAsked((now) => !now)}
      />
    </div>
  );
}
