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

/** Where a card may stand while the person types at `field`, in a page `height`
 * tall: over the bar the field is part of, or, the field being further up,
 * under it, or over it where there is no room. `lift` is how far over the
 * page's foot it starts, and `most` how tall it may be. */
export function besideField(
  field: { readonly top: number; readonly bottom: number },
  height: number,
): { lift: number; most: number } {
  const under = height - field.bottom - 2 * CLEAR;
  return under >= LEAST_UNDER
    ? { lift: 0, most: under }
    : { lift: height - field.top + CLEAR, most: field.top - 2 * CLEAR };
}

/** Keeps the card in `layer` off the field of the page the person types in,
 * until they type there no more: its own fields, and a sheet's over it, are
 * none of the page's. */
function keepOffField(layer: HTMLElement): () => void {
  const place = () => {
    const field = document.activeElement;
    if (
      !field?.matches(TYPED) ||
      layer.contains(field) ||
      field.closest(".matter-sheets, .matter-modal-backdrop")
    ) {
      layer.style.removeProperty("--card-lift");
      layer.style.removeProperty("--card-most");
      return;
    }
    const { lift, most } = besideField(
      (field.closest(FOOT) ?? field).getBoundingClientRect(),
      window.innerHeight,
    );
    layer.style.setProperty("--card-lift", `${lift}px`);
    layer.style.setProperty("--card-most", `${most}px`);
  };
  place();
  // A field that loses the focus to nothing leaves it on the body a moment later.
  const left = () => queueMicrotask(place);
  // The keyboard's room may be the page's own inset, set on its root (keyboard.ts).
  const inset = new MutationObserver(place);
  inset.observe(document.documentElement, { attributeFilter: ["style"] });
  // What is typed makes its bar taller.
  document.addEventListener("input", place);
  document.addEventListener("focusin", place);
  document.addEventListener("focusout", left);
  window.addEventListener("resize", place);
  return () => {
    inset.disconnect();
    document.removeEventListener("input", place);
    document.removeEventListener("focusin", place);
    document.removeEventListener("focusout", left);
    window.removeEventListener("resize", place);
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
