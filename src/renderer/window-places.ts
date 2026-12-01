import type { ComputerIcon } from "../sdk/computer-icons.ts";
import type { MatterWindow, Placement, WindowRect } from "../sdk/windows.ts";
import { focusBack } from "../ui/focus-back.ts";

const GAP = 8;
const near = (a: number, b: number) => Math.abs(a - b) < 1;

/** The half of the window area a floating window takes for a side placement. */
export function floatingHalf(
  bounds: WindowRect,
  side: Exclude<Placement, "maximized" | "tiled" | "mini">,
): WindowRect {
  const width = Math.floor((bounds.width - GAP) / 2);
  const height = Math.floor((bounds.height - GAP) / 2);
  if (side === "left") return { ...bounds, width };
  if (side === "right") return { ...bounds, x: bounds.x + bounds.width - width, width };
  if (side === "top") return { ...bounds, height };
  return { ...bounds, y: bounds.y + bounds.height - height, height };
}

/** Where a window sits, named as agents place it, from the rectangle it
 * occupies in the window area. Each layout reports what it actually did, so an
 * agent sees which placement was used when its layout couldn't honour one:
 * a lone tiled window fills the area, which reads as `maximized`. A window
 * that touches no edge alone, such as a middle column or a free floating
 * window, is `tiled`: where the layout put it. */
export function placementOf(
  rect: WindowRect | undefined,
  bounds: WindowRect,
  zoomed: boolean,
): Placement {
  if (zoomed) return "maximized";
  if (!rect) return "tiled";
  const left = near(rect.x, bounds.x);
  const right = near(rect.x + rect.width, bounds.x + bounds.width);
  const top = near(rect.y, bounds.y);
  const bottom = near(rect.y + rect.height, bounds.y + bounds.height);
  if (left && right && top && bottom) return "maximized";
  if (left && right) return top ? "top" : bottom ? "bottom" : "tiled";
  if (left) return "left";
  if (right) return "right";
  return "tiled";
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) =>
      deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  );
}

/** The same place: the same view with deep-equal params. */
export function samePlace(
  a: { view: string; params: unknown } | null,
  b: { view: string; params: unknown },
): boolean {
  return a !== null && a.view === b.view && deepEqual(a.params, b.params);
}

/** The element that had keyboard focus before a window change, handed back
 * afterwards if the change moved it: window changes never take the caret
 * from a field the person is typing in. */
export function keepFocus(): () => void {
  const focused = document.activeElement;
  return () => {
    if (focused !== document.body && document.activeElement !== focused)
      focusBack(focused, { preventScroll: true });
  };
}

/** A name a quark gave its window, the place it gave it at, and the quark's
 * UI as loaded that gave it: a UI loaded afresh starts its windows unnamed. */
export interface WindowName {
  name: string;
  at: { view: string; params: unknown };
  ui: object;
}
/** What a quark window's title says: its quark, always, then the place the
 * quark named (`useWindowName`) when that says more than the quark's name.
 * `icon`, where it shows among a pane's tabs: one of Matter's own windows'
 * glyphs, or its quark's icon. */
export interface WindowTitle {
  quark: string;
  place?: string;
  /** The computer whose quark it shows, while more than one runs it, with
   * its icon (none while the page knows only its name). */
  computer?: { readonly name: string; readonly icon?: ComputerIcon };
  icon?: { kind: "matter"; window: MatterWindow } | { kind: "quark"; url: string };
}

/** The title of a window of quark `quark` that its quark named `place`.
 * Each thing is said once: a part of the place (between " · ") that repeats
 * the quark's name or an earlier part, in any case, goes. */
export function windowTitle(quark: string, place: string | undefined): WindowTitle {
  const said = new Set([quark.trim().toLowerCase()]);
  const parts = (place ?? "")
    .split(/\s+·\s+/)
    .map((part) => part.trim())
    .filter((part) => {
      const key = part.toLowerCase();
      if (!part || said.has(key)) return false;
      said.add(key);
      return true;
    });
  return parts.length ? { quark, place: parts.join(" · ") } : { quark };
}

/** A title as one line, for what reads it whole: "Terminal · Home 2", and
 * "Terminal · Home 2 · Mac" while more than one computer runs it. */
export const titleText = ({ quark, place, computer }: WindowTitle) =>
  [quark, place, computer?.name].filter(Boolean).join(" · ");

/** The most of a name Matter keeps: more than a title row shows, and a bound
 * on what a page's title puts in labels and before agents. */
const WINDOW_NAME_MAX = 256;
const bounded = (name: string) =>
  name.length > WINDOW_NAME_MAX ? [...name].slice(0, WINDOW_NAME_MAX).join("") : name;

/** The names after a quark names window `id` (or gives it back its quark's
 * with null) at a place; the same object when nothing changes, so naming on
 * every render costs nothing. */
export function namedWindow(
  names: Readonly<Record<string, WindowName>>,
  id: string,
  given: string | null,
  at: WindowName["at"],
  ui: object,
): Readonly<Record<string, WindowName>> {
  const now = names[id];
  const name = bounded(given?.trim() ?? "");
  if (!name) {
    if (!now) return names;
    const { [id]: _gone, ...rest } = names;
    return rest;
  }
  if (now?.name === name && now.ui === ui && samePlace(now.at, at)) return names;
  return { ...names, [id]: { name, at, ui } };
}

/** The name a window shows at `location` while `ui` draws it: the one that UI gave at that place. */
export function nameAt(
  names: Readonly<Record<string, WindowName>>,
  id: string,
  location: WindowName["at"] | null,
  ui: object | undefined,
): string | undefined {
  const named = names[id];
  return named && named.ui === ui && location && samePlace(location, named.at)
    ? named.name
    : undefined;
}
