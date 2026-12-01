import {
  cloneElement,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { TooltipSide } from "./Tooltip.tsx";

// The UI bundle is shared by the shell and quarks: one bubble for the page,
// a tooltip's or a card's, with a short grace period to move between
// neighbouring controls.
let current: (() => void) | undefined;
let warmUntil = 0;

interface Box {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

type Place = (
  anchor: Box,
  box: Pick<Box, "width" | "height">,
  side: TooltipSide,
  room: { width: number; height: number },
) => { top: number; left: number };

type Trigger = HTMLAttributes<HTMLElement> & { disabled?: boolean };

/**
 * What its one control says on hover or keyboard focus, in a bubble beside
 * it: the machinery `Tooltip` and a row's card share. Hover starts at the
 * pointer's first move on the control, not its entering: a page that moves a
 * control under a still pointer gets the browser's enter with no move, and
 * opens nothing. It shows after `delay`
 * (at once while another has just shown, or on keyboard focus), goes on a
 * press, a key, a scroll that moves its control, a resize or the window's
 * blur, and sits where `place` puts it on `side`. `describes`: the bubble is
 * read as the control's description while it shows; otherwise it is hidden
 * from assistive technology, which hears the control's own name. A control
 * whose own menu is open (`aria-expanded`), or that is disabled, shows none,
 * nor one with no `content` (false).
 */
export function HoverBubble({
  side,
  delay,
  place,
  className,
  content,
  measure,
  describes = false,
  trigger,
  children,
}: {
  side: TooltipSide;
  delay: number;
  place: Place;
  className: string;
  content: ReactNode;
  /** What, changing, moves the bubble's size, so it is placed again. */
  measure: string;
  describes?: boolean;
  /** Props the control takes besides the hover's own (its name, its keys). */
  trigger?: Record<string, unknown>;
  children: ReactElement<Trigger>;
}) {
  const [request, setRequest] = useState<{ target: HTMLElement; immediate: boolean } | null>(null);
  const [shown, setShown] = useState(false);
  const [placed, setPlaced] = useState<{ left: number; top: number; side: TooltipSide }>({
    left: 0,
    top: 0,
    side,
  });
  const bubble = useRef<HTMLDivElement>(null);
  /** The pointer moved on the control since it entered: its hover began. */
  const hovered = useRef(false);
  const id = useId();
  const hide = useCallback(() => {
    setRequest(null);
    setShown(false);
    if (current === hide) current = undefined;
  }, []);
  const dismiss = useCallback(() => {
    warmUntil = 0;
    hide();
  }, [hide]);
  useEffect(() => {
    if (!request) return;
    const show = () => {
      if (current !== hide) current?.();
      current = hide;
      setShown(true);
    };
    const timer = request.immediate ? undefined : window.setTimeout(show, delay);
    if (request.immediate) show();
    const page = request.target.ownerDocument;
    // Only a scroll that moves its control takes it away: a log streaming in
    // a pane beside it leaves it readable.
    const scrolled = (event: Event) => {
      const moved = event.target as Node | null;
      if (moved?.contains?.(request.target)) dismiss();
    };
    page.addEventListener("keydown", dismiss, true);
    page.addEventListener("pointerdown", dismiss, true);
    page.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      window.clearTimeout(timer);
      page.removeEventListener("keydown", dismiss, true);
      page.removeEventListener("pointerdown", dismiss, true);
      page.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
      if (current === hide) current = undefined;
    };
  }, [request, hide, dismiss, delay]);
  useLayoutEffect(() => {
    if (!shown || !request || !bubble.current) return;
    const width = document.documentElement.clientWidth || window.innerWidth;
    const height = document.documentElement.clientHeight || window.innerHeight;
    const anchor = request.target.getBoundingClientRect();
    const at = place(anchor, bubble.current.getBoundingClientRect(), side, { width, height });
    // The side it landed on, which it comes out of: its own, or the opposite one.
    const across = side === "top" || side === "bottom";
    const landed: TooltipSide = across
      ? at.top < anchor.top
        ? "top"
        : "bottom"
      : at.left < anchor.left
        ? "left"
        : "right";
    setPlaced({ ...at, side: landed });
  }, [shown, request, measure, side, place]);
  const props = children.props;
  const quiet = content === false || props.disabled || props["aria-expanded"] === true;
  useEffect(() => {
    if (quiet) hide();
  }, [quiet, hide]);
  const open = shown && request !== null;
  return (
    <>
      {cloneElement(children, {
        ...trigger,
        ...(describes && open ? { "aria-describedby": id } : {}),
        onPointerMove: (event) => {
          props.onPointerMove?.(event);
          if (hovered.current || event.pointerType === "touch") return;
          hovered.current = true;
          if (!quiet)
            setRequest({
              target: event.currentTarget,
              immediate: Date.now() < warmUntil || current !== undefined,
            });
        },
        onPointerLeave: (event) => {
          props.onPointerLeave?.(event);
          hovered.current = false;
          if (shown) warmUntil = Date.now() + 300;
          hide();
        },
        onPointerDown: (event) => {
          dismiss();
          props.onPointerDown?.(event);
        },
        onClick: (event) => {
          dismiss();
          props.onClick?.(event);
        },
        onFocus: (event) => {
          props.onFocus?.(event);
          if (event.currentTarget.matches(":focus-visible") && !quiet)
            setRequest({ target: event.currentTarget, immediate: true });
        },
        onBlur: (event) => {
          props.onBlur?.(event);
          dismiss();
        },
      } satisfies Trigger)}
      {open &&
        createPortal(
          <div
            ref={bubble}
            id={id}
            role="tooltip"
            aria-hidden={describes ? undefined : "true"}
            className={className}
            data-side={placed.side}
            data-instant={request.immediate ? "" : undefined}
            style={{ left: placed.left, top: placed.top }}
          >
            {content}
          </div>,
          // In a dialog shown modally, which the top layer holds over <body>, inside it.
          request.target.closest("dialog[open]") ?? request.target.ownerDocument.body,
        )}
    </>
  );
}
