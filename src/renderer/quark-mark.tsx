import type { CSSProperties, ReactNode } from "react";

/** A quark's own colour, one of the theme's six hues by its name (FNV-1a), so
 * it is the same wherever the quark shows. The name's ending is only what
 * spreads Matter's own quarks over the six. */
export function quarkHue(name: string): string {
  let hash = 0x811c9dc5;
  for (const char of `${name}~2`) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193);
  return `var(--matter-hue-${((hash >>> 0) % 6) + 1})`;
}

/** A glyph on a tint of its quark's colour, as a tile of home in the hand has it;
 * what isn't a quark's stands on a plain one. Its name is under it. */
export function QuarkMark({ of, children }: { of?: string | undefined; children: ReactNode }) {
  return (
    <span
      className="quark-mark"
      style={of ? ({ "--quark-hue": quarkHue(of) } as CSSProperties) : undefined}
      aria-hidden="true"
    >
      {children}
    </span>
  );
}
