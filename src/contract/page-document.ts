// An agent's page (`matter_html_render`) as Matter serves it, whoever does:
// the shell to the frames of its own session, and the server to a frame on a
// paired device.

import type { Appearance } from "../sdk/appearance-schema.ts";
import { codeFamily, fontStack, resolveFont } from "../sdk/fonts.ts";
import type { PageTheme } from "../sdk/pages.ts";
import { FRAMED_SCRIPT } from "./framed-page.ts";

/** What a page's document may load: nothing outside itself. Its scripts,
 * styles, fonts and media are inline, and no request leaves it. The policy
 * carries the frame's sandbox with the document: its scripts run in an origin
 * of their own, and nothing else a frame can be allowed (same origin, forms,
 * popups, top navigation, downloads, dialogs) is. */
export const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "connect-src data: blob:",
  "worker-src blob:",
  "base-uri 'none'",
  "form-action 'none'",
  "sandbox allow-scripts",
].join("; ");

/** What of the person's look a page follows. */
export type PageLook = Pick<Appearance, "font" | "shape">;

/** One file of a family a page is drawn in, carried in its document. */
export interface PageFace {
  readonly family: string;
  /** One weight, or a variable file's range ("100 900"). */
  readonly weight: string;
  readonly file: string;
  /** The file's bytes, as base64. */
  readonly data: string;
}

/** The person's type and shape as a page takes them: the font stacks for
 * text and code, the faces of the families in them that Matter could read,
 * and the corners. */
export interface PageType {
  readonly sans: string;
  readonly mono: string;
  readonly faces: readonly PageFace[];
  readonly radius: string;
}

/** `--matter-radius` for each shape, as tokens.css sets it for Matter's window. */
const SHAPE_RADIUS = { rounded: "8px", square: "0px" } as const satisfies Record<
  Appearance["shape"],
  string
>;

const FORMATS = { woff2: "woff2", ttf: "truetype" } as const;

/** A face as CSS: the file inline, as the policy's `font-src data:` allows. */
const faceRule = ({ family, weight, file, data }: PageFace) => {
  const extension = file.slice(file.lastIndexOf(".") + 1) as keyof typeof FORMATS;
  return `@font-face { font-family: "${family}"; font-weight: ${weight}; font-display: block; src: url(data:font/${extension};base64,${data}) format("${FORMATS[extension]}") }`;
};

/** What a page with no styles of its own reads as: Matter's words in the
 * conversation, in the person's own type and corners (the families' faces
 * carried in the document, which loads nothing), its text colour and size,
 * its code in the mono face, its links in the accent, thin scrollbars in the
 * border colour, and no margin. A family whose faces aren't carried falls back
 * along its stack. A focus ring is drawn inside what has the focus, so the
 * frame's edge never cuts it. The page's own rules come after and win. */
function pageBase(type: PageType): string {
  return [
    ...type.faces.map(faceRule),
    `:root { --matter-font: ${type.sans}; --matter-font-mono: ${type.mono}; --matter-radius: ${type.radius} }`,
    ":root { color: var(--matter-text); font: 14px / 1.6 var(--matter-font); -webkit-font-smoothing: antialiased; -webkit-text-size-adjust: 100%; scrollbar-width: thin; scrollbar-color: var(--matter-border) transparent }",
    "body { margin: 0 }",
    "code, kbd, pre, samp { font-family: var(--matter-font-mono); font-size: 0.9em }",
    "a { color: var(--matter-accent) }",
    ":focus-visible { outline: 2px solid var(--matter-accent); outline-offset: -2px }",
  ].join(" ");
}

/** The page as Matter serves it: a document in standards mode, as a page
 * without a doctype is taken to mean (in quirks mode it would fill whatever
 * height it is given, and never say its own), with the theme's variables, its
 * mode as `color-scheme`, `ground` under it and the base sheet in `type`
 * (`pageBase`), in a style ahead of the page's own, which may set them
 * otherwise. In the conversation the ground is transparent, so a page that
 * paints none stands on the conversation's own. `script`, Matter's own, runs
 * before any of the page's. */
export function pageDocument(
  html: string,
  theme: PageTheme,
  ground: string,
  type: PageType,
  script = "",
): string {
  const rules = [...Object.entries(theme), ["background", ground]]
    .map(([name, value]) => `${name}: ${value}`)
    .join("; ");
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? "";
  return `${doctype || "<!doctype html>"}<style>:root { ${rules} } ${pageBase(type)}</style>${script}${html.slice(doctype.length)}`;
}

/** The type and corners of `look`, with no font's file carried. */
export function pageType(look: PageLook): PageType {
  const { font } = resolveFont(look.font);
  return {
    sans: fontStack(font.text),
    mono: fontStack(codeFamily(font)),
    faces: [],
    radius: SHAPE_RADIUS[look.shape],
  };
}

/** The page for a frame on a paired device, which has no session of the
 * pages' own: under the same policy, saying to the page that holds its frame
 * what the shell hears of one itself (`FRAMED_SCRIPT`). It carries no font
 * files, about 400 KB a page that a phone would fetch each time, so its words
 * fall back along their stack. */
export const framedPage = (html: string, theme: PageTheme, look: PageLook) => ({
  html: pageDocument(html, theme, "transparent", pageType(look), FRAMED_SCRIPT),
  policy: PAGE_POLICY,
  frames: [] as readonly string[],
});
