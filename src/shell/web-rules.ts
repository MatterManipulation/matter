import * as Schema from "effect/Schema";
import type { ContextMenuParams, KeyboardInputEvent, WebPreferences } from "electron";
import { type Chord, type PagePress, pressMatches } from "../sdk/shortcuts.ts";
import {
  WEB_LIMITS,
  type WebContextMenu,
  type WebDirectives,
  type WebHandle,
  type WebPermission,
  type WebProfile,
  webSurfacePartition,
} from "../sdk/web.ts";
import { webHandleSchema } from "../sdk/web-schema.ts";

/**
 * The rules web surfaces live by, apart from Electron so each is tested on
 * its own: what a page may load, whose site is whose, what a page may ask
 * for, and what DevTools commands a quark may send.
 */

/** The handle a `<webview>`'s placeholder partition names
 * (`webSurfacePartition`, which a quark's `WebSurface` draws), or undefined. */
export function placeholderHandle(partition: unknown): WebHandle | undefined {
  if (typeof partition !== "string") return undefined;
  const handle = partition.slice(webSurfacePartition("").length);
  return partition === webSurfacePartition(handle) && Schema.is(webHandleSchema)(handle)
    ? handle
    : undefined;
}

/** A profile's own session on disk, opaque and apart from every other quark's
 * and from Matter's. Labels never get here. */
export function partitionOf(installation: string, profile: WebProfile): string {
  return `persist:web:${installation}:${profile.id}`;
}

/** What every surface's page runs with, whatever its window asked for: its
 * profile's session, a sandboxed process with no Node, preload, bridge or
 * `<webview>` of its own; HTML fullscreen is refused (`permissionVerdict`), so
 * Matter's window stays as it is. */
export function surfacePreferences(partition: string): WebPreferences {
  return {
    partition,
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
    navigateOnDragDrop: false,
    spellcheck: false,
    safeDialogs: true,
    disableHtmlFullscreenWindowResize: true,
    autoplayPolicy: "document-user-activation-required",
  };
}

/**
 * Where a navigation may go. A page's own frame loads http and https, and
 * `about:blank` only as a popup's first document (`blank`); a frame in it,
 * also documents it writes itself. Schemes that reach the person's files,
 * run script, or show the browser's own pages are refused. Any other scheme
 * opens another app, put to the person each time, and only the schemes
 * `APP_SCHEMES` lists.
 */
export type Destination = "load" | "blank" | "app" | "refused";
/** Other apps a page may ask to open: mail, calls, messages, maps and
 * calendars, and well-known apps' links. Others, which on some systems run
 * commands or reach files, are refused. */
const APP_SCHEMES = new Set([
  "mailto:",
  "tel:",
  "sms:",
  "facetime:",
  "facetime-audio:",
  "maps:",
  "webcal:",
  "zoommtg:",
  "zoomus:",
  "msteams:",
  "slack:",
  "discord:",
  "spotify:",
  "vscode:",
  "vscode-insiders:",
  "cursor:",
  "figma:",
  "linear:",
  "notion:",
  "x-github-client:",
]);
export function destinationOf(url: string, frame: "main" | "sub"): Destination {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "refused";
  }
  const scheme = parsed.protocol.toLowerCase();
  if (scheme === "http:" || scheme === "https:") return "load";
  if (url === "about:blank") return "blank";
  if (frame === "sub" && (url === "about:srcdoc" || scheme === "data:" || scheme === "blob:"))
    return "load";
  return APP_SCHEMES.has(scheme) ? "app" : "refused";
}

/** A page's site, exactly `scheme://host:port`, its default port written
 * out: what directives name. `localhost` and `127.0.0.1` are two sites,
 * as their cookies are. Undefined for anything that isn't a page's. */
export function siteOf(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (!parsed.hostname) return undefined;
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  return `${parsed.protocol}//${parsed.hostname}:${port}`;
}

/**
 * What Matter does with a page's request for a permission: `deny` at once,
 * or put it to the surface's quark (`ask`), unless the quark's directives
 * already allow it for the site. Fullscreen is refused: a page's fullscreen takes over Matter's
 * whole window, its cards included, and the person couldn't see what asks for
 * them. So are notifications (a page could pose as Matter), screen capture,
 * devices, MIDI, idle detection, window management, file system access,
 * storage access and DRM; launching another app (`openExternal`) is the
 * quark's to answer each time, apart from these.
 */
export type PermissionVerdict = "deny" | { ask: WebPermission[] };
export function permissionVerdict(
  permission: string,
  mediaTypes: readonly string[] = [],
): PermissionVerdict {
  switch (permission) {
    case "media": {
      // Each part it asks for, every one of which must be allowed.
      const asked: WebPermission[] = [
        ...(mediaTypes.includes("audio") ? (["microphone"] as const) : []),
        ...(mediaTypes.includes("video") ? (["camera"] as const) : []),
      ];
      return asked.length ? { ask: asked } : "deny";
    }
    case "geolocation":
      return { ask: ["location"] };
    case "clipboard-read":
      return { ask: ["clipboard-read"] };
    case "clipboard-sanitized-write":
      return { ask: ["clipboard-write"] };
    case "pointerLock":
      return { ask: ["pointer-lock"] };
    default:
      return "deny";
  }
}
/** Whether a surface's directives (`${permission} ${site}`) allow every part
 * of what a page asks on `site`. */
export const allPermitted = (
  permitted: ReadonlySet<string>,
  asked: readonly WebPermission[],
  site: string,
) => asked.every((permission) => permitted.has(`${permission} ${site}`));

/**
 * Why main won't send a DevTools command for a quark, or undefined when it
 * may. Only the page's own domains go: none that reaches another target,
 * session or browser context, the browser itself, its storage across sites,
 * its security checks or tracing. A command may not name a target, session
 * or browser context, set where downloads go, close or crash the page around
 * Matter, or load anything but http, https or about:blank.
 */
const DOMAINS = new Set([
  "Accessibility",
  "DOM",
  "DOMSnapshot",
  "Runtime",
  "Input",
  "Page",
  "Network",
  "Fetch",
  "Emulation",
]);
/** `Page.reload` ends a `<webview>`'s guest (the `reload` command reloads it);
 * synthesized gestures make input DevTools doesn't mark, which couldn't be
 * told from the person's (`WebPage.sends`). */
const REFUSED_METHODS = new Set([
  "Page.setDownloadBehavior",
  "Page.close",
  "Page.crash",
  "Page.reload",
  "Input.synthesizeScrollGesture",
  "Input.synthesizePinchGesture",
  "Input.synthesizeTapGesture",
  // Goes to whatever Matter's window has focused, which may be Matter's own page.
  "Input.imeSetComposition",
]);
const NAMES_A_TARGET = ["targetId", "sessionId", "browserContextId"];
/** The commands that load a URL, by the parameter that names it. */
const LOADS: Record<string, string> = {
  "Page.navigate": "url",
  "Fetch.continueRequest": "url",
  "Network.continueInterceptedRequest": "url",
  "Network.loadNetworkResource": "url",
};
export function commandRefusal(
  method: string,
  params: Record<string, unknown>,
): string | undefined {
  if (JSON.stringify(params).length > WEB_LIMITS.commandBytes)
    return `A command's parameters are at most ${WEB_LIMITS.commandBytes} bytes.`;
  const domain = method.slice(0, method.indexOf("."));
  if (!DOMAINS.has(domain)) return `${domain} isn't one of a page's own domains.`;
  if (REFUSED_METHODS.has(method)) return `${method} isn't a quark's to send.`;
  if (method === "Input.dispatchKeyEvent") {
    const refused = keyRefusal(params);
    if (refused) return refused;
  }
  const naming = NAMES_A_TARGET.find((key) => key in params);
  if (naming) return `A command names no ${naming}: it goes to its surface's page alone.`;
  const loads = LOADS[method];
  const url = loads ? params[loads] : undefined;
  if (loads && url !== undefined) {
    const where = typeof url === "string" ? destinationOf(url, "main") : "refused";
    if (where !== "load" && where !== "blank") return "A surface loads only http and https.";
  }
  return undefined;
}

/** The press a key the person pressed in a page is, when it is one of
 * Matter's own shortcuts there (`chords`), and nothing otherwise: not a key an
 * input method is composing with. Electron doesn't say here whether AltGr is
 * held, and Windows reports AltGr as Ctrl with Alt: so off a Mac, Ctrl with
 * Alt and a key that types a character is taken for AltGr's, never a
 * shortcut; a named key (F5) with them still is one. */
export function matterPress(
  chords: readonly Chord[],
  input: {
    key: string;
    code: string;
    meta: boolean;
    control: boolean;
    alt: boolean;
    shift: boolean;
    isComposing: boolean;
  },
  mac: boolean,
): PagePress | undefined {
  if (input.isComposing) return undefined;
  const press = {
    key: input.key,
    code: input.code,
    metaKey: input.meta,
    ctrlKey: input.control,
    altKey: input.alt,
    shiftKey: input.shift,
  };
  // A named key (F5, an arrow) types nothing, so it is never AltGr's.
  const character = [...input.key].length === 1;
  const typed = { ...press, getModifierState: () => input.control && input.alt && character };
  return chords.some((chord) => pressMatches(typed, chord, mac)) ? press : undefined;
}

/** A shortcut a quark takes from its page (`WebDirectives.shortcuts`). */
export type Shortcut = NonNullable<WebDirectives["shortcuts"]>[number];

/** The shortcut a key the person pressed is, as Electron reports it before
 * the page has it: its key without case and exactly its modifiers. */
export function shortcutOf(
  shortcuts: readonly Shortcut[],
  input: { key: string; meta: boolean; control: boolean; alt: boolean; shift: boolean },
): Shortcut | undefined {
  const key = input.key.toLowerCase();
  return shortcuts.find(
    (shortcut) =>
      shortcut.key.toLowerCase() === key &&
      !!shortcut.meta === input.meta &&
      !!shortcut.ctrl === input.control &&
      !!shortcut.alt === input.alt &&
      !!shortcut.shift === input.shift,
  );
}

const TEXT_CHARS = 300;

/** What a right-click tells its quark (`WebContextMenu`), bounded: a URL is
 * whole or left out, as one cut short would lead elsewhere. */
export function contextMenuOf(params: ContextMenuParams): WebContextMenu {
  const url = (value: string) => (value.length <= WEB_LIMITS.urlChars ? value : "");
  const text = (value: string) => value.slice(0, TEXT_CHARS);
  const flags = params.editFlags;
  return {
    linkURL: url(params.linkURL),
    linkText: text(params.linkText),
    mediaType: params.mediaType,
    srcURL: url(params.srcURL),
    selectionText: text(params.selectionText),
    isEditable: params.isEditable,
    misspelledWord: text(params.misspelledWord),
    dictionarySuggestions: params.dictionarySuggestions.slice(0, 5).map(text),
    editFlags: {
      canCut: flags.canCut,
      canCopy: flags.canCopy,
      canPaste: flags.canPaste,
      canSelectAll: flags.canSelectAll,
      canUndo: flags.canUndo,
      canRedo: flags.canRedo,
    },
  };
}

/** DevTools' modifier bits, as Electron names each. */
const MODIFIER_BITS: [number, "alt" | "control" | "meta" | "shift"][] = [
  [1, "alt"],
  [2, "control"],
  [4, "meta"],
  [8, "shift"],
];
/** DOM key names Electron knows by another. */
const KEY_NAMES: Record<string, string> = {
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  " ": "Space",
};

/** Why a DevTools key can't go to the page's own widget (`keyEventsOf`):
 * its editing commands would run where the window's focus routes them, which
 * may be Matter's own page, and Electron sends a key only by its name. */
function keyRefusal(params: Record<string, unknown>): string | undefined {
  if (Array.isArray(params.commands) && params.commands.length)
    return "A key's editing commands aren't sent: edit through the page itself.";
  if (!["keyDown", "rawKeyDown", "keyUp", "char"].includes(String(params.type)))
    return "A key's type is keyDown, rawKeyDown, keyUp or char.";
  const named = (field: string) => typeof params[field] === "string" && params[field] !== "";
  if (params.type === "char" ? !named("text") && !named("key") : !named("key"))
    return params.type === "char"
      ? "A char key needs its text."
      : "A key needs its key, as KeyboardEvent.key names it: a key code alone isn't sent.";
  return undefined;
}

/** A DevTools key (`Input.dispatchKeyEvent`) as the Electron input events
 * that make it, for the page's own widget: a key down with text is the key
 * and its character, as DevTools makes it. `code`, `location` and the key
 * code are Electron's to derive from the key. */
export function keyEventsOf(params: Record<string, unknown>): KeyboardInputEvent[] {
  const key = typeof params.key === "string" ? params.key : "";
  const text = typeof params.text === "string" ? params.text : "";
  const bits = typeof params.modifiers === "number" ? params.modifiers : 0;
  const modifiers: KeyboardInputEvent["modifiers"] = [
    ...MODIFIER_BITS.flatMap(([bit, name]) => (bits & bit ? [name] : [])),
  ];
  const keyCode = KEY_NAMES[key] ?? (key || text);
  switch (params.type) {
    case "keyDown":
      return [
        { type: "keyDown", keyCode, modifiers },
        ...(text ? [{ type: "char" as const, keyCode: text, modifiers }] : []),
      ];
    case "rawKeyDown":
      return [{ type: "keyDown", keyCode, modifiers }];
    case "keyUp":
      return [{ type: "keyUp", keyCode, modifiers }];
    case "char":
      return [{ type: "char", keyCode: text || key, modifiers }];
    default:
      return [];
  }
}

/** A picture's pixels (Electron's premultiplied BGRA) over an opaque colour
 * (`#rrggbb`), as Matter's window would show them through the page. */
export function overColor(bitmap: Buffer, color: string): Buffer {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) =>
    Number.parseInt(color.slice(at, at + 2), 16),
  );
  const out = Buffer.alloc(bitmap.length);
  for (let at = 0; at + 3 < bitmap.length; at += 4) {
    const through = 255 - (bitmap[at + 3] ?? 0);
    out[at] = (bitmap[at] ?? 0) + Math.round((blue * through) / 255);
    out[at + 1] = (bitmap[at + 1] ?? 0) + Math.round((green * through) / 255);
    out[at + 2] = (bitmap[at + 2] ?? 0) + Math.round((red * through) / 255);
    out[at + 3] = 255;
  }
  return out;
}
