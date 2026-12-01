import type { CSSProperties } from "react";

/** `text` as the inside of a CSS string: a quote, a backslash or a line
 * break is written as its escape, so no URL can end the `url("…")` it sits in. */
const cssString = (text: string) =>
  text.replace(/["\\\n\r\f]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `);

/** A quark's own SVG glyph, drawn in the current text color like NavIcon. */
export function QuarkIcon({ url }: { url: string }) {
  return (
    <span
      className="matter-nav-icon matter-quark-icon"
      style={{ "--matter-quark-icon": `url("${cssString(url)}")` } as CSSProperties}
      aria-hidden="true"
    />
  );
}
