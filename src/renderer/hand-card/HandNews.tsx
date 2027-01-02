import { type Asker, HandCardFoot, SECOND_TAP_MS, useArmed } from "@matter/ui/host";
import type { ComponentProps, ReactNode, Ref } from "react";
import { createPortal } from "react-dom";
import { useHandLayer } from "./use-hand-layer.ts";

/**
 * One line of news on the phone, over the bar: what it is about over what it
 * says. A press on it opens where it is from, and a finger's way down puts it
 * away (`onAway`); `children` is its one round act, where it has one. It may
 * come where an answer was just pressed: a second tap there is none of its own.
 */
export function HandNews({
  ref,
  asker,
  title,
  says,
  onOpen,
  onAway,
  children,
  ...section
}: {
  ref?: Ref<HTMLElement>;
  asker: Asker;
  title: string;
  says?: string | undefined;
  onOpen?: (() => void) | undefined;
  onAway(): void;
  children?: ReactNode;
} & Omit<ComponentProps<"section">, "ref" | "className" | "title">) {
  const layer = useHandLayer(onAway);
  const settled = useArmed(true, "", SECOND_TAP_MS);
  return createPortal(
    <div ref={layer} className="hand-card-layer" data-matter-overlay="">
      <section
        ref={ref}
        className="hand-card"
        data-line=""
        data-settling={settled ? undefined : ""}
        role="status"
        {...section}
      >
        <div className="hand-card-face">
          <HandCardFoot
            asker={asker}
            wants="none"
            title={title}
            says={says}
            onOpen={onOpen}
            arrow={false}
          >
            {children}
          </HandCardFoot>
          {/* For a screen reader and the keys, which have no swipe. */}
          <button type="button" className="matter-sr-only" onClick={onAway}>
            Dismiss
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
}
