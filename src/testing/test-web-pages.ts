// A stand-in for Matter's web pages (`WebPagesContext`) in a window test:
// keeps who asked for each handle's page and answers as Matter does. The place
// that asked last to show a page has it ("here", with the page's layer to draw
// over it), the others are told it shows elsewhere, one that asked to keep it
// out of sight shows nothing, and when `unavailable` is set every place is
// told `{ kind: "nowhere", says }`. `focusRequests` ignores slots under an
// inert or hidden ancestor or covered by an overlay; `end(handle)` ends the
// guest as Matter does when a guest is destroyed.
import {
  WebPagesContext,
  type WebPagesHost,
  type WebPlaceOptions,
  type WebPlaceState,
} from "@matter/ui/host";
import { createElement, type ReactElement, type ReactNode } from "react";

/** How a place asking for a web page stands. */
export type TestWebPlaceKind = "here" | "elsewhere" | "out of sight" | "unavailable";

export interface TestWebPagesOptions {
  /** What another place is told when a page shows elsewhere; "Shown elsewhere" by default. */
  readonly elsewhere?: string;
  /** When set, no web page can show on this device (as on a phone or browser
   * page): every surface is told `{ kind: "nowhere", says }`. */
  readonly unavailable?: string;
}

interface Ask {
  readonly handle: string;
  readonly slot: HTMLElement;
  options: WebPlaceOptions;
  readonly told: (state: WebPlaceState) => void;
}

const inReach = (slot: HTMLElement) => !slot.closest("[inert]") && !slot.closest("[hidden]");

/**
 * Stand-in for Matter's web pages host in a window test: `wrap(children)`
 * decorates views that render `<WebSurface>`; `places(handle)` lists each
 * active place's standing in order, `handles()` lists requested handles,
 * `over(handle)` returns text drawn over a page's layer, `focusRequests`
 * records accepted focus requests (ignoring inert/hidden/covered slots), and
 * `end(handle)` ends a guest page.
 */
export function testWebPages(options: TestWebPagesOptions = {}) {
  const saysElsewhere = options.elsewhere ?? "Shown elsewhere";
  const unavailable = options.unavailable;
  /** Asks in the order made; a place shown again goes last. */
  let asks: Ask[] = [];
  const focusRequests: string[] = [];
  /** Each page's layer, in the document, apart from every window. */
  const layers = new Map<string, HTMLElement>();
  const layerOf = (handle: string) => {
    const made = layers.get(handle) ?? document.createElement("div");
    if (!layers.has(handle)) {
      layers.set(handle, made);
      document.body.append(made);
    }
    return made;
  };
  const dropLayer = (handle: string) => {
    layers.get(handle)?.remove();
    layers.delete(handle);
  };
  const showing = (handle: string) =>
    unavailable !== undefined
      ? undefined
      : asks.findLast((each) => each.handle === handle && !each.options.outOfSight);
  const tell = (handle: string) => {
    if (unavailable !== undefined) {
      for (const each of asks.filter((one) => one.handle === handle))
        each.told({ kind: "nowhere", says: unavailable });
      return;
    }
    const shows = showing(handle);
    for (const each of asks.filter((one) => one.handle === handle))
      each.told(
        each.options.outOfSight
          ? { kind: "outOfSight" }
          : each === shows
            ? { kind: "here", over: layerOf(handle) }
            : { kind: "elsewhere", says: saysElsewhere },
      );
  };
  const host: WebPagesHost = {
    // A window test puts no focus in a page: none is ever in one.
    focused: () => undefined,
    ask(handle, slot, initial, told) {
      const ask: Ask = { handle, slot, options: initial, told };
      asks.push(ask);
      tell(handle);
      return {
        set: (next) => {
          if (!asks.includes(ask)) return;
          ask.options = next;
          tell(handle);
        },
        show: () => {
          if (!asks.includes(ask)) return;
          asks = [...asks.filter((each) => each !== ask), ask];
          tell(handle);
        },
        focus: () => {
          if (showing(handle) === ask && !ask.options.cover && inReach(ask.slot))
            focusRequests.push(handle);
        },
        release: () => {
          asks = asks.filter((each) => each !== ask);
          if (!asks.some((each) => each.handle === handle)) dropLayer(handle);
          tell(handle);
        },
      };
    },
  };
  return {
    /** How each active place asked for `handle` stands, in the order asked. */
    places: (handle: string): readonly TestWebPlaceKind[] =>
      asks
        .filter((each) => each.handle === handle)
        .map((each) =>
          unavailable !== undefined
            ? "unavailable"
            : each.options.outOfSight
              ? "out of sight"
              : each === showing(handle)
                ? "here"
                : "elsewhere",
        ),
    /** The handles asked for, each once. */
    handles: (): readonly string[] => [...new Set(asks.map((each) => each.handle))],
    /** What is drawn over `handle`'s page, as text. */
    over: (handle: string): string => layers.get(handle)?.textContent ?? "",
    /** Handles whose page received an accepted focus request, in order. */
    focusRequests: focusRequests as readonly string[],
    /** Ends `handle`'s guest page, notifying every active surface with `ended`. */
    end: (handle: string): void => {
      const ending = asks.filter((each) => each.handle === handle);
      asks = asks.filter((each) => each.handle !== handle);
      dropLayer(handle);
      for (const each of ending) each.told({ kind: "ended" });
    },
    /** Decorates `children` with this web pages host. */
    wrap: (children: ReactNode): ReactElement =>
      createElement(WebPagesContext.Provider, { value: host }, children),
  };
}
