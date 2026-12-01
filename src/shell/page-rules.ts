import type { ProxyConfig, WebPreferences } from "electron";
import type { Appearance } from "../sdk/appearance-schema.ts";
import { FONT_FALLBACKS } from "../sdk/fonts.ts";
import { type ConsoleLine, PAGES_PARTITION, type PageTheme } from "../sdk/pages.ts";

/** The scheme pages are served from, by the pages' session alone. */
export const PAGE_SCHEME = "matter-page";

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

/** Where the pages' session sends what leaves a page by a way no policy or
 * request handler sees, such as WebRTC's relays and a preconnect: a proxy at
 * port 0, where nothing can listen, loopback included. With each page's WebRTC
 * kept off UDP but through a proxy (`disable_non_proxied_udp`), WebRTC reaches
 * no one, its STUN servers and peers included. */
export const PAGE_PROXY = {
  mode: "fixed_servers",
  proxyRules: "http://127.0.0.1:0",
  proxyBypassRules: "<-loopback>",
} as const satisfies ProxyConfig;

/** What every page's frame runs with, whoever asked for it: the pages'
 * session, a sandboxed process with no Node, preload or bridge, no dialogs or
 * plugins, and its content's size reported as it lays out. */
export const PAGE_PREFERENCES = {
  partition: PAGES_PARTITION,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  webviewTag: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  experimentalFeatures: false,
  enableBlinkFeatures: "",
  plugins: false,
  disableDialogs: true,
  navigateOnDragDrop: false,
  spellcheck: false,
  autoplayPolicy: "document-user-activation-required",
  enablePreferredSizeMode: true,
} as const satisfies WebPreferences;

/** A page's URL, by the token it is served under. */
export const pageUrl = (token: string) => `${PAGE_SCHEME}://${token}/`;

/** A served page's address as its frame loaded it, whatever a script or a link
 * in it has done to the rest since, its fragment or query. */
export const servedAddress = (url: string): string => {
  try {
    return pageUrl(new URL(url).hostname);
  } catch {
    return url;
  }
};

/** The token a page's URL names: `matter-page://<token>/` exactly. */
export function tokenOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== `${PAGE_SCHEME}:` || parsed.pathname !== "/") return undefined;
    if (parsed.search || parsed.hash || parsed.username || parsed.port) return undefined;
    return /^[0-9a-f]{32}$/.test(parsed.hostname) ? parsed.hostname : undefined;
  } catch {
    return undefined;
  }
}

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
export const SHAPE_RADIUS = { rounded: "8px", square: "0px" } as const satisfies Record<
  Appearance["shape"],
  string
>;

/** A page's type when nothing of the person's is known: faces every system
 * has, and rounded corners. */
export const FALLBACK_TYPE: PageType = {
  sans: FONT_FALLBACKS.sans,
  mono: FONT_FALLBACKS.mono,
  faces: [],
  radius: SHAPE_RADIUS.rounded,
};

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
 * paints none stands on the conversation's own. */
export function pageDocument(
  html: string,
  theme: PageTheme,
  ground: string,
  type: PageType,
): string {
  const rules = [...Object.entries(theme), ["background", ground]]
    .map(([name, value]) => `${name}: ${value}`)
    .join("; ");
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? "";
  return `${doctype || "<!doctype html>"}<style>:root { ${rules} } ${pageBase(type)}</style>${html.slice(doctype.length)}`;
}

/** Whether Matter's page may attach this `<webview>`: only one that loads a
 * page served now. Whatever it asked for, it gets a page's preferences. */
export function admitPage(
  preferences: WebPreferences,
  params: Readonly<Record<string, string>>,
  served: (token: string) => boolean,
): boolean {
  delete preferences.preload;
  delete preferences.session;
  Object.assign(preferences, PAGE_PREFERENCES);
  const token = tokenOf(params.src ?? "");
  return token !== undefined && served(token);
}

/** Where a page's frame may go: to a page served now, which only reloads it,
 * since no page knows another's token; and a frame inside it, only to a
 * document it writes itself, which keeps its policy. */
export function pageGoes(url: string, mainFrame: boolean, served: (token: string) => boolean) {
  if (!mainFrame) return url === "about:blank" || url === "about:srcdoc";
  const token = tokenOf(url);
  return token !== undefined && served(token);
}

/** How much of what a page writes to its console a check keeps. */
export const PAGE_CONSOLE = { lines: 20, chars: 500 } as const;

/** A page's first console lines, each cut to `PAGE_CONSOLE.chars`; the rest
 * only counted. */
export class ConsoleLines {
  private kept: ConsoleLine[] = [];
  private dropped = 0;
  add(level: ConsoleLine["level"], text: string) {
    if (this.kept.length >= PAGE_CONSOLE.lines) {
      this.dropped += 1;
      return;
    }
    const cut = text.length > PAGE_CONSOLE.chars ? `${text.slice(0, PAGE_CONSOLE.chars)}…` : text;
    this.kept.push({ level, text: cut });
  }
  /** The lines kept, and how many more there were when there were. */
  read(): { console: ConsoleLine[]; more?: number } {
    return { console: [...this.kept], ...(this.dropped ? { more: this.dropped } : {}) };
  }
}
