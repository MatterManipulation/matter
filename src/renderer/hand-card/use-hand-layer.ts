import { useSheetMotion } from "@matter/ui/host";
import { type RefObject, useEffect, useRef } from "react";

/** What a person types words in. */
const TYPED =
  'input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"]), textarea, [contenteditable]:not([contenteditable="false"])';
/** What a field at the page's foot is part of, which the card keeps clear of whole. */
const FOOT = ".matter-dock-foot, .conversation-dock";
/** How far a card keeps from a field, and the least room it takes under one. */
const CLEAR = 8;
const LEAST_UNDER = 220;
/** Two lines of what a card asks, the least it is answered by. */
const LEAST_READ = 42;
/** The least its foot takes with the grip over it. */
const LEAST_FOOT = 54;

/** Where a card may stand while the person types in `field`, in a page `height`
 * tall whose system's bar ends at `top` and whose other, or keyboard, starts at `foot`: over the field, or, one
 * further up that is no bar's (`atFoot`), under it where there is room. `lift`
 * is how far over the page's end it starts, and `most` how tall it may be. */
export function besideField(
  field: { readonly top: number; readonly bottom: number },
  { height, foot, top }: { height: number; foot: number; top: number },
  atFoot: boolean,
): { lift: number; most: number } {
  const under = foot - field.bottom - 2 * CLEAR;
  return !atFoot && under >= LEAST_UNDER
    ? { lift: 0, most: under }
    : { lift: height - field.top + CLEAR, most: field.top - top - 2 * CLEAR };
}

/** Whether a card, as tall as it may be, shows too little of what it asks to
 * answer it: neither two lines of it nor all there is. */
function isTight(layer: HTMLElement): boolean {
  const thing = layer.querySelector(".hand-card-thing");
  return thing !== null && thing.clientHeight < Math.min(thing.scrollHeight, LEAST_READ);
}

/** Keeps the card in `layer` off the field of the page the person types in,
 * until they type there no more: its own fields, and a sheet's over it, are
 * none of the page's. With too little room left it is its foot alone (`data-tight`),
 * and with less than that takes, without its grip in all the room there is (`bare`). */
function keepOffField(layer: HTMLElement): () => void {
  const place = () => {
    const field = document.activeElement;
    // Read as it is whole.
    layer.removeAttribute("data-tight");
    if (
      !field?.matches(TYPED) ||
      layer.contains(field) ||
      field.closest(".matter-sheets, .matter-modal-backdrop")
    ) {
      layer.style.removeProperty("--card-lift");
      layer.style.removeProperty("--card-most");
      return;
    }
    const bar = field.closest(FOOT);
    const height = window.innerHeight;
    // The page's own insets, which its styles give the layer.
    const insets = getComputedStyle(layer);
    const inset = (side: string) => Number.parseFloat(side) || 0;
    const box = (bar ?? field).getBoundingClientRect();
    const top = inset(insets.paddingTop);
    const stand = ({ lift, most }: { lift: number; most: number }) => {
      layer.style.setProperty("--card-lift", `${lift}px`);
      layer.style.setProperty("--card-most", `${most}px`);
    };
    const beside = besideField(
      box,
      { height, foot: height - inset(insets.paddingBottom), top },
      bar !== null,
    );
    stand(beside);
    if (!isTight(layer)) return;
    const bare = beside.most < LEAST_FOOT;
    layer.setAttribute("data-tight", bare ? "bare" : "");
    if (bare) stand({ lift: height - box.top, most: box.top - top });
  };
  place();
  // A field that loses the focus to nothing leaves it on the body a moment later.
  const left = () => queueMicrotask(place);
  // The keyboard's room may be the page's own inset, set on its root (keyboard.ts).
  const root = new MutationObserver(place);
  root.observe(document.documentElement, { attributeFilter: ["style"] });
  // What it asks changed, or the next that asks came.
  root.observe(layer, { childList: true, subtree: true });
  // What is typed makes its bar taller.
  document.addEventListener("input", place);
  document.addEventListener("focusin", place);
  document.addEventListener("focusout", left);
  window.addEventListener("resize", place);
  // The page takes its field along.
  document.addEventListener("scroll", place, { capture: true, passive: true });
  return () => {
    root.disconnect();
    document.removeEventListener("input", place);
    document.removeEventListener("focusin", place);
    document.removeEventListener("focusout", left);
    window.removeEventListener("resize", place);
    document.removeEventListener("scroll", place, { capture: true });
  };
}

/** The layer a card of the phone is drawn in, over the page: it moves as a
 * sheet does, `onAway` as a finger puts it away, and keeps off the page's
 * field while the person types there. */
export function useHandLayer(onAway: () => void): RefObject<HTMLDivElement | null> {
  const layer = useRef<HTMLDivElement>(null);
  useSheetMotion(layer, { on: true, held: false, onClose: onAway });
  useEffect(() => (layer.current ? keepOffField(layer.current) : undefined), []);
  return layer;
}
