/** Small, dependency-free color math for deriving theme roles. Colors are
 * `#rrggbb`; mixing is in sRGB, the same as alpha compositing. */

type Rgb = [number, number, number];

/** `#rrggbb` as its red, green and blue, each 0–255. */
export function rgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

const channels = (hex: string) => rgb(hex).map((c) => c / 255) as Rgb;

function toHex(rgb: Rgb): string {
  return `#${rgb
    .map((c) =>
      Math.round(Math.min(1, Math.max(0, c)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** `share` of `color` laid over `base`, 0–1: `color` at 1, `base` at 0, so
 * `mix(red, blue, 0.1)` is mostly blue. */
export function mix(color: string, base: string, share: number): string {
  const a = channels(color);
  const b = channels(base);
  return toHex(
    [0, 1, 2].map((i) => (a[i] as number) * share + (b[i] as number) * (1 - share)) as Rgb,
  );
}

/** APCA lightness contrast (|Lc|, 0–106) of text on a background. Used rather
 * than the WCAG 2 ratio, which overstates contrast on dark backgrounds. */
export function contrast(text: string, background: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = channels(hex);
    const y = 0.2126729 * r ** 2.4 + 0.7151522 * g ** 2.4 + 0.072175 * b ** 2.4;
    // biome-ignore lint/suspicious/noApproximativeNumericConstant: APCA's near-black clamp defines its own 1.414, not √2.
    return y > 0.022 ? y : y + (0.022 - y) ** 1.414;
  };
  const txt = luminance(text);
  const bg = luminance(background);
  if (Math.abs(bg - txt) < 0.0005) return 0;
  const sapc = bg > txt ? (bg ** 0.56 - txt ** 0.57) * 1.14 : (bg ** 0.65 - txt ** 0.62) * 1.14;
  if (Math.abs(sapc) < 0.1) return 0;
  return Math.abs(sapc > 0 ? sapc - 0.027 : sapc + 0.027) * 100;
}

/** WCAG 2's contrast ratio of two colors, 1–21: the measure people check text
 * against (4.5:1 for text of any size), on light backgrounds where APCA's
 * lightness contrast would let small text through below it. */
export function ratio(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = channels(hex).map((c) =>
      c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
    ) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** Moves `color` toward `target` in 5% steps until `meets` holds of it; stops at `target`. */
export function lift(color: string, target: string, meets: (color: string) => boolean): string {
  for (let step = 0; step < 20; step++) {
    const candidate = mix(target, color, step / 20);
    if (meets(candidate)) return candidate;
  }
  return target;
}

/** OKLCH hue in degrees and chroma. */
export function hueOf(hex: string): { hue: number; chroma: number } {
  const [r, g, b] = channels(hex).map((c) =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  ) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { hue: ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360, chroma: Math.hypot(a, bb) };
}

/** The `#rrggbb` of an OKLCH colour, each channel held to sRGB's range. */
export function fromOklch(lightness: number, chroma: number, hue: number): string {
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const encoded = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  return toHex(
    [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ].map(encoded) as Rgb,
  );
}
