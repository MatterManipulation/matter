import type { WindowLocation } from "@matter/ui/host";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { windowAreaAtom } from "./use-window-area.ts";
import { navigated, shownOn, type WindowId } from "./window-area.ts";

/** Where a window's view drew, what it read there being there. */
interface Drawn {
  readonly computer: string;
  readonly at: WindowLocation;
}
const drawnAtom = Atom.keepAlive(Atom.make<Readonly<Record<string, Drawn | undefined>>>({}));

/** Window `id` drew there, the last it did. */
export const windowDrew = (registry: AtomRegistry.AtomRegistry, id: WindowId, drawn: Drawn) =>
  registry.update(drawnAtom, (all) => ({ ...all, [id]: drawn }));

/** Takes window `id` back to where it last drew, its computer and place in
 * one update; none while that is where it is. */
export const wayBackOf = (
  registry: AtomRegistry.AtomRegistry,
  id: WindowId,
): (() => void) | undefined => {
  const was = registry.get(drawnAtom)[id];
  const { computers, places } = registry.get(windowAreaAtom);
  if (!was || (was.computer === computers[id] && was.at === places[id])) return undefined;
  return () =>
    registry.update(windowAreaAtom, (now) => navigated(shownOn(now, id, was.computer), id, was.at));
};
