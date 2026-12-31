/** A quark's own colour, one of the theme's six hues by its name (FNV-1a), so
 * it is the same wherever the quark shows. The name's ending is only what
 * spreads Matter's own quarks over the six. */
export function quarkHue(name: string): string {
  let hash = 0x811c9dc5;
  for (const char of `${name}~2`) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193);
  return `var(--matter-hue-${((hash >>> 0) % 6) + 1})`;
}
