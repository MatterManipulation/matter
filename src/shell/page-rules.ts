import type { ProxyConfig, WebPreferences } from "electron";
import type { ConsoleLine } from "../contract/desk-web.ts";
import { PAGES_PARTITION } from "../sdk/pages.ts";

/** The scheme pages are served from, by the pages' session alone. */
export const PAGE_SCHEME = "matter-page";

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
