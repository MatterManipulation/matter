// @vitest-environment jsdom
// Where the keys go around Matter's web pages (`pageFocus`), with the focus
// traffic Electron makes between the window and a guest it focused.
import { afterEach, expect, test } from "vitest";
import { pageFocus } from "../src/renderer/page-focus.ts";
import type { Ask, Page } from "../src/renderer/page-frame.ts";

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  document.body.replaceChildren();
});

/** A holder's window with its control and a pane that shows a page, and
 * the page's owner's window with the place it shows the page at otherwise. */
function scene() {
  const window = (id: string) => {
    const element = document.createElement("section");
    element.dataset.windowId = id;
    const title = document.createElement("button");
    title.className = "floating-window-drag";
    element.append(title);
    document.body.append(element);
    return element;
  };
  const holder = window("holder");
  const other = document.createElement("button");
  other.id = "other";
  const pane = document.createElement("div");
  holder.append(other, pane);
  const ownerSlot = document.createElement("div");
  window("owner").append(ownerSlot);
  const layer = document.createElement("div");
  const frame = document.createElement("div");
  const webview = document.createElement("div");
  webview.tabIndex = -1;
  const [before, after, turn, over] = ["div", "div", "div", "div"].map((tag) =>
    document.createElement(tag),
  );
  frame.append(
    before as HTMLElement,
    webview,
    turn as HTMLElement,
    over as HTMLElement,
    after as HTMLElement,
  );
  layer.append(frame);
  document.body.append(layer);
  const ask = (slot: HTMLElement): Ask => ({ slot, options: {}, told: () => {} }) as Ask;
  const atPane = ask(pane);
  const atOwner = ask(ownerSlot);
  let shownAt = atPane;
  const page = {
    frame,
    webview,
    edges: [before, after],
    turn,
    over,
    attached: true,
  } as unknown as Page;
  const focus = pageFocus(layer, {
    all: () => [page],
    showing: () => shownAt,
    reach: () => shownAt,
  });
  stop = focus.listen(
    { entered: () => {}, givingBack: (give) => give() },
    { onFocusBack: () => () => {} },
  );
  return {
    other,
    webview,
    page,
    /** The holder drops its pane: the page shows in its owner's window again. */
    drop() {
      shownAt = atOwner;
      focus.changed(page);
    },
  };
}

test("a page the person pressed into, its guest's focus coming and going, gives the keys back to the control they were at when the pane showing it goes", () => {
  const { other, webview, drop } = scene();
  other.focus();
  // The press: the guest takes the focus, Electron then moves it through the
  // window and back, leaving nothing focused for a moment.
  webview.focus();
  webview.blur();
  expect(document.activeElement).toBe(document.body);
  webview.focus();
  drop();
  expect(document.activeElement).toBe(other);
});

test("with no focus traffic, the keys go back there too", () => {
  const { other, webview, drop } = scene();
  other.focus();
  webview.focus();
  drop();
  expect(document.activeElement).toBe(other);
});
