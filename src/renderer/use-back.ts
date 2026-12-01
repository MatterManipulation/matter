import { dismissTop, windowList } from "@matter/ui/host";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useEffect, useEffectEvent, useRef } from "react";
import { viewsOf } from "../sdk/views.ts";
import { back } from "./back.ts";
import { type Connections, connectionOf } from "./connections.ts";
import type { NucleusControl } from "./Nucleus.tsx";
import type { useWindowArea } from "./use-window-area.ts";
import { windowFrame } from "./WindowFrame.tsx";
import { wayBackOf } from "./way-back.ts";
import type { WindowId } from "./window-area.ts";

/**
 * Back: the system's, which the app's shell asks the page about through
 * `window.matterBack`, and each quark window's own back arrow, while its
 * view names a parent. The page tells it which window it drew in front
 * (`drewFront`) once it has placed them.
 */
export function useBack({
  registry,
  held,
  windows: { area, owner, locationOf, navigate: navigateWindow },
}: {
  registry: AtomRegistry.AtomRegistry;
  held: Connections;
  windows: ReturnType<typeof useWindowArea>;
}) {
  // The system's Back, which the app's shell asks the page about (`back`):
  // what is on top, the drawn window's own Back, its list, home; false at home.
  const nucleusControl = useRef<NucleusControl | null>(null);
  // The window the page draws in front, once this draw has placed the windows
  // (`windowView`); none while the page draws none.
  const drawn: { front: WindowId | null } = { front: null };
  const backNow = useEffectEvent((): boolean => {
    const home = nucleusControl.current?.shown() ?? false;
    const front = home ? null : drawn.front;
    const to = front ? backOf(front) : undefined;
    return back(home, {
      // Home covers every window: only what lies over it then.
      dismiss: () => dismissTop((front && windowFrame(front)) || null),
      // A window whose computer is away goes back to where it last drew.
      headBack:
        (front && connectionOf(held, area.computers[front] ?? "")?.state.kind === "away"
          ? wayBackOf(registry, front)
          : undefined) ??
        (front && to ? () => navigateWindow(front, { view: to.view, params: {} }) : undefined),
      list: windowList((front && windowFrame(front)) || null),
      goHome: () => nucleusControl.current?.show(),
    });
  });
  useEffect(() => {
    window.matterBack = () => backNow();
    return () => {
      delete window.matterBack;
    };
  }, []);
  /** A quark window's back arrow, while its view names a parent: to that view. */
  const backOf = (id: WindowId) => {
    const quark = owner(id);
    const view = locationOf(id)?.view;
    if (!quark || !view) return undefined;
    const views = viewsOf(quark.manifest);
    const parent = views[view]?.parent;
    const to = parent ? views[parent] : undefined;
    if (!parent || !to) return undefined;
    return { label: `Back to ${to.title}`, view: parent };
  };
  const mayGoBack = (id: WindowId) => {
    const quark = owner(id);
    return (
      quark !== undefined && Object.values(viewsOf(quark.manifest)).some(({ parent }) => parent)
    );
  };
  return {
    nucleusControl,
    backOf,
    mayGoBack,
    /** The window this draw placed in front, none while it draws none. */
    drewFront: (id: WindowId | null) => {
      drawn.front = id;
    },
  };
}
