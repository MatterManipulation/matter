// The one sheet of a page in the hand: what a menu, a choice and a dialog are
// drawn in there, rising from the page's foot. It is how they look and move;
// what they mean (a menu's roles, a list's, a dialog's focus) stays each one's
// own, and so does its place on Escape's one stack.
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import { scopeMark } from "../sdk/quark-scope.ts";
import { WindowFrameContext } from "./frame.tsx";
import { drawnFrom } from "./popover.ts";
import { QuarkScopeContext } from "./scope.tsx";
import { sheetMotion } from "./sheet-motion.ts";
import { tabStops } from "./tab-stops.ts";
import { pageInHand } from "./use-compact.ts";

/** Whether what opens here is a sheet: in a window as its frame says, and in
 * none (a dialog over all of Matter) as the page does. */
export function useSheets(): boolean {
  const frame = useContext(WindowFrameContext);
  return frame ? frame.hand === true : pageInHand();
}

/** Moves the sheet drawn in `root` while `on`: it rises, follows a finger, and
 * sinks once it has gone from the page. `held`, no finger closes it. */
export function useSheetMotion(
  root: RefObject<HTMLElement | null>,
  { on, held, onClose }: { on: boolean; held: boolean; onClose(): void },
) {
  const holding = useEffectEvent(() => held);
  const close = useEffectEvent(onClose);
  useLayoutEffect(() => {
    if (!on || !root.current) return;
    return sheetMotion(root.current, { held: () => holding(), close: () => close() });
  }, [on, root]);
}

const kept = (event: SyntheticEvent) => event.stopPropagation();

/** Tab with no stop left ahead of it in a sheet goes to its first, and back to
 * its last: the page behind it is out of reach. */
function tabRound(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Tab" || event.defaultPrevented) return;
  const stops = tabStops(event.currentTarget);
  const at = document.activeElement;
  const ahead = event.shiftKey
    ? Node.DOCUMENT_POSITION_PRECEDING
    : Node.DOCUMENT_POSITION_FOLLOWING;
  if (at && stops.some((stop) => stop !== at && at.compareDocumentPosition(stop) & ahead)) return;
  event.preventDefault();
  (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
}

/** The sheet itself: its handle, `name` and a quiet `detail` under it (or a
 * `head` of the caller's own), then what it holds, which scrolls. A tap beside
 * it closes it, and so does a drag down; Escape and Back are its owner's. */
export function Sheet({
  opener,
  layer,
  className,
  name,
  detail,
  head,
  onClose,
  children,
}: {
  /** What it opened from: a press in it counts as one there (`usePopover`). */
  opener?: RefObject<Element | null> | undefined;
  /** Where it is drawn, for a part outside its window's frame. */
  layer?: HTMLElement | undefined;
  className?: string | undefined;
  name?: string | undefined;
  detail?: string | undefined;
  head?: ReactNode;
  onClose(): void;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const frame = useContext(WindowFrameContext);
  const quark = useContext(QuarkScopeContext);
  useSheetMotion(root, { on: true, held: false, onClose });
  useLayoutEffect(() => {
    const from = opener?.current;
    if (root.current && from) return drawnFrom(root.current, from);
  }, [opener]);
  // It has the focus, unless what it holds took it: the keyboard goes, and a
  // screen reader reads on from here.
  useEffect(() => {
    if (!sheet.current?.contains(document.activeElement))
      sheet.current?.focus({ preventScroll: true });
  }, []);
  return createPortal(
    <div
      ref={root}
      className="matter-sheets"
      {...(quark ? scopeMark(quark.id) : {})}
      // React would bring its touches to what it was opened from: a transcript
      // would take a drag on the sheet for its own words drawn down.
      onTouchStart={kept}
      onTouchMove={kept}
      onPointerDown={kept}
    >
      <button
        type="button"
        tabIndex={-1}
        className="matter-sheet-scrim"
        aria-label="Close"
        onClick={onClose}
      />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: it only keeps Tab among what it holds; the keys are theirs. */}
      <div
        ref={sheet}
        tabIndex={-1}
        className={className ? `matter-sheet ${className}` : "matter-sheet"}
        onKeyDown={tabRound}
      >
        <SheetHandle />
        {(head || name) && (
          <div className="matter-sheet-head">
            {head}
            {name && <span className="matter-sheet-name">{name}</span>}
            {detail && <span className="matter-sheet-detail">{detail}</span>}
          </div>
        )}
        <div className="matter-sheet-body">{children}</div>
      </div>
    </div>,
    layer ?? frame?.dialogs?.layer ?? document.body,
  );
}

/** What a finger takes a sheet by. */
export const SheetHandle = () => <span className="matter-sheet-handle" aria-hidden="true" />;

/** What opens from `opener`: where `children` stand at the desk, and in the
 * sheet in the hand. */
export function Risen({
  opener,
  className,
  name,
  onClose,
  children,
}: {
  opener: RefObject<Element | null>;
  /** The sheet's own, for what styles reach only inside a part. */
  className?: string | undefined;
  name?: string | undefined;
  onClose(): void;
  children: ReactNode;
}) {
  return useSheets() ? (
    <Sheet opener={opener} className={className} name={name} onClose={onClose}>
      {children}
    </Sheet>
  ) : (
    children
  );
}
