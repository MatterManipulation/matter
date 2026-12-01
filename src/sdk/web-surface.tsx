import { Button } from "@matter/ui";
import {
  QuarkScopeContext,
  WebPagesContext,
  type WebPlace,
  type WebPlaceState,
} from "@matter/ui/host";
import type { ReactNode, Ref, RefObject } from "react";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { scopeMark } from "./quark-scope.ts";
import type { WebHandle } from "./web.ts";

/** What a place asks of its page: how it is named, covered and seen. */
interface PlaceOptions {
  label?: string;
  cover?: { label: string };
  outOfSight?: boolean;
}

/** The place `slot` holds for `handle`'s page while it is drawn, and what
 * Matter answers of it; each option a change in which tells the place. */
function useWebPlace(
  handle: WebHandle,
  slot: RefObject<HTMLDivElement | null>,
  { label, cover, outOfSight }: PlaceOptions,
) {
  const pages = useContext(WebPagesContext);
  const place = useRef<WebPlace>(undefined);
  const [state, setState] = useState<WebPlaceState>();
  const covered = cover?.label;
  const options = useEffectEvent(() => ({
    label,
    cover: covered === undefined ? undefined : { label: covered },
    outOfSight,
  }));
  useLayoutEffect(() => {
    if (!slot.current || !pages) return;
    const asked = pages.ask(handle, slot.current, options(), setState);
    place.current = asked;
    return () => {
      place.current = undefined;
      asked.release();
    };
  }, [pages, handle, slot]);
  // Each is read through `options`; a change in one is what tells the place.
  useLayoutEffect(() => place.current?.set(options()), [label, covered, outOfSight]);
  return { place, state };
}

/** Where the page shows instead, with the way to bring it here. */
function Elsewhere({ says, show }: { says: string; show: () => void }) {
  return (
    <div className="matter-web-surface-elsewhere">
      <span>{says}</span>
      <Button size="sm" onClick={show}>
        Show here
      </Button>
    </div>
  );
}

export interface WebSurfaceRef {
  /** Gives the page the person's keys, if it shows here and isn't covered. */
  focus(): void;
}

/**
 * A place for a web surface's page. Matter keeps one live page for each
 * handle, and draws it over the place that asked for it last: draw a
 * `WebSurface` wherever the page may show, and it moves between them without
 * loading again. A place the page has left says where it shows, with Show
 * here; one in a page that can't show it, as a browser on another device,
 * says where it shows. When the place showing it goes, the page goes back to the one that
 * asked before; with none it rests out of sight until its handle closes: its
 * scripts run on, but it draws nothing and can't be pictured. `outOfSight` keeps
 * it drawn at this place without showing it, as for a page an agent works in
 * out of the person's sight: it isn't seen and takes no input, and never
 * takes the page from a place that shows it, though it draws the page while
 * that place's window is put away, so a preview can picture it.
 *
 * `children` are drawn over the page while it shows here, in its box: the
 * page is above everything else its window draws, but the window's dialogs.
 * With `cover`, a clear cover over the page takes the person's pointer, wheel
 * and keys: each reaches main as their own input, which moves the surface's
 * revision on at once, and the page never keeps the window's focus.
 *
 * A page that draws no background of its own shows the window behind it: give
 * it a fill in CSS (`className`) where it should have one. Size it as any
 * block; it fills what it is given. After the surface's guest has ended with
 * its handle alive (`crashed: "unreachable"`), a new `key` asks for a new one.
 */
export function WebSurface({
  handle,
  label,
  cover,
  outOfSight,
  onShown,
  className,
  children,
  ref,
}: {
  handle: WebHandle;
  /** How assistive technology names it: the page's title, say. */
  label?: string;
  /** Covers the page, named for assistive technology. */
  cover?: { label: string };
  /** Keeps the page drawn here, not seen, instead of showing it. */
  outOfSight?: boolean;
  /** Whether this place shows the page now. */
  onShown?: (shown: boolean) => void;
  className?: string;
  children?: ReactNode;
  ref?: Ref<WebSurfaceRef>;
}) {
  const quark = useContext(QuarkScopeContext);
  const slot = useRef<HTMLDivElement>(null);
  const { place, state } = useWebPlace(handle, slot, { label, cover, outOfSight });
  // Unknown until Matter has answered the ask.
  const here = state && state.kind === "here";
  const tell = useEffectEvent((shown: boolean) => onShown?.(shown));
  useEffect(() => {
    if (here !== undefined) tell(here);
  }, [here]);
  useImperativeHandle(ref, () => ({ focus: () => place.current?.focus() }), [place]);
  return (
    <div ref={slot} className={["matter-web-surface", className].filter(Boolean).join(" ")}>
      {state?.kind === "elsewhere" && (
        <Elsewhere says={state.says} show={() => place.current?.show()} />
      )}
      {state?.kind === "nowhere" && (
        <div className="matter-web-surface-elsewhere">
          <span>{state.says}</span>
        </div>
      )}
      {state?.kind === "here" &&
        createPortal(
          <div className="matter-web-surface-over" {...(quark ? scopeMark(quark.id) : {})}>
            {children}
          </div>,
          state.over,
        )}
    </div>
  );
}
