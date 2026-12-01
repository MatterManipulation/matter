import { type ReactNode, useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { scopeMark } from "../sdk/quark-scope.ts";
import { DockFootContext } from "./dock-foot.tsx";
import { WindowFrameContext } from "./frame.tsx";
import { LeadButton } from "./lead-button.tsx";
import { offOf } from "./menu-level.tsx";
import { usePopover } from "./popover.ts";
import { QuarkScopeContext } from "./scope.tsx";
import type { WindowLead } from "./window-actions.tsx";

/** What the person reaches for most on a compact page: a search, keys,
 * previous and next (`children`), and `lead`, the page's one act, drawn by its
 * icon where it has one and in words where it has none. It stands at the foot
 * of the side that draws it (the sidebar, the page or the end panel of a
 * `SidebarLayout`, else the window), over nothing. Off a compact page, and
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
  useOverDock(foot);
  if (!foot) return null;
  return createPortal(
    // At a foot outside the quark's own element, its styles still reach it.
    <section aria-label={label} className="matter-dock" {...(scope ? scopeMark(scope.id) : {})}>
      {children}
      {lead && <DockLead lead={lead} />}
    </section>,
    foot,
  );
}

/** The dock's act: off with a reason, a press says it over the dock, where a
 * finger has no tooltip, until a press elsewhere or Back. */
function DockLead({ lead }: { lead: WindowLead }) {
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
        glyph={lead.icon !== undefined}
        onOff={why === undefined ? undefined : () => setAsked((now) => !now)}
      />
    </div>
  );
}

/** How far over the dock's top its scrollers are looked for, and where across it. */
const JUST_OVER = 2;
const ACROSS = [0.1, 0.5, 0.9];

/** Marks what scrolls down to the dock (`data-over-dock`), whose words fade
 * out over it (compact.css): the scrollers just over `foot`, a list's and a
 * page's side by side, looked for again as the side or its size changes. */
function useOverDock(foot: HTMLElement | null) {
  useLayoutEffect(() => {
    const side = foot?.parentElement;
    if (!foot || !side || typeof document.elementsFromPoint !== "function") return;
    let marked: readonly HTMLElement[] = [];
    let frame = 0;
    const mark = (found: readonly HTMLElement[]) => {
      for (const each of marked) if (!found.includes(each)) delete each.dataset.overDock;
      for (const each of found) if (!marked.includes(each)) each.dataset.overDock = "";
      marked = found;
    };
    const look = () => {
      frame = 0;
      const at = foot.getBoundingClientRect();
      const over = ACROSS.flatMap(
        (part) =>
          document
            .elementsFromPoint(at.left + at.width * part, at.top - JUST_OVER)
            .find((each) => side.contains(each) && !foot.contains(each)) ?? [],
      );
      // Covered, as by the list, the page has nothing there: its marks stay.
      if (over.length === 0) return;
      mark(over.flatMap((each) => scrollerAt(each, side, at.top) ?? []));
    };
    const again = () => {
      frame ||= requestAnimationFrame(look);
    };
    look();
    const changed = new MutationObserver(again);
    changed.observe(side, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["hidden", "inert"],
    });
    const sized = new ResizeObserver(again);
    sized.observe(side);
    sized.observe(foot);
    // A list eases into its place beside the page.
    side.addEventListener("transitionend", again);
    return () => {
      side.removeEventListener("transitionend", again);
      cancelAnimationFrame(frame);
      changed.disconnect();
      sized.disconnect();
      mark([]);
    };
  }, [foot]);
}

/** The nearest scroller around `from`, within `side`, that ends at `foot`. */
function scrollerAt(from: Element, side: Element, foot: number): HTMLElement | undefined {
  for (let at: Element | null = from; at && side.contains(at); at = at.parentElement) {
    if (!(at instanceof HTMLElement) || !/auto|scroll/.test(getComputedStyle(at).overflowY))
      continue;
    if (Math.abs(at.getBoundingClientRect().bottom - foot) <= JUST_OVER) return at;
  }
  return undefined;
}
