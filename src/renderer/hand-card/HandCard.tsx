import type { ComponentProps, ReactNode, Ref } from "react";
import { createPortal } from "react-dom";
import { useHandLayer } from "./use-hand-layer.ts";

/**
 * The phone's card, in the bar's place at the foot of the page: it comes, is
 * dragged and goes as a sheet does (`sheetMotion`), with the page behind it
 * left usable. A finger's way down, or its grip, puts it away (`onAway`).
 */
export function HandCard({
  ref,
  onAway,
  behind = 0,
  children,
  ...section
}: {
  ref?: Ref<HTMLElement>;
  onAway(): void;
  /** How many wait behind it: one or two show their edges. */
  behind?: number;
  children: ReactNode;
} & Omit<ComponentProps<"section">, "ref" | "className">) {
  const layer = useHandLayer(onAway);
  return createPortal(
    <div ref={layer} className="hand-card-layer" data-matter-overlay="">
      <section
        ref={ref}
        className="hand-card"
        tabIndex={-1}
        data-behind={behind > 0 ? Math.min(behind, 2) : undefined}
        {...section}
      >
        <div className="hand-card-face">
          <button
            type="button"
            className="matter-sheet-handle hand-card-grip"
            aria-label="Put away"
            onClick={onAway}
          />
          {children}
        </div>
      </section>
    </div>,
    document.body,
  );
}
