import { quarkHue } from "@matter/ui/host";
import type { CSSProperties, ReactNode } from "react";

/** A quark's glyph on a tint of its colour, as its tile on home in the hand has
 * it. Its name is under it. */
export function QuarkMark({ of, children }: { of: string; children: ReactNode }) {
  return (
    <span
      className="quark-mark"
      style={{ "--quark-hue": quarkHue(of) } as CSSProperties}
      aria-hidden="true"
    >
      {children}
    </span>
  );
}
