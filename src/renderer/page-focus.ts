import type { DesktopBridge } from "../sdk/desktop.ts";
import { focusBack, windowTitle } from "../ui/focus-back.ts";
import { tabStops } from "../ui/tab-stops.ts";
import type { Ask, Page } from "./page-frame.ts";

/** What the focus asks of the shell around the pages. */
interface FocusShell {
  /** Focus entered the guest or what its showing place draws over it. */
  entered(place: Ask, fromGuest: boolean): void;
  /** Runs a focus Matter gives back, which leaves every window where it is. */
  givingBack(focus: () => void): void;
}

/** A page's stops that only pass the focus on. */
const passing = (page: Page | undefined) => (page ? [...page.edges, page.turn] : []);

/** Tab left `page` past `edge`, one of its ends: on to the stop beside
 * `slot`, the place showing it, from there in Tab's direction around the
 * document's end: the first that takes the focus, as a stop may turn out
 * unable to. None takes it: the edge lets it go. */
function tabOut(layer: HTMLElement, slot: HTMLElement | undefined, page: Page, edge: HTMLElement) {
  const stops = tabStops(document.body).filter(
    (stop) => !layer.contains(stop) && !slot?.contains(stop) && stop.checkVisibility(),
  );
  const after = (stop: HTMLElement) =>
    !!slot && !!(slot.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING);
  const onward = [...stops.filter(after), ...stops.filter((stop) => !after(stop))];
  const order = edge === page.edges[0] ? onward.reverse() : onward;
  for (const stop of order) {
    stop.focus();
    if (document.activeElement === stop) return;
  }
  edge.blur();
}

/** The last stop of what `page`'s place draws over it, where Tab reached its
 * slot backward, from a stop after it outside the pages; else none. */
function backwardInto(layer: HTMLElement, page: Page, { target, relatedTarget }: FocusEvent) {
  const backward =
    relatedTarget instanceof Node &&
    !layer.contains(relatedTarget) &&
    !!((target as Node).compareDocumentPosition(relatedTarget) & Node.DOCUMENT_POSITION_FOLLOWING);
  return backward ? tabStops(page.over).findLast((stop) => stop.checkVisibility()) : undefined;
}

/**
 * Where the focus goes around Matter's web pages, whose guests sit outside
 * every window in the document.
 *
 * - A page that takes the focus by itself (a press in it, the person's or a
 *   command's) raises its window, unless it may not keep it: its place covers
 *   it, is out of reach or isn't drawn, as in a window put away, or no
 *   place shows it. Then the focus goes back where the person was, as it
 *   does when a page holding it stops being allowed to.
 * - The showing slot is the page's stop in Tab's order and passes the focus
 *   on. Tab past either end of the page lands on one of its edges, which
 *   hands the focus to the stop beside the slot. What the place draws over
 *   the page comes after the page, and before it going back.
 *
 * A guest's own `focus` and `blur` say only that it took or lost the focus by
 * itself: one given the focus from here, or left by Tab, says nothing.
 */
export function pageFocus(
  layer: HTMLElement,
  pages: {
    all(): Iterable<Page>;
    showing(page: Page): Ask | undefined;
    /** The place a page is in reach at (`webPages`). */
    reach(page: Page): Ask | undefined;
  },
) {
  /** The shell, while the focus is heard. */
  let shell: FocusShell | undefined;
  /** Where the person's focus last was, but for the edges, which only pass it on. */
  let person: WeakRef<HTMLElement> | undefined;
  /** The page the person's focus is in: its edges are in Tab's order, and no
   * other's, so Tab past its end lands on one and from anywhere else never does. */
  let holder: Page | undefined;
  /** The place that page showed at as the focus went into it. */
  let heldAt: Ask | undefined;
  /** Where the person's focus was before it went into a page, and the window
   * of the place it went in at: where it goes back to. */
  let before: {
    page?: WeakRef<Page>;
    focus?: WeakRef<HTMLElement>;
    window?: WeakRef<Element>;
  } = {};
  const pageOf = (target: EventTarget | null) =>
    [...pages.all()].find((page) => target instanceof Node && page.frame.contains(target));
  const remember = (target: EventTarget | null) => {
    if (!(target instanceof HTMLElement) || target === document.body) return;
    if (passing(pageOf(target)).some((each) => each === target)) return;
    person = new WeakRef(target);
  };
  const hold = (page: Page | undefined) => {
    for (const each of passing(holder)) each.tabIndex = -1;
    if (page !== holder) heldAt = page && pages.showing(page);
    if (page && page !== holder) {
      const window = heldAt?.slot.closest("[data-window-id]");
      // Back in the page the person's focus was last in, as after its guest's
      // own focus traffic left nothing focused for a moment: where they were
      // before they went into it still stands.
      const at = person?.deref();
      const again = before.page?.deref() === page && !!at && page.frame.contains(at);
      before = {
        page: new WeakRef(page),
        focus: again ? before.focus : person,
        window: window ? new WeakRef(window) : undefined,
      };
    }
    holder = page;
    for (const each of passing(holder)) each.tabIndex = 0;
  };
  /** Whether a page may keep the focus: it is in reach, at a place that
   * doesn't cover it. */
  const keeps = (page: Page) => {
    const place = pages.reach(page);
    return place !== undefined && !place.options.cover;
  };
  /** Gives a page the person's keys, where it may hold them and has a guest to. */
  const enter = (page: Page) => {
    if (!keeps(page) || !page.attached) return;
    // Held first: its guest's own word that it took the focus is then no news.
    hold(page);
    page.webview.focus();
    remember(page.webview);
  };
  /** Where the focus may go back to from `page`, in turn: where the person
   * was; where they were before they went into the page, where that is the
   * page itself; and the title of the window they used it in, as when what
   * they were at went with the place. */
  const backFrom = (page: Page): HTMLElement[] => {
    const held = holder === page;
    const window = held ? before.window?.deref() : undefined;
    return [
      person?.deref(),
      held ? before.focus?.deref() : undefined,
      window ? windowTitle(window) : undefined,
    ].filter((each): each is HTMLElement => !!each?.isConnected && !page.frame.contains(each));
  };
  /** Takes the focus from a page that may not keep it, back to the first of
   * `backFrom` that takes it: another page through `enter`, as a guest takes
   * the focus only after this returns and must not then count as taking it
   * by itself. */
  const giveBack = (page: Page) =>
    shell?.givingBack(() => {
      for (const back of backFrom(page)) {
        const other = pageOf(back);
        if (other && other.webview === back) enter(other);
        else focusBack(back);
        const now = document.activeElement;
        if (now !== page.webview && now !== document.body) break;
      }
      if (document.activeElement === page.webview) page.webview.blur();
      if (holder === page) hold(undefined);
    });
  /** Tab left the page past one of its ends: on to the stop beside its slot. */
  const leave = (page: Page, edge: HTMLElement) =>
    tabOut(layer, pages.showing(page)?.slot, page, edge);
  /** Tab reached the stop between the guest and what its place draws over it:
   * out of the page's end, on into that, or past it where there is none;
   * back out of what is drawn over it, into the page. */
  const turn = (page: Page, from: EventTarget | null) => {
    if (from instanceof Node && page.over.contains(from)) return enter(page);
    const first = tabStops(page.over).find((stop) => stop.checkVisibility());
    if (first) first.focus();
    else leave(page, page.edges[1]);
  };
  // The showing slot is its page's stop in Tab's order, and passes the focus
  // on: to the page, or reached backward, from a stop after it, to the last
  // of what the place draws over the page.
  const focusin = (event: FocusEvent) => {
    const shown = [...pages.all()].find((page) => pages.showing(page)?.slot === event.target);
    if (shown) {
      const last = backwardInto(layer, shown, event);
      return last ? last.focus() : enter(shown);
    }
    // Where the focus is now: a handler before this one may have moved it on.
    remember(document.activeElement);
    hold(pageOf(document.activeElement));
  };
  const entered = (page: Page, target: EventTarget | null) => {
    // A page Matter's page gave the focus to holds it already when its guest says so.
    const taken = holder !== page;
    hold(page);
    if (target === page.webview && !keeps(page)) return giveBack(page);
    // The guest, its cover or what its place draws over it: the window's own.
    const place = pages.showing(page);
    if (place && taken) shell?.entered(place, target === page.webview);
  };
  // `focus` doesn't bubble: heard on its way down.
  const focused = ({ target, relatedTarget }: FocusEvent) => {
    const page = pageOf(target);
    if (!page) return;
    const edge = page.edges.find((each) => each === target);
    if (edge) return leave(page, edge);
    if (target === page.turn) return turn(page, relatedTarget);
    entered(page, target);
  };
  // Native guest input can blur this window without a focus event on the
  // webview tag. Its active element identifies the guest that took focus.
  const guestFocused = () => {
    const target = document.activeElement;
    const page = pageOf(target);
    if (page && target === page.webview) entered(page, target);
  };
  // A guest that lost the focus to nothing in Matter's page, as to its
  // background, is heard only here. The stop between the guest and what is
  // drawn over it only passes the focus on, inside the page: its blur says nothing.
  const blurred = ({ target }: FocusEvent) => {
    const page = pageOf(target);
    if (!page || page !== holder || target === page.turn) return;
    if (!page.frame.contains(document.activeElement)) hold(undefined);
  };
  return {
    enter,
    /** A page's places, their options, their reach or the host's layout
     * changed: it gives the focus up if it holds it and may no longer keep
     * it, or shows at another place now. */
    changed(page: Page) {
      if (document.activeElement !== page.webview) return;
      // Shown at another place than the person was in, it would take their
      // keys to a window nobody brought forward.
      if (!keeps(page) || (page === holder && pages.showing(page) !== heldAt)) giveBack(page);
    },
    /** Hears the focus around the pages until the answer is called. */
    listen(to: FocusShell, web: Pick<DesktopBridge["web"], "onFocusBack">): () => void {
      shell = to;
      remember(document.activeElement);
      document.addEventListener("focusin", focusin);
      layer.addEventListener("focus", focused, true);
      layer.addEventListener("blur", blurred, true);
      window.addEventListener("blur", guestFocused);
      // Where Matter's page heard no focus event, main says so once the person types.
      const stopFocusBack = web.onFocusBack((handle) => {
        const page = [...pages.all()].find((each) => each.handle === handle);
        if (page && !keeps(page)) giveBack(page);
      });
      return () => {
        stopFocusBack();
        layer.removeEventListener("blur", blurred, true);
        window.removeEventListener("blur", guestFocused);
        layer.removeEventListener("focus", focused, true);
        document.removeEventListener("focusin", focusin);
        hold(undefined);
        shell = undefined;
      };
    },
  };
}
