import {
  dismissTop,
  onLayers,
  type PageGrip,
  pageInHand,
  peekTop,
  topWithin,
  windowList,
} from "@matter/ui/host";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useEffect, useEffectEvent, useRef } from "react";
import { viewsOf } from "../sdk/views.ts";
import { back, backStep } from "./back.ts";
import type { Device } from "./bridges.ts";
import { type Connections, connectionOf } from "./connections.ts";
import { followEdge } from "./edge-drag.ts";
import type { NucleusControl } from "./Nucleus.tsx";
import type { useWindowArea } from "./use-window-area.ts";
import { windowFrame } from "./WindowFrame.tsx";
import { wayBackOf } from "./way-back.ts";
import type { WindowId } from "./window-area.ts";

/**
 * Back: the system's, which the app's shell asks the page about through
 * `window.matterBack`, and each quark window's own back arrow, while its
 * view names a parent. In the hand the pages follow it as it moves, the
 * system's (`window.matterBackPreview`) and a finger's from the left edge,
 * and the shell hears whether Back would leave the app now (`backLeaves`)
 * and whether the page in front is bare (`bare`), with nothing over it.
 * The page tells it which window it drew in front (`drewFront`) once it has
 * placed them.
 */
export function useBack({
  registry,
  device,
  held,
  windows: { area, owner, locationOf, navigate: navigateWindow },
}: {
  registry: AtomRegistry.AtomRegistry;
  device: Pick<Device, "backLeaves" | "bare">;
  held: Connections;
  windows: ReturnType<typeof useWindowArea>;
}) {
  // The system's Back, which the app's shell asks the page about (`back`):
  // what is on top, the drawn window's own Back, its list, home; false at home.
  const nucleusControl = useRef<NucleusControl | null>(null);
  // The window the page draws in front, once this draw has placed the windows
  // (`windowView`); none while the page draws none.
  const drawn: { front: WindowId | null } = { front: null };
  /** Where Back is now, and the ways it has from there. */
  const here = () => {
    const home = nucleusControl.current?.shown() ?? false;
    const front = home ? null : drawn.front;
    const list = windowList((front && windowFrame(front)) || null);
    const parent = front ? backOf(front) : undefined;
    // In the hand the list's page is the quark's first view's.
    const to = parent?.first && list?.pages ? undefined : parent;
    return {
      home,
      // Home covers every window: only what lies over it then.
      scope: (front && windowFrame(front)) || null,
      // A window whose computer is away goes back to where it last drew.
      headBack:
        (front && connectionOf(held, area.computers[front] ?? "")?.state.kind === "away"
          ? wayBackOf(registry, front)
          : undefined) ??
        (front && to ? () => navigateWindow(front, { view: to.view, params: {} }) : undefined),
      list,
    };
  };
  const nextStep = () => {
    const { home, scope, ...ways } = here();
    return backStep(home, peekTop(scope), ways);
  };
  /** The front window's pages, while Back's next step is one of them returning. */
  const returning = () => {
    const step = nextStep();
    return step === "over" || step === "list" ? here().list?.pages : undefined;
  };
  /** The pages as the system's Back holds them while it moves. */
  const previewed = useRef<PageGrip | undefined>(undefined);
  const backNow = useEffectEvent((arrow = false): boolean => {
    const grip = previewed.current;
    previewed.current = undefined;
    // What came on top since goes instead, and the page it held stays.
    if (grip && !returning()) grip.release(grip.high);
    const { home, scope, ...ways } = here();
    return back(home, {
      ...ways,
      dismiss: () => dismissTop(scope, arrow),
      goHome: () => nucleusControl.current?.show(),
    });
  });
  const previewNow = useEffectEvent((progress: number | null): boolean => {
    const grip = previewed.current ?? (progress === null ? undefined : returning()?.hold());
    previewed.current = progress === null ? undefined : grip;
    if (!grip) return false;
    if (progress === null) grip.release(grip.high);
    else grip.follow(grip.at - progress * (grip.at - grip.low));
    return true;
  });
  const front = useEffectEvent(() => {
    const { scope, list } = here();
    return pageInHand() && scope ? { frame: scope, pages: list?.pages } : undefined;
  });
  const returns = useEffectEvent(() => returning() !== undefined);
  useEffect(() => {
    window.matterBack = (arrow) => backNow(arrow);
    window.matterBackPreview = (progress) => previewNow(progress);
    const stop = followEdge({
      front: () => front(),
      returns: () => returns(),
      back: () => void backNow(),
    });
    return () => {
      delete window.matterBack;
      delete window.matterBackPreview;
      stop();
    };
  }, []);
  // Home is a layer of the one stack, as what opens over it is: whether Back
  // would leave changes only as one comes or goes.
  const told = useRef({ leaves: false, bare: false });
  const tell = useEffectEvent(() => {
    const was = told.current;
    const leaves = nextStep() === "leave";
    const bare = topWithin(here().scope)?.hasAttribute("data-bare") === true;
    told.current = { leaves, bare };
    if (leaves !== was.leaves) device.backLeaves?.(leaves);
    if (bare !== was.bare) device.bare?.(bare);
  });
  useEffect(() => {
    let asked = false;
    const soon = () => {
      if (asked) return;
      asked = true;
      // Once every layer of this change has come or gone.
      queueMicrotask(() => {
        asked = false;
        tell();
      });
    };
    return onLayers(soon);
  }, []);
  // Another window in front brings no layer of its own.
  useEffect(() => tell());
  /** A quark window's back arrow, while its view names a parent: to that view. */
  const backOf = (id: WindowId) => {
    const quark = owner(id);
    const view = locationOf(id)?.view;
    if (!quark || !view) return undefined;
    const views = viewsOf(quark.manifest);
    const parent = views[view]?.parent;
    const to = parent ? views[parent] : undefined;
    if (!parent || !to) return undefined;
    return {
      label: `Back to ${to.title}`,
      view: parent,
      /** It is where a plain open of the quark goes. */
      first: Object.keys(views)[0] === parent,
    };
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
