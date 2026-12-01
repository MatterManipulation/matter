import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { ContextMenuParams } from "electron";
import { describe, expect, it } from "vitest";
import { type Chord, parseShortcut } from "../src/sdk/shortcuts.ts";
import { WEB_LIMITS } from "../src/sdk/web.ts";
import { webDirectivesSchema } from "../src/sdk/web-schema.ts";
import {
  allPermitted,
  commandRefusal,
  contextMenuOf,
  destinationOf,
  keyEventsOf,
  matterPress,
  overColor,
  partitionOf,
  permissionVerdict,
  placeholderHandle,
  shortcutOf,
  siteOf,
} from "../src/shell/web-rules.ts";

describe("sites", () => {
  it("are exactly scheme, host and port, the default port written out", () => {
    expect(siteOf("https://Shop.Example.com/cart?x=1")).toBe("https://shop.example.com:443");
    expect(siteOf("http://localhost:5173/")).toBe("http://localhost:5173");
    expect(siteOf("http://127.0.0.1:5173/")).toBe("http://127.0.0.1:5173");
    expect(siteOf("http://[::1]:8080/")).toBe("http://[::1]:8080");
    expect(siteOf("http://example.com")).toBe("http://example.com:80");
  });
  it("are none for what isn't a page", () => {
    for (const url of ["about:blank", "file:///etc/passwd", "data:text/html,x", "nonsense"])
      expect(siteOf(url)).toBeUndefined();
  });
});

describe("destinations", () => {
  it("load pages, and about:blank only as a blank popup", () => {
    expect(destinationOf("https://a.example/", "main")).toBe("load");
    expect(destinationOf("about:blank", "main")).toBe("blank");
    expect(destinationOf("about:srcdoc", "main")).toBe("refused");
    expect(destinationOf("about:srcdoc", "sub")).toBe("load");
    expect(destinationOf("data:text/html,<p>", "sub")).toBe("load");
  });
  it("refuse what reaches files, runs script or shows the browser's own pages", () => {
    for (const url of [
      "data:text/html,<script>",
      "file:///Users",
      "javascript:alert(1)",
      "chrome://settings",
      "view-source:https://a.example",
      "devtools://devtools",
      "filesystem:https://a.example/x",
      "about:config",
    ])
      expect(destinationOf(url, "main"), url).toBe("refused");
  });
  it("open only the apps it lists", () => {
    expect(destinationOf("mailto:a@b.example", "main")).toBe("app");
    expect(destinationOf("zoommtg://zoom.us/join?x", "main")).toBe("app");
    expect(destinationOf("ms-msdt:/id", "main")).toBe("refused");
    expect(destinationOf("search-ms:query=x", "main")).toBe("refused");
  });
});

describe("partitions", () => {
  it("are opaque and the quark's own, kept on disk", () => {
    const id = "6f1c2a1e-6c5a-4a8e-9f3e-0d6c1d2b3a4f";
    expect(partitionOf("i1", { id, kind: "persistent" })).toBe(`persist:web:i1:${id}`);
    expect(partitionOf("i2", { id, kind: "persistent" })).not.toBe(
      partitionOf("i1", { id, kind: "persistent" }),
    );
  });
  it("are named by the window only as a placeholder with a handle", () => {
    expect(placeholderHandle(`matter-web:${"ab".repeat(16)}`)).toBe("ab".repeat(16));
    expect(placeholderHandle("persist:web:i1:x")).toBeUndefined();
    expect(placeholderHandle("matter-web:../x")).toBeUndefined();
    expect(placeholderHandle(undefined)).toBeUndefined();
  });
});

describe("permissions", () => {
  it("ask for the camera, microphone, location and clipboard, and refuse the rest, fullscreen included", () => {
    expect(permissionVerdict("fullscreen")).toBe("deny");
    expect(permissionVerdict("media", ["audio", "video"])).toEqual({
      ask: ["microphone", "camera"],
    });
    expect(permissionVerdict("media", ["audio"])).toEqual({ ask: ["microphone"] });
    expect(permissionVerdict("geolocation")).toEqual({ ask: ["location"] });
    expect(permissionVerdict("clipboard-read")).toEqual({ ask: ["clipboard-read"] });
    expect(permissionVerdict("clipboard-sanitized-write")).toEqual({ ask: ["clipboard-write"] });
    for (const permission of [
      "notifications",
      "display-capture",
      "midi",
      "midiSysex",
      "idle-detection",
      "window-management",
      "fileSystem",
      "storage-access",
      "mediaKeySystem",
      "keyboardLock",
      "openExternal",
      "unknown",
    ])
      expect(permissionVerdict(permission), permission).toBe("deny");
  });
});

describe("what a page may use unasked", () => {
  it("is what its directives allow, every part of it", () => {
    const permitted = new Set(["camera https://a.example:443"]);
    expect(allPermitted(permitted, ["camera"], "https://a.example:443")).toBe(true);
    expect(allPermitted(permitted, ["camera", "microphone"], "https://a.example:443")).toBe(false);
    expect(allPermitted(permitted, ["camera"], "https://b.example:443")).toBe(false);
  });
});

describe("what a quark's commands reach", () => {
  it("reaches its page's own domains", () => {
    expect(commandRefusal("Runtime.evaluate", { expression: "1" })).toBeUndefined();
    expect(commandRefusal("Input.dispatchMouseEvent", { type: "mouseMoved" })).toBeUndefined();
    expect(commandRefusal("Accessibility.getFullAXTree", {})).toBeUndefined();
  });
  it("reaches no other target, session, browser context, browser or storage", () => {
    for (const method of [
      "Target.getTargets",
      "Browser.close",
      "Storage.clearDataForOrigin",
      "Security.setIgnoreCertificateErrors",
      "IO.read",
      "Tracing.start",
    ])
      expect(commandRefusal(method, {}), method).toEqual(expect.any(String));
    for (const key of ["targetId", "sessionId", "browserContextId"])
      expect(commandRefusal("Runtime.evaluate", { [key]: "x" }), key).toEqual(expect.any(String));
  });
  it("neither sets where downloads go, closes, crashes or reloads the page around Matter", () => {
    for (const method of [
      "Page.setDownloadBehavior",
      "Page.close",
      "Page.crash",
      "Page.reload",
      "Input.synthesizeScrollGesture",
    ])
      expect(commandRefusal(method, {}), method).toEqual(expect.any(String));
  });
  it("loads only web pages", () => {
    expect(commandRefusal("Page.navigate", { url: "https://example.com/" })).toBeUndefined();
    expect(commandRefusal("Page.navigate", { url: "about:blank" })).toBeUndefined();
    for (const url of ["file:///etc/hosts", "javascript:alert(1)", "chrome://settings", 7])
      expect(commandRefusal("Page.navigate", { url }), String(url)).toEqual(expect.any(String));
    expect(commandRefusal("Fetch.continueRequest", { requestId: "1", url: "file:///x" })).toEqual(
      expect.any(String),
    );
    expect(commandRefusal("Fetch.continueRequest", { requestId: "1" })).toBeUndefined();
    expect(
      commandRefusal("Network.continueInterceptedRequest", {
        interceptionId: "1",
        url: "file:///etc/hosts",
      }),
    ).toEqual(expect.any(String));
  });
});

describe("shortcuts a quark takes from its page", () => {
  const accepts = (shortcuts: unknown) =>
    Result.isSuccess(
      Schema.decodeUnknownResult(webDirectivesSchema, { onExcessProperty: "error" })({ shortcuts }),
    );
  it("hold Cmd, Ctrl or Alt, or are a function key, so nothing typed into a page is ever one", () => {
    expect(
      accepts([
        { key: "l", meta: true },
        { key: "t", ctrl: true },
        { key: "[", alt: true },
      ]),
    ).toBe(true);
    expect(accepts([{ key: "F5" }, { key: "F24", shift: true }])).toBe(true);
    expect(accepts([{ key: "a" }])).toBe(false);
    expect(accepts([{ key: "A", shift: true }])).toBe(false);
    expect(accepts([{ key: "F25" }])).toBe(false);
    expect(accepts([{ key: "Enter" }])).toBe(false);
    expect(accepts(Array.from({ length: 33 }, (_, at) => ({ key: `${at}`, meta: true })))).toBe(
      false,
    );
  });
  it("match a key without case and its modifiers exactly", () => {
    const declared = [
      { key: "l", meta: true as const },
      { key: "T", meta: true as const, shift: true as const },
    ];
    const pressed = (
      key: string,
      held: Partial<Record<"meta" | "control" | "alt" | "shift", boolean>>,
    ) =>
      shortcutOf(declared, { key, meta: false, control: false, alt: false, shift: false, ...held });
    expect(pressed("L", { meta: true })).toEqual(declared[0]);
    expect(pressed("t", { meta: true, shift: true })).toEqual(declared[1]);
    expect(pressed("l", { meta: true, shift: true })).toBeUndefined();
    expect(pressed("l", { control: true })).toBeUndefined();
    expect(pressed("l", {})).toBeUndefined();
  });
});

describe("Matter's own shortcuts, pressed in a page", () => {
  const chords = ["Mod+K", "Mod+Shift+P", "F6"].map((text) => parseShortcut(text) as Chord);
  const input = (key: string, code: string, held: Partial<Parameters<typeof matterPress>[1]>) => ({
    key,
    code,
    meta: false,
    control: false,
    alt: false,
    shift: false,
    isComposing: false,
    ...held,
  });
  it("are the press Matter's page resolves, with Mod as the platform's own key", () => {
    expect(matterPress(chords, input("k", "KeyK", { control: true }), false)).toEqual({
      key: "k",
      code: "KeyK",
      metaKey: false,
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
    });
    expect(matterPress(chords, input("k", "KeyK", { meta: true }), true)).toMatchObject({
      metaKey: true,
    });
    expect(matterPress(chords, input("k", "KeyK", { meta: true }), false)).toBeUndefined();
    expect(matterPress(chords, input("P", "KeyP", { control: true, shift: true }), false)).toEqual(
      expect.objectContaining({ key: "P", shiftKey: true }),
    );
    expect(matterPress(chords, input("F6", "F6", {}), false)).toBeDefined();
  });
  it("are never a key typed, another combination, or a key an input method composes with", () => {
    expect(matterPress(chords, input("k", "KeyK", {}), false)).toBeUndefined();
    expect(matterPress(chords, input("k", "KeyK", { control: true, alt: true }), false)).toBe(
      undefined,
    );
    expect(matterPress(chords, input("j", "KeyJ", { control: true }), false)).toBeUndefined();
    expect(
      matterPress(chords, input("k", "KeyK", { control: true, isComposing: true }), false),
    ).toBeUndefined();
    expect(matterPress([], input("k", "KeyK", { control: true }), false)).toBeUndefined();
  });
  it("leave AltGr's characters alone where it is told as Ctrl with Alt", () => {
    const bound = [parseShortcut("Ctrl+Alt+Q") as Chord];
    const held = { control: true, alt: true };
    // A German layout's @ is AltGr+Q, which Windows reports as Ctrl+Alt+Q.
    expect(matterPress(bound, input("@", "KeyQ", held), false)).toBeUndefined();
    expect(matterPress(bound, input("q", "KeyQ", held), false)).toBeDefined();
    // On a Mac, Option types the symbol and Ctrl with it is a shortcut.
    expect(matterPress(bound, input("œ", "KeyQ", held), true)).toBeDefined();
    // A key that types nothing is never AltGr's character.
    const named = [parseShortcut("Ctrl+Alt+F5") as Chord];
    expect(matterPress(named, input("F5", "F5", held), false)).toBeDefined();
  });
});

describe("a right-click in a page, as its quark hears it", () => {
  const params = {
    x: 30,
    y: 40,
    linkURL: "",
    linkText: "",
    mediaType: "none",
    srcURL: "",
    selectionText: "",
    isEditable: false,
    misspelledWord: "",
    dictionarySuggestions: [] as string[],
    editFlags: {
      canUndo: false,
      canRedo: true,
      canCut: false,
      canCopy: true,
      canPaste: true,
      canDelete: false,
      canSelectAll: true,
      canEditRichly: false,
    },
    frameURL: "https://example.com/",
    pageURL: "https://example.com/",
  } as ContextMenuParams;
  it("is what Electron says was clicked, bounded: a URL whole or left out, text and suggestions cut", () => {
    expect(
      contextMenuOf({
        ...params,
        linkURL: "https://example.com/a",
        linkText: "x".repeat(400),
        mediaType: "image",
        srcURL: `data:image/png;base64,${"A".repeat(WEB_LIMITS.urlChars)}`,
        isEditable: true,
        selectionText: "helo",
        misspelledWord: "helo",
        dictionarySuggestions: ["hello", "help", "hell", "halo", "hero", "held"],
      }),
    ).toEqual({
      linkURL: "https://example.com/a",
      linkText: "x".repeat(300),
      mediaType: "image",
      srcURL: "",
      selectionText: "helo",
      isEditable: true,
      misspelledWord: "helo",
      dictionarySuggestions: ["hello", "help", "hell", "halo", "hero"],
      editFlags: {
        canCut: false,
        canCopy: true,
        canPaste: true,
        canSelectAll: true,
        canUndo: false,
        canRedo: true,
      },
    });
  });
});

describe("a command's keys, as the page's own widget takes them", () => {
  it("are a key and its character, with Electron's names and modifiers", () => {
    expect(keyEventsOf({ type: "keyDown", key: "a", text: "a" })).toEqual([
      { type: "keyDown", keyCode: "a", modifiers: [] },
      { type: "char", keyCode: "a", modifiers: [] },
    ]);
    expect(keyEventsOf({ type: "rawKeyDown", key: "ArrowRight", modifiers: 8 })).toEqual([
      { type: "keyDown", keyCode: "Right", modifiers: ["shift"] },
    ]);
    expect(keyEventsOf({ type: "keyDown", key: "l", modifiers: 4 | 2 })).toEqual([
      { type: "keyDown", keyCode: "l", modifiers: ["control", "meta"] },
    ]);
    expect(keyEventsOf({ type: "keyUp", key: " " })).toEqual([
      { type: "keyUp", keyCode: "Space", modifiers: [] },
    ]);
    expect(keyEventsOf({ type: "char", text: "é" })).toEqual([
      { type: "char", keyCode: "é", modifiers: [] },
    ]);
    expect(keyEventsOf({ type: "mousePressed" })).toEqual([]);
  });
  it("are refused, naming what's missing, when they have no key Electron can send", () => {
    expect(
      commandRefusal("Input.dispatchKeyEvent", { type: "rawKeyDown", windowsVirtualKeyCode: 13 }),
    ).toMatch(/key/);
    expect(commandRefusal("Input.dispatchKeyEvent", { type: "char" })).toMatch(/text/);
    expect(commandRefusal("Input.dispatchKeyEvent", { type: "keyPress", key: "a" })).toMatch(
      /type/,
    );
    expect(
      commandRefusal("Input.dispatchKeyEvent", { type: "keyDown", key: "a", text: "a" }),
    ).toBeUndefined();
    expect(commandRefusal("Input.dispatchKeyEvent", { type: "char", text: "é" })).toBeUndefined();
  });
  it("aren't sent with editing commands, nor is a composition: the window's focus routes those", () => {
    expect(
      commandRefusal("Input.dispatchKeyEvent", { type: "rawKeyDown", commands: ["paste"] }),
    ).toBeDefined();
    expect(
      commandRefusal("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", commands: [] }),
    ).toBeUndefined();
    expect(commandRefusal("Input.imeSetComposition", { text: "q" })).toBeDefined();
    expect(commandRefusal("Input.insertText", { text: "q" })).toBeUndefined();
  });
});

describe("a page's picture over Matter's window colour", () => {
  it("shows the colour where the page draws nothing, keeps what it draws, and blends what it half draws", () => {
    // Premultiplied BGRA: transparent, opaque red, and red at half.
    const page = Buffer.from([0, 0, 0, 0, 0, 0, 255, 255, 0, 0, 128, 128]);
    expect([...overColor(page, "#204060")]).toEqual([
      0x60,
      0x40,
      0x20,
      255,
      0,
      0,
      255,
      255,
      0x30,
      0x20,
      128 + 0x10,
      255,
    ]);
  });
});
