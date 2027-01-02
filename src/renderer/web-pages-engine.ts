import type { WebPagesHost, WebPlace, WebPlaceState } from "@matter/ui/host";
import type { DesktopBridge } from "../sdk/desktop.ts";
import type { PagePress } from "../sdk/shortcuts.ts";
import type { WebHandle } from "../sdk/web.ts";
import { pageFocus } from "./page-focus.ts";
import { type Ask, makePage, type Page } from "./page-frame.ts";
import { isDrawn } from "./page-placement.ts";
import { asking, drawnAt, released, showingAt, shownWhere } from "./web-asks.ts";
import type { WindowId } from "./window-area.ts";
import { WINDOW_BAND } from "./window-bands.ts";

/** A window as the host draws it now. */
export interface ShownWindow {
  id: WindowId;
  title: string;
  band: number;
}

/** What Matter's shell does for its pages. */
export interface PagesShell {
  /** Focus entered this window's guest or content drawn over it. */
  focusEntered(window: WindowId, fromGuest: boolean): void;
  /** Runs a focus Matter gives back, which leaves every window where it is. */
  givingBack(focus: () => void): void;
  /** One of Matter's shortcuts, pressed in the page showing at `slot`. */
  shortcut(press: PagePress, slot: HTMLElement): void;
}

const sameState = (a: WebPlaceState | undefined, b: WebPlaceState) =>
  (a?.kind === "here" && b.kind === "here" && a.over === b.over) ||
  (a?.kind === "elsewhere" && b.kind === "elsewhere" && a.says === b.says) ||
  (a?.kind === "outOfSight" && b.kind === "outOfSight");

/** A slot that shows no page owns none, and is no stop in Tab's order. */
const undress = (slot: HTMLElement) => {
  slot.removeAttribute("tabindex");
  slot.removeAttribute("aria-owns");
};

/** The showing place's (`shower`) name for the page and its cover. Its slot
 * owns the page, which sits elsewhere in the document: for a screen reader
 * and an agent's read of the window (`aria-owns`), and as the page's stop
 * in Tab's order. */
function dressSlots(page: Page, shower: Ask | undefined) {
  const { label, cover } = shower?.options ?? {};
  for (const { slot } of page.asks) {
    if (slot !== shower?.slot) undress(slot);
    else if (!cover && page.attached) slot.tabIndex = 0;
    else slot.removeAttribute("tabindex");
  }
  shower?.slot.setAttribute("aria-owns", page.frame.id);
  if (label) page.webview.title = label;
  else page.webview.removeAttribute("title");
  page.cover.hidden = !cover;
  if (cover) page.cover.setAttribute("aria-label", cover.label);
}

/** A place's lease on `page`, through `change`, which applies the page's
 * new asks: it acts while the page still has it, not once released, nor
 * once the page ended. */
function lease(
  page: Page,
  ask: Ask,
  change: (asks: readonly Ask[]) => void,
  enter: () => void,
): WebPlace {
  const held = () => page.asks.includes(ask);
  return {
    set(options) {
      ask.options = options;
      if (held()) change(page.asks);
    },
    show() {
      if (held()) change(asking(page.asks, ask));
    },
    focus: enter,
    release() {
      if (!held()) return;
      undress(ask.slot);
      change(released(page.asks, ask));
    },
  };
}

/** What a place hears of its page: drawn out of sight there, shown there
 * (`shower`), or shown elsewhere, as `says` puts it. */
const placeState = (ask: Ask, page: Page, shower: Ask | undefined, says: () => string) =>
  ask.options.outOfSight
    ? ({ kind: "outOfSight" } as const)
    : ask === shower
      ? ({ kind: "here", over: page.over } as const)
      : ({ kind: "elsewhere", says: says() } as const);

/** The person's pointer, wheel and keys on a page's cover reach main as
 * their own input. */
function coverInputs(page: Page, web: DesktopBridge["web"]) {
  for (const [event, kind] of [
    ["pointerdown", "mouseDown"],
    ["wheel", "mouseWheel"],
    ["keydown", "keyDown"],
  ] as const)
    page.cover.addEventListener(
      event,
      () => void web.take({ handle: page.handle, kind }).catch(() => {}),
    );
}

/** A place goes out of reach, and comes back, with an ancestor's `inert` or
 * `hidden`, as its window's pages move and land (`data-page-moving`), or as it moves under one or out of it, which no ask says: its
 * page then does too, and gives up the focus (`settle`), until the answer
 * is called. */
function watchReach(layer: HTMLElement, pages: () => Iterable<Page>, settle: () => void) {
  const moved = (added: NodeList) =>
    [...pages()].some((page) =>
      page.asks.some(({ slot }) => [...added].some((node) => node.contains(slot))),
    );
  const reaches = new MutationObserver((changes) => {
    const matters = changes.some(({ type, target, addedNodes }) =>
      type === "childList" ? moved(addedNodes) : !layer.contains(target),
    );
    if (matters) settle();
  });
  reaches.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["inert", "hidden", "data-page-moving"],
  });
  return () => reaches.disconnect();
}

/**
 * Matter's web pages: one `<webview>` for each handle a place asked for, which
 * never moves in the document, so its page never loads again; its frame is
 * drawn over the place showing it. A page lives until main ends its guest;
 * places only say where it shows. Only `makePage` makes a surface's
 * `<webview>`, and only here, once per handle, so a handle can't have two.
 */
export function webPages(web: DesktopBridge["web"]) {
  const pages = new Map<WebHandle, Page>();
  const layer = document.createElement("div");
  let windows: ReadonlyMap<string, ShownWindow> = new Map();
  const windowAt = (slot: HTMLElement) =>
    windows.get(slot.closest<HTMLElement>("[data-window-id]")?.dataset.windowId ?? "");
  const outOfSight = (ask: Ask) => ask.options.outOfSight === true;
  /** The place a page is drawn at, and whether it shows it there (`drawnAt`). */
  const drawn = (page: Page) => drawnAt(page.asks, outOfSight, (ask) => isDrawn(ask.slot));
  const showing = (page: Page) => showingAt(page.asks, outOfSight);
  /** The place a page is in reach at: the one showing it, unless that place
   * is out of reach itself, under a window's dialog or a panel lying over its
   * layout's main area, or not drawn, as in a window put away. The page's
   * frame says so at each reading, so it is never behind what is decided from
   * this: out of reach, the pointer, the keys and a screen reader pass the
   * page by, with what its place draws over it. */
  const reach = (page: Page) => {
    const shower = showing(page);
    const at =
      shower && !shower.slot.closest("[inert]") && isDrawn(shower.slot) ? shower : undefined;
    page.frame.toggleAttribute("inert", !at);
    return at;
  };
  const focus = pageFocus(layer, { all: () => pages.values(), showing, reach });

  const remove = (page: Page) => {
    page.placement.stop();
    page.frame.remove();
    if (pages.get(page.handle) === page) pages.delete(page.handle);
  };
  let settling = false;
  /** Once what changed together has: tells main which pages a place asks for,
   * so a page that moves between places in one commit was shown throughout;
   * and takes the focus from a page that may no longer keep it. Not sooner:
   * React puts the focus back where it was when a place's going moved it. */
  const settle = () => {
    if (settling) return;
    settling = true;
    queueMicrotask(() => {
      settling = false;
      for (const page of [...pages.values()]) {
        const shown = page.asks.length > 0;
        if (shown !== page.reported) {
          page.reported = shown;
          void web.shown({ handle: page.handle, shown }).catch(() => {});
        }
        if (!shown && !page.attached) remove(page);
        else {
          // A place drawn or put away moves the page between places (`drawnAt`).
          place(page);
          reach(page);
          focus.changed(page);
        }
      }
    });
  };

  /** Tells each place what it holds: the page, or where it shows. */
  const tell = (page: Page) => {
    const shower = showing(page);
    const at = shower && windowAt(shower.slot);
    for (const ask of page.asks) {
      const state: WebPlaceState = placeState(ask, page, shower, () =>
        shownWhere(windowAt(ask.slot), at),
      );
      if (sameState(ask.heard, state)) continue;
      ask.heard = state;
      ask.told(state);
    }
  };
  /** Its slots dressed for the place showing it (`dressSlots`), and its reach. */
  const dress = (page: Page) => {
    dressSlots(page, showing(page));
    reach(page);
  };
  /** Over the place it is drawn at, just above that window or its dialog; resting with none. */
  const place = (page: Page) => {
    const at = drawn(page);
    const over = at?.ask.slot.closest(".matter-modal-backdrop") ? "sheetPage" : "page";
    page.placement.put(
      at && {
        slot: at.ask.slot,
        layer: (windowAt(at.ask.slot)?.band ?? WINDOW_BAND.base) + WINDOW_BAND[over],
        outOfSight: !at.seen,
      },
    );
  };

  const open = (handle: WebHandle): Page => {
    const page = makePage(handle);
    coverInputs(page, web);
    // Its slot takes Tab once there is a guest to pass the focus on to.
    page.webview.addEventListener("did-attach", () => dress(page));
    // Main ended its guest: the page is gone, and nothing asks again by itself.
    page.webview.addEventListener("destroyed", () => {
      for (const ask of page.asks) {
        undress(ask.slot);
        ask.told({ kind: "ended" });
      }
      page.asks = [];
      remove(page);
    });
    pages.set(handle, page);
    layer.append(page.frame);
    return page;
  };

  const host: WebPagesHost = {
    ask(handle, slot, options, told) {
      const page = pages.get(handle) ?? open(handle);
      const ask: Ask = { slot, options, told };
      const change = (asks: readonly Ask[]) => {
        page.asks = asks;
        tell(page);
        dress(page);
        place(page);
        settle();
      };
      change(asking(page.asks, ask));
      return lease(page, ask, change, () => {
        if (showing(page) === ask) focus.enter(page);
      });
    },
    focused() {
      const held = document.activeElement;
      const page = [...pages.values()].find((each) => each.frame.contains(held));
      return page && showing(page)?.slot;
    },
  };

  return {
    host,
    /** The host's layout changed: its windows, where they are and how they stack. */
    layout(shown: readonly ShownWindow[]) {
      windows = new Map(shown.map((window) => [window.id, window]));
      for (const page of pages.values()) {
        tell(page);
        place(page);
      }
      // A window put away takes its page out of reach, and its focus with it.
      settle();
    },
    /** Draws the pages in `home`, inside the workspace's stacking, and hears
     * what the person does around them, until the answer is called. */
    listen(home: HTMLElement, shell: PagesShell): () => void {
      home.append(layer);
      const stopFocus = focus.listen(
        {
          entered: (at, fromGuest) => {
            const window = windowAt(at.slot);
            if (window) shell.focusEntered(window.id, fromGuest);
          },
          givingBack: shell.givingBack,
        },
        web,
      );
      const scrolled = ({ target }: Event) => {
        for (const page of pages.values()) {
          const slot = drawn(page)?.ask.slot;
          if (slot && target instanceof Node && target.contains(slot)) place(page);
        }
      };
      document.addEventListener("scroll", scrolled, true);
      const stopReach = watchReach(layer, () => pages.values(), settle);
      // As it was while nothing listened, at once.
      settle();
      const stopShortcuts = web.onShortcut((handle, press) => {
        const page = pages.get(handle);
        const shower = page && showing(page);
        if (shower) shell.shortcut(press, shower.slot);
      });
      // A page being recorded says so on itself, wherever it shows.
      const stopRecording = web.onRecording((handle, recording) => {
        const page = pages.get(handle);
        if (!page) return;
        // Its words come with it, so a screen reader hears it start.
        page.recording.hidden = !recording;
        page.recording.textContent = recording ? "Recording" : "";
      });
      return () => {
        stopShortcuts();
        stopRecording();
        stopReach();
        document.removeEventListener("scroll", scrolled, true);
        stopFocus();
        for (const page of pages.values()) page.placement.stop();
        layer.remove();
      };
    },
  };
}
