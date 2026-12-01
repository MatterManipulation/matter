import type { WebPlaceOptions, WebPlaceState } from "@matter/ui/host";
import type { WebviewTag } from "electron";
import { type WebHandle, webSurfacePartition } from "../sdk/web.ts";
import { pagePlacement } from "./page-placement.ts";

/** One place's ask for a page, told apart by identity. */
export interface Ask {
  readonly slot: HTMLElement;
  options: WebPlaceOptions;
  readonly told: (state: WebPlaceState) => void;
  /** What it was last told, so it hears only a change. */
  heard?: WebPlaceState;
}

/** One live page, and the places asking for it. */
export interface Page {
  readonly handle: WebHandle;
  /** The box drawn over the place it shows at, which never moves in the document. */
  readonly frame: HTMLElement;
  readonly webview: WebviewTag;
  /** Over the guest while its place covers it: the person's input on it is theirs. */
  readonly cover: HTMLElement;
  /** Where the showing place draws its children, over the guest and its cover. */
  readonly over: HTMLElement;
  /** Says the page is being recorded, over everything its place draws:
   * Matter's, so no quark can hide it. */
  readonly recording: HTMLElement;
  /** Where Tab lands as it leaves the page, before and after it. */
  readonly edges: readonly [HTMLElement, HTMLElement];
  /** Where Tab lands between the guest and what the place draws over it. */
  readonly turn: HTMLElement;
  readonly placement: ReturnType<typeof pagePlacement>;
  /** The places asking, in the order they last asked (`web-asks.ts`). */
  asks: readonly Ask[];
  /** Whether main gave it a guest: one refused never ends, so it goes with its last place. */
  attached: boolean;
  /** Whether main last heard that a place asks. */
  reported: boolean;
}

const part = (tag: string, name: string) => {
  const element = document.createElement(tag);
  element.className = name;
  return element;
};
const edge = () => {
  const element = part("span", "matter-web-page-edge");
  element.tabIndex = -1;
  element.setAttribute("aria-hidden", "true");
  return element;
};

let made = 0;

/** A page for `handle`, with no place yet: its frame holds the one
 * `<webview>` the surface ever has, which main admits by its partition. */
export function makePage(handle: WebHandle): Page {
  const frame = part("div", "matter-web-page");
  // Named for the place showing it to own (`aria-owns`).
  frame.id = `matter-web-page-${++made}`;
  const webview = part("webview", "matter-web-page-guest") as WebviewTag;
  // The showing place's slot is its stop in Tab's order: the guest sits
  // elsewhere in the document.
  webview.tabIndex = -1;
  webview.setAttribute("partition", webSurfacePartition(handle));
  webview.setAttribute("src", "about:blank");
  // Not a control of its own: any press, wheel or key on it is the person's.
  const cover = part("section", "matter-web-page-cover");
  cover.tabIndex = -1;
  cover.hidden = true;
  const recording = part("span", "matter-web-page-recording");
  recording.setAttribute("role", "status");
  recording.hidden = true;
  const page: Page = {
    handle,
    frame,
    webview,
    cover,
    over: part("div", "matter-web-page-over"),
    recording,
    edges: [edge(), edge()],
    turn: edge(),
    placement: pagePlacement(frame),
    asks: [],
    attached: false,
    reported: false,
  };
  frame.append(page.edges[0], webview, cover, page.turn, page.over, recording, page.edges[1]);
  webview.addEventListener("did-attach", () => {
    page.attached = true;
  });
  return page;
}
