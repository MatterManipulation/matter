import {
  type RefObject,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import type { GluonRef } from "../../sdk/gluons.ts";
import { focusBack } from "../focus-back.ts";
import { WindowFrameContext } from "../frame.tsx";
import { Icon } from "../icons.tsx";
import { keepPlaced } from "../menu.tsx";
import { usePopover } from "../popover.ts";
import { BesideContext } from "./beside.ts";
import { type HeldItem, HeldItemWays } from "./held-item.tsx";
import { GluonHostContext } from "./host.ts";
import { LargeContext } from "./large.ts";

export interface GluonPeekProps {
  gluon: GluonRef;
  /** The item as `useHeldItem(gluon, showing, true)` reads it while the peek
   * is open: the peek draws the owner's box when `item.shown`. */
  item: HeldItem;
  /** The chip it stands by. */
  anchor: RefObject<HTMLElement | null>;
  /** Escape, a press away, a scroll moving the chip, or one of its ways taken. */
  onClose: () => void;
}

/**
 * A held item's peek, where the person is: the owner's box, small and
 * frameless, over one row of quiet ways (Beside, Large, In <quark>), or the
 * item's words, guidance and Try again / Turn on when it is not live. Drawn
 * over the window's body and its web pages, as its dialogs are (or in
 * `document.body` outside a window), outside any scroller or message form, and kept inside its window by `keepPlaced`.
 */
export function GluonPeek({ gluon, item, anchor, onClose }: GluonPeekProps) {
  const host = useContext(GluonHostContext);
  const beside = useContext(BesideContext);
  const large = useContext(LargeContext);
  const frame = useContext(WindowFrameContext);
  const peek = useRef<HTMLDivElement>(null);
  const into = frame?.dialogs?.layer ?? document.body;
  const fixed = into === document.body;
  const hand = frame?.hand;
  const returnFocus = () =>
    focusBack(anchor.current?.querySelector(".matter-gluon-chip-main") ?? anchor.current, {
      preventScroll: true,
    });
  const escaped = () => {
    onClose();
    returnFocus();
  };
  usePopover([anchor, peek], true, onClose, escaped);
  // Move focus into the peek when it opens so Tab walks its controls directly.
  useEffect(() => {
    peek.current?.focus({ preventScroll: true });
  }, []);
  const onScroll = useEffectEvent((event: Event) => {
    const target = anchor.current;
    const moved = event.target;
    if (target && moved instanceof Node && moved.contains(target)) {
      if (peek.current?.contains(document.activeElement)) returnFocus();
      onClose();
    }
  });
  // A scroll that moves the chip puts the peek away rather than chasing it;
  // scrolling inside the peek or a pane beside the chat leaves it open.
  useEffect(() => {
    const scrolled = (event: Event) => onScroll(event);
    document.addEventListener("scroll", scrolled, true);
    return () => document.removeEventListener("scroll", scrolled, true);
  }, []);
  useLayoutEffect(() => {
    const element = peek.current;
    if (!host || !element) return;
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return undefined;
      const box = fixed
        ? { left: 0, top: 0, bottom: window.innerHeight }
        : into.getBoundingClientRect();
      element.style.setProperty("--peek-left", `${rect.left - box.left}px`);
      element.style.setProperty("--peek-below", `${rect.bottom - box.top}px`);
      element.style.setProperty("--peek-above", `${box.bottom - rect.top}px`);
      return rect;
    };
    // Upright in the hand it keeps over the chip's bar; on its side a phone has no room for that.
    const upright = () => hand && window.innerHeight > window.innerWidth;
    return keepPlaced(element, place, () => (upright() && anchor.current) || element);
  }, [anchor, fixed, hand, host, into]);
  if (!host) return null;
  // Hand focus back to the chip before opening the target so closing Large
  // through ModalBackdrop returns focus to the chip instead of document.body.
  const takeWay = (open: () => void) => {
    returnFocus();
    onClose();
    open();
  };
  const { title, status, showing, drawable, shown } = item;
  return createPortal(
    <div
      ref={peek}
      className="matter-gluon-peek"
      data-fixed={fixed || undefined}
      role="dialog"
      aria-label={title}
      tabIndex={-1}
      // The message's form is still its ancestor in React: what the owner's box submits stays there.
      onSubmit={(event) => event.stopPropagation()}
    >
      {shown && (
        <div className="matter-gluon-peek-body">
          <host.Box gluon={gluon} />
        </div>
      )}
      {!drawable && (
        <div className="matter-gluon-peek-note">
          {status && (
            <p className="matter-gluon-peek-status" data-state={showing.state}>
              {status}
            </p>
          )}
          <HeldItemWays gluon={gluon} item={item} />
        </div>
      )}
      {drawable && (
        <div className="matter-gluon-peek-ways">
          {beside && (
            <button
              type="button"
              className="matter-gluon-peek-way"
              aria-label={`Open ${title} beside`}
              onClick={() => takeWay(() => beside.open(gluon))}
            >
              <Icon name="endPanel" />
              <span className="matter-gluon-peek-way-label">Beside</span>
            </button>
          )}
          {large && (
            <button
              type="button"
              className="matter-gluon-peek-way"
              aria-label={`Open ${title} large`}
              onClick={() => takeWay(() => large.open(gluon))}
            >
              <Icon name="focus" />
              <span className="matter-gluon-peek-way-label">Large</span>
            </button>
          )}
          <button
            type="button"
            className="matter-gluon-peek-way"
            aria-label={`Open ${title} in ${gluon.quark.title}`}
            onClick={() => takeWay(() => host.open(gluon))}
          >
            <Icon name="ownWindow" />
            <span className="matter-gluon-peek-way-label">In {gluon.quark.title}</span>
          </button>
        </div>
      )}
    </div>,
    into,
  );
}
