import { createContext } from "react";
import type { QuarkConversationTarget } from "../sdk/conversations.ts";

import type { PageName } from "./frame.tsx";
import type { WindowLocation } from "./window-location.ts";

/** The window a quark's view is drawn in. Matter owns its location: it
 * provides this around every quark window, and the window `defineUi` in
 * `../sdk/ui.ts` makes draws the view's component at it. It sits in
 * `@matter/ui` because that is the module the shell and every quark renderer
 * share. */
export interface WindowRoute {
  /** The installed quark whose window this is, through nested cards' and
   * gluons' scopes too. Absent outside Matter's windows, as in a quark's tests. */
  readonly quark?: { readonly id: string; readonly installation: string };
  location: WindowLocation | null;
  navigate(location: WindowLocation): void;
  /** Brings the person to `location` in another of the quark's windows: one
   * already there comes forward, otherwise a new one opens there. `mini`
   * makes that window the small one floating above the others (one at a
   * time): a page its view draws moves there and back without loading again. */
  open(location: WindowLocation, options?: { readonly mini?: boolean }): void;
  /** Closes this window: a page it showed goes back to the place that asked
   * for it before. Absent outside Matter's window. */
  close?(): void;
  /** Names the window after what it shows at `at`; null gives it its quark's
   * name back. A name holds only while the window shows that place. Absent
   * outside Matter's window, as in a quark's own tests. */
  name?(name: string | null, at: WindowLocation): void;
  /** `AgentConversation` draws `conversation` here, until the function it
   * answers is called: a card for it stays away while this window is in
   * front, in the hand at the `page` that draws it, and its Open comes back
   * to this place. Absent outside Matter's window. */
  drawn?(conversation: QuarkConversationTarget, page?: PageName): () => void;
}

export const WindowRouteContext = createContext<WindowRoute | null>(null);

/** The window's places, as its view moves them: `defineUi`'s view provides
 * it, and a card or a gluon Matter draws has none (`ViewSlot`). Shared by the
 * page and every quark, as the route is, so what Matter's slot says reaches
 * a quark's bundled hooks. */
export interface Places {
  place(view: string, params: unknown): WindowLocation;
  navigate(view: string, params: unknown): void;
  open(view: string, params: unknown, options?: { readonly mini?: boolean }): void;
}
export const PlacesContext = createContext<Places | null>(null);
