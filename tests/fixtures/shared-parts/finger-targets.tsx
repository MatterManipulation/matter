// Under a finger, what a control takes a press on, laid out for real: a
// search field holding words, its Clear glyph kept small and its target
// 40 px round it.
import { SearchField } from "@matter/ui";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

/** Draws a search field holding words, measures what a press around its
 * Clear lands on, and takes it away again. */
export function readFingerTargets() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:20px;top:20px;width:240px";
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() =>
    root.render(<SearchField label="Search settings" value="time" onValue={() => {}} />),
  );
  const clear = host.querySelector<HTMLButtonElement>(".matter-search-clear");
  if (!clear) throw Error("No Clear drawn");
  const glyph = clear.getBoundingClientRect();
  const [x, y] = [glyph.left + glyph.width / 2, glyph.top + glyph.height / 2];
  /** Whether a press `dx`, `dy` from Clear's centre lands on it. */
  const lands = (dx: number, dy: number) => {
    const at = document.elementFromPoint(x + dx, y + dy);
    return at !== null && clear.contains(at);
  };
  const read = {
    coarse: matchMedia("(pointer: coarse)").matches,
    glyph: { width: glyph.width, height: glyph.height },
    // 19 px out from the centre each way is inside a 40 px target; 21 is past it.
    inside: [lands(-19, 0), lands(19, 0), lands(0, -19), lands(0, 19)],
    outside: [lands(-21, 0), lands(0, -21), lands(0, 21)],
  };
  root.unmount();
  host.remove();
  return read;
}

Object.assign(window, { readFingerTargets });
