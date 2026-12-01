import {
  type PointerEvent as ReactPointerEvent,
  type SyntheticEvent,
  useCallback,
  useRef,
  useState,
} from "react";
import { Icon } from "../../icons.tsx";
import { ModalBackdrop } from "../../Modal.tsx";
import { Button } from "../../primitives.tsx";
import { Tooltip } from "../../Tooltip.tsx";

/** Where the image is: its scale from its own size, and its corner's place in the view. */
type Placement = { scale: number; x: number; y: number };

const PAN_STEP = 48;
const ZOOM_STEP = 1.25;
/** How far a finger goes sideways, more than up or down, to step to another picture. */
const SWIPE_PX = 48;
/** How far a pointer goes before a press is a drag, not a click. */
const MOVED_PX = 3;

type Point = { x: number; y: number };

/** The pointers on the view, by ID, where each is now; where the first went
 * down and on what; whether it moved past a click; the two fingers' middle
 * and span while two are down; whether two were down at all; and whether a
 * sideways swipe steps, as it does from a fitted picture among several. */
interface Gesture {
  readonly at: ReadonlyMap<number, Point>;
  readonly start: Point;
  readonly on: Element;
  readonly moved: boolean;
  readonly pinch?: { readonly mid: Point; readonly span: number };
  readonly pinched: boolean;
  readonly swipes: boolean;
}

/** The middle of the first two pointers down, and how far apart they are. */
function pinchOf(at: ReadonlyMap<number, Point>): Gesture["pinch"] {
  const [a, b] = [...at.values()];
  if (!a || !b) return undefined;
  return {
    mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    span: Math.hypot(b.x - a.x, b.y - a.y),
  };
}

/** `now` zoomed by `factor` about the point `at`, which stays where it is;
 * never past a quarter of the fitted scale out, or sixteen times it in. */
function zoomed(now: Placement, factor: number, at: { x: number; y: number }, fit: number) {
  const scale = Math.min(Math.max(now.scale * factor, fit / 4), fit * 16);
  const ratio = scale / now.scale;
  return { scale, x: at.x - (at.x - now.x) * ratio, y: at.y - (at.y - now.y) * ratio };
}

/** An image or a diagram, large, over the conversation: it opens fitted to
 * the view, a picture never past its own size, which only blurs it, a
 * diagram's drawing as large as the view (`grows`); the wheel zooms where
 * the pointer is and a drag pans; two fingers pinch about the point between
 * them; focused, the arrows pan and + and − zoom. One of several (`onStep`)
 * steps to the one before or after by Left and Right, or a sideways swipe,
 * while it is fitted. Its close control, Escape, or a click outside it or on
 * the view around it, closes it. */
export function LargeView({
  src,
  alt,
  width,
  grows = false,
  onStep,
  onError,
  onClose,
}: {
  src: string;
  alt: string;
  /** Its width at scale 1, for an image with none of its own (a diagram's SVG). */
  width?: number;
  /** A drawing that stays sharp at any size, so it opens as large as the view. */
  grows?: boolean;
  /** Shows the one before (-1) or after (1) in place of this one. */
  onStep?(by: -1 | 1): void;
  /** Its picture didn't load: what holds it shows words in its place. */
  onError?(): void;
  onClose(): void;
}) {
  const stage = useRef<HTMLDivElement | null>(null);
  // Fitted to the picture it was placed for: another one shown is placed anew.
  const [placed, setPlacement] = useState<Placement & { src: string }>();
  const placement = placed?.src === src ? placed : undefined;
  const fit = useRef(1);
  const gesture = useRef<Gesture>(undefined);

  const zoom = (factor: number) => {
    const box = stage.current;
    const centre = { x: (box?.clientWidth ?? 0) / 2, y: (box?.clientHeight ?? 0) / 2 };
    setPlacement((now) => now && { ...now, ...zoomed(now, factor, centre, fit.current) });
  };
  const pan = (dx: number, dy: number) =>
    setPlacement((now) => now && { ...now, x: now.x + dx, y: now.y + dy });

  // React listens to the wheel passively; zooming must keep the page from scrolling.
  const view = useCallback((element: HTMLDivElement | null) => {
    stage.current = element;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const at = { x: event.clientX - box.left, y: event.clientY - box.top };
      const factor = Math.exp(-event.deltaY * 0.0015);
      setPlacement((now) => now && { ...now, ...zoomed(now, factor, at, fit.current) });
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);

  const fitted = (event: SyntheticEvent<HTMLImageElement>) => {
    const image = event.currentTarget;
    const box = stage.current;
    if (!box || !image.offsetWidth || !image.offsetHeight) return;
    const scale = Math.min(
      box.clientWidth / image.offsetWidth,
      box.clientHeight / image.offsetHeight,
      grows ? Number.POSITIVE_INFINITY : 1,
    );
    fit.current = scale;
    setPlacement({
      src,
      scale,
      x: (box.clientWidth - image.offsetWidth * scale) / 2,
      y: (box.clientHeight - image.offsetHeight * scale) / 2,
    });
  };

  // Fitted, the whole picture is in view: Left and Right step, where there are others.
  const steps = onStep && (!placement || placement.scale === fit.current) ? onStep : undefined;

  /** Where a pointer is on the view. */
  const pointAt = (event: ReactPointerEvent<HTMLDivElement>): Point => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = pointAt(event);
    const now = gesture.current;
    if (!now) {
      gesture.current = {
        at: new Map([[event.pointerId, point]]),
        start: point,
        on: event.target as Element,
        moved: false,
        pinched: false,
        swipes: steps !== undefined,
      };
      return;
    }
    // Another finger: a pinch starts from where both are, so nothing jumps.
    const at = new Map(now.at).set(event.pointerId, point);
    const pinch = pinchOf(at);
    gesture.current = { ...now, at, moved: true, pinched: true, ...(pinch ? { pinch } : {}) };
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const now = gesture.current;
    const was = now?.at.get(event.pointerId);
    if (!now || !was) return;
    const point = pointAt(event);
    const at = new Map(now.at).set(event.pointerId, point);
    const pinch = pinchOf(at);
    if (pinch && now.pinch) {
      // Moved as the middle moved, and zoomed about it as the span changed.
      const from = now.pinch;
      const factor = from.span > 0 && pinch.span > 0 ? pinch.span / from.span : 1;
      setPlacement(
        (shown) =>
          shown && {
            ...shown,
            ...zoomed(
              {
                ...shown,
                x: shown.x + pinch.mid.x - from.mid.x,
                y: shown.y + pinch.mid.y - from.mid.y,
              },
              factor,
              pinch.mid,
              fit.current,
            ),
          },
      );
      gesture.current = { ...now, at, pinch };
      return;
    }
    const moved =
      now.moved || Math.abs(point.x - now.start.x) + Math.abs(point.y - now.start.y) > MOVED_PX;
    gesture.current = { ...now, at, moved };
    // A fitted picture among several waits for the swipe's end; any other pans.
    if (!now.swipes || now.pinched) pan(point.x - was.x, point.y - was.y);
  };
  const up = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const now = gesture.current;
    if (!now?.at.has(event.pointerId)) return;
    const at = new Map(now.at);
    at.delete(event.pointerId);
    if (at.size > 0) {
      const { pinch: _ended, ...rest } = now;
      const pinch = pinchOf(at);
      gesture.current = { ...rest, at, ...(pinch ? { pinch } : {}) };
      return;
    }
    gesture.current = undefined;
    if (cancelled) return;
    const point = pointAt(event);
    const dx = point.x - now.start.x;
    const dy = point.y - now.start.y;
    if (now.swipes && !now.pinched && Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(dy))
      return onStep?.(dx < 0 ? 1 : -1);
    // The pointer is held by the view: where it went down says what was clicked.
    if (!now.moved && now.on === event.currentTarget) onClose();
  };
  const keys = new Map<string, () => void>([
    ["ArrowLeft", () => (steps ? steps(-1) : pan(PAN_STEP, 0))],
    ["ArrowRight", () => (steps ? steps(1) : pan(-PAN_STEP, 0))],
    ["ArrowUp", () => pan(0, PAN_STEP)],
    ["ArrowDown", () => pan(0, -PAN_STEP)],
    ["+", () => zoom(ZOOM_STEP)],
    ["=", () => zoom(ZOOM_STEP)],
    ["-", () => zoom(1 / ZOOM_STEP)],
  ]);

  return (
    <ModalBackdrop onClose={onClose}>
      {/* Its close control, the one thing in it to tab to, takes the focus as it opens. */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label={alt}
        tabIndex={-1}
        className="matter-conversation conversation-viewer"
        onKeyDown={(event) => {
          const key = keys.get(event.key);
          if (!key) return;
          event.preventDefault();
          key();
        }}
      >
        <div
          ref={view}
          className="conversation-viewer-stage"
          role="img"
          aria-label={alt}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={(event) => up(event, false)}
          onPointerCancel={(event) => up(event, true)}
        >
          <img
            src={src}
            alt=""
            width={width}
            draggable={false}
            onLoad={fitted}
            onError={onError}
            data-placed={placement ? "" : undefined}
            style={
              placement && {
                transform: `translate(${placement.x}px, ${placement.y}px) scale(${placement.scale})`,
              }
            }
          />
        </div>
        <div className="conversation-viewer-top">
          <Tooltip label="Close">
            <Button size="sm" icon={<Icon name="close" />} onClick={onClose} />
          </Tooltip>
        </div>
      </div>
    </ModalBackdrop>
  );
}
