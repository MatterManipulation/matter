// Per-window route, places and optional quark scope shared by
// `testWindowPort().window` and `testPeers().window`: each drawn window owns
// its own location, navigation history and title changes; `at` sets its
// initial place and `navigate(at)` is the one entry point for later moves.
import type { WindowLocation } from "@matter/ui";
import {
  PlacesContext,
  QuarkScopeContext,
  type WindowRoute,
  WindowRouteContext,
} from "@matter/ui/host";
import {
  createElement,
  type ReactElement,
  type ReactNode,
  useMemo,
  useSyncExternalStore,
} from "react";
import { defineUi, type QuarkClient } from "../sdk/window.ts";

/** Quark identity supplied to hooks and conversation/draft parts in a window test. */
export interface TestQuarkScope {
  readonly id: string;
  readonly installation: string;
}

/** Options for drawing a window in `testWindowPort().window` or `testPeers().window`. */
export interface TestWindowOptions {
  /** Initial window location (`useNavigate`, `defineUi` places, `useWindowName`). */
  readonly at?: WindowLocation;
  /** Quark identity (`id`, `installation`) for parts that key drafts or state by installation. */
  readonly quark?: TestQuarkScope;
}

/** A navigation or open request made by a window under test. */
export interface TestWindowRequest extends WindowLocation {
  readonly how: "navigate" | "open";
  readonly mini?: true;
}

/** One drawn window's handle: its React element, current location, recorded
 * navigation requests and title changes, and `navigate(at)` to move it in place. */
export interface TestWindow<Request extends TestWindowRequest = TestWindowRequest> {
  readonly element: ReactElement;
  readonly location: WindowLocation | null;
  readonly navigationRequests: readonly Request[];
  readonly titleChanges: readonly (string | null)[];
  /** Moves this window to `at` in place without unmounting it (call inside `act`). */
  navigate(at: WindowLocation): void;
}

/** Wraps children in the SDK's run registry, as `defineUi` binds a part, so
 * standalone components under test can use `useLive`, `useCall` and `useRead`
 * directly. Taken through `defineUi` (its `Controller`, bound as any part is):
 * the kit shares `@matter/sdk/window` with a quark's window, and a module of
 * the SDK's own would be a second copy with a registry of its own. */
export const Bound = defineUi({
  Controller: ({ children }: { client: QuarkClient; children?: ReactNode }) => children,
}).Controller as unknown as (props: { client: QuarkClient; children?: ReactNode }) => ReactElement;

export interface RouteDriver<Request extends TestWindowRequest> {
  readonly navigationRequests: Request[];
  readonly navigate: (at: WindowLocation) => void;
  /** The window's handle, drawing `children` in it. */
  readonly window: (children: ReactNode, quark?: TestQuarkScope) => TestWindow<Request>;
}

/** One window's own route state: `initial` is its starting location, and later
 * moves go through `navigate` (from inside the view or from the test). */
export function routeDriver<Request extends TestWindowRequest>(
  initial: WindowLocation | undefined,
  record: (request: TestWindowRequest) => Request,
): RouteDriver<Request> {
  let current: WindowLocation | null = initial ?? null;
  const navigationRequests: Request[] = [];
  const titleChanges: (string | null)[] = [];
  const heard = new Set<() => void>();
  const notify = () => {
    for (const hear of [...heard]) hear();
  };
  const subscribe = (hear: () => void) => {
    heard.add(hear);
    return () => void heard.delete(hear);
  };
  const snapshot = () => current;
  const set = (next: WindowLocation) => {
    current = next;
    notify();
  };
  const move = (next: WindowLocation) => {
    navigationRequests.push(record({ ...next, how: "navigate" }));
    set(next);
  };
  const open = (next: WindowLocation, options?: { readonly mini?: boolean }) => {
    navigationRequests.push(
      record({
        ...next,
        ...(options?.mini ? { mini: true as const } : {}),
        how: "open",
      }),
    );
  };
  const name = (title: string | null) => {
    titleChanges.push(title);
  };
  return {
    navigationRequests,
    navigate: set,
    window: (children, quark) => {
      const routed = createElement(
        RouteWindow,
        { subscribe, snapshot, move, open, name },
        children,
      );
      return {
        element: quark
          ? createElement(QuarkScopeContext.Provider, { value: quark }, routed)
          : routed,
        get location() {
          return current;
        },
        navigationRequests,
        titleChanges,
        navigate: set,
      };
    },
  };
}

function RouteWindow({
  subscribe,
  snapshot,
  move,
  open,
  name,
  children,
}: {
  subscribe: (hear: () => void) => () => void;
  snapshot: () => WindowLocation | null;
  move: (next: WindowLocation) => void;
  open: (next: WindowLocation, options?: { readonly mini?: boolean }) => void;
  name: (title: string | null) => void;
  children?: ReactNode;
}) {
  const location = useSyncExternalStore(subscribe, snapshot);
  const route = useMemo(
    (): WindowRoute => ({ location, navigate: move, open, name }),
    [location, move, open, name],
  );
  const places = useMemo(
    () => ({
      place: (view: string, params: unknown): WindowLocation => ({ view, params }),
      navigate: (view: string, params: unknown) => move({ view, params }),
      open: (view: string, params: unknown, options?: { readonly mini?: boolean }) =>
        open({ view, params }, options),
    }),
    [move, open],
  );
  return createElement(
    WindowRouteContext.Provider,
    { value: route },
    createElement(PlacesContext.Provider, { value: places }, children),
  );
}
