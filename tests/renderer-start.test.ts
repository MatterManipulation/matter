// Matter's page's first chunk against a real door on a socket at 127.0.0.1:
// how a start that fails stays visible, when a started page reloads, and
// how a page with no preload starts on its own.
// Its document is jsdom's, on Node's own WebSocket, which jsdom's
// environment would replace with one that can't open.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AppStart, HeldSocket, Start } from "../src/contract/start.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import type { DocumentAnswer } from "../src/renderer/come-back.ts";
import { connect } from "../src/renderer/connect.ts";
import { type Here, startRenderer } from "../src/renderer/startup.ts";
import { served } from "./served-door.ts";

// jsdom has no bundled declarations; only its document is needed.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    html?: string,
    options?: { pretendToBeVisual?: boolean },
  ) => { window: Window & typeof globalThis };
};

beforeEach(() => {
  const { window } = new JSDOM();
  vi.stubGlobal("document", window.document);
  vi.stubGlobal("window", window);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** A root to draw in. */
const rooted = () => {
  const root = document.createElement("div");
  document.body.append(root);
  return root;
};
/** What the page shows as its start's failure. */
const alert = (root: HTMLElement) => ({
  title: root.querySelector('[role="alert"] h1')?.textContent,
  guidance: root.querySelector('[role="alert"] p')?.textContent,
});

/** The page in the app, at `app://matter`, where `reload` loads it again;
 * `href` puts it elsewhere. */
const at = (reload: () => void, more: Partial<Here> = {}): Here => ({
  href: "app://matter/index.html",
  platform: "Linux x86_64",
  reload,
  document: () => Promise.reject(new Error("unreachable")),
  loadsAgain: () => false,
  connected: () => {},
  ...more,
});

/** A door, and the page's reloads, counted; with `bare`, it lets in a page
 * with no ticket. */
async function door(bare = false) {
  const reloads = { count: 0 };
  return {
    ...(await served(
      makeDoor<never>(() => {}),
      undefined,
      undefined,
      bare,
    )),
    reloads,
    reload: at(() => {
      reloads.count += 1;
    }),
  };
}

/** Connects, then draws `drawn`; `opened` holds the page's socket. */
const drawing =
  (root: HTMLElement, opened?: { socket?: HeldSocket }) =>
  async (socket: HeldSocket, start: Parameters<typeof connect>[1]) => {
    if (opened) opened.socket = socket;
    await connect(socket, start);
    root.textContent = "Loaded";
  };

test("a page of another build than main's stops before loading Matter, in the build's words, and never reloads", async () => {
  const { start, reloads, reload } = await door();
  const root = rooted();
  await startRenderer(root, Promise.resolve(start()), "another-build", drawing(root), reload);
  expect(alert(root)).toEqual({
    title: "Matter was updated while it ran",
    guidance: "Restart Matter.",
  });
  expect(reloads.count).toBe(0);
});

test("a first connect that fails shows the restart guidance and never reloads; a page given no ticket shows it too", async () => {
  const { start, reloads, reload } = await door();
  const spent = start();
  // A newer ask replaced its ticket: the door lets it in nowhere.
  start();
  const root = rooted();
  await startRenderer(root, Promise.resolve(spent), "this-build", drawing(root), reload);
  expect(alert(root)).toMatchObject({ title: "Matter's connection closed" });
  expect(alert(root).guidance).toContain("Restart Matter");
  const none = rooted();
  await startRenderer(none, Promise.resolve(null), "this-build", drawing(none), reload);
  expect(alert(none).title).toBe("Matter couldn't connect its window");
  expect(reloads.count).toBe(0);
});

test("a browser's page whose first connect fails says to reload it, never to restart or rebuild Matter", async () => {
  // A door that lets in no page without a ticket.
  const { port, reloads, reload } = await door();
  const root = rooted();
  await startRenderer(root, undefined, "this-build", drawing(root), {
    ...reload,
    href: `http://127.0.0.1:${port}/index.html`,
  });
  expect(alert(root)).toEqual({
    title: "Matter's connection closed",
    guidance: "Reload this page.",
  });
  expect(reloads.count).toBe(0);
});

test("a page waits for its start, then opens its socket with the ticket the start brings", async () => {
  const { start, sent, reload } = await door();
  let given: (start: AppStart) => void = () => {};
  const asked = new Promise<AppStart>((resolve) => {
    given = resolve;
  });
  const root = rooted();
  const started = startRenderer(root, asked, "this-build", drawing(root), reload);
  expect(alert(root).title).toBeUndefined();
  // The ticket is issued only now: a socket opened before the start came
  // would have had none to open with.
  given(start());
  await started;
  expect(root.textContent).toBe("Loaded");
  expect(sent()).toBe(1);
});

test("a page that fails to load what draws it says why", async () => {
  const { start, reload } = await door();
  const root = rooted();
  await startRenderer(
    root,
    Promise.resolve(start()),
    "this-build",
    async () => {
      throw new Error("Cannot load bundle");
    },
    reload,
  );
  expect(alert(root).title).toBe("Cannot load bundle");
});

test("a started page reloads when its socket closes, and not when Matter closes it as it quits", async () => {
  const { start, close } = await door();
  // A frame the door can't read: the door closes the socket, and the page reloads.
  const root = rooted();
  const first: { socket?: HeldSocket } = {};
  let reloaded = () => {};
  const reloading = new Promise<void>((resolve) => {
    reloaded = resolve;
  });
  await startRenderer(
    root,
    Promise.resolve(start()),
    "this-build",
    drawing(root, first),
    at(() => reloaded()),
  );
  expect(root.textContent).toBe("Loaded");
  first.socket?.socket.send("not a frame");
  await reloading;
  // The page after it, as Matter quits: its socket closes, and it stays.
  const next = rooted();
  const second: { socket?: HeldSocket } = {};
  let reloads = 0;
  await startRenderer(
    next,
    Promise.resolve(start()),
    "this-build",
    drawing(next, second),
    at(() => {
      reloads += 1;
    }),
  );
  await close();
  // The page heard the close before this does: it was listening first.
  expect(await second.socket?.closed).toMatchObject({ code: 1001 });
  expect(reloads).toBe(0);
});

/** What a page with no preload opened, by a socket that records its address
 * and closes, unopened. */
function recordedSockets() {
  const opened: string[] = [];
  vi.stubGlobal(
    "WebSocket",
    class extends EventTarget {
      binaryType = "blob";
      constructor(url: string) {
        super();
        opened.push(url);
      }
      close() {}
    },
  );
  return opened;
}

test("a page with no preload loaded over HTTPS opens its socket at its own origin with no ticket, and starts as a browser's", async () => {
  const opened = recordedSockets();
  const root = rooted();
  let started: Start | undefined;
  await startRenderer(
    root,
    undefined,
    "this-build",
    async (_socket, start) => {
      started = start;
      // What its connection would build: the bridge it says its presence on.
      window.matter = { presence: async () => {} } as unknown as typeof window.matter;
    },
    at(() => {}, { href: "https://mac.example.ts.net:8443/index.html", platform: "MacIntel" }),
  );
  expect(opened).toEqual(["wss://mac.example.ts.net:8443/?renderer=this-build"]);
  expect(started).toMatchObject({
    kind: "browser",
    platform: "darwin",
    windowState: { fullScreen: false },
    served: {
      files: "https://mac.example.ts.net:8443/files",
      apps: "https://mac.example.ts.net:8443/mcp-apps",
    },
  });
  expect(started?.pathOf(new File([], "notes.txt"))).toBeNull();
  // Over plain HTTP, its socket is plain too.
  await startRenderer(
    rooted(),
    undefined,
    "this-build",
    async () => {
      window.matter = { presence: async () => {} } as unknown as typeof window.matter;
    },
    at(() => {}, { href: "http://127.0.0.1:4100/" }),
  );
  expect(opened.at(-1)).toBe("ws://127.0.0.1:4100/?renderer=this-build");
});

test("in the app, a page with no preload opens nothing and says it couldn't connect, as before", async () => {
  const opened = recordedSockets();
  const root = rooted();
  await startRenderer(
    root,
    undefined,
    "this-build",
    drawing(root),
    at(() => {}),
  );
  expect(alert(root).title).toBe("Matter couldn't connect its window");
  expect(opened).toEqual([]);
});

test("a page with no preload of another build loads again once, then says the build's words; one of Matter's build forgets that it did", async () => {
  const { port, close } = await door(true);
  let reloads = 0;
  let marked = false;
  let forgot = 0;
  const here = at(
    () => {
      reloads += 1;
    },
    {
      href: `http://127.0.0.1:${port}/index.html`,
      loadsAgain: () => {
        const first = !marked;
        marked = true;
        return first;
      },
      connected: () => {
        forgot += 1;
      },
    },
  );
  const first = rooted();
  await startRenderer(first, undefined, "another-build", drawing(first), here);
  expect(reloads).toBe(1);
  expect(alert(first).title).toBeUndefined();
  // The document it loaded is still of another build: it stays, and says so.
  const again = rooted();
  await startRenderer(again, undefined, "another-build", drawing(again), here);
  expect(reloads).toBe(1);
  expect(alert(again)).toEqual({
    title: "Matter was updated while it ran",
    guidance: "Restart Matter.",
  });
  expect(forgot).toBe(0);
  const { root: right, until } = shownPage();
  await startRenderer(right, undefined, "this-build", drawing(right), {
    ...here,
    document: async () => ({ status: 404, notPaired: true }),
  });
  expect(right.textContent).toBe("Loaded");
  expect(forgot).toBe(1);
  // It ends here, as a device Matter doesn't know: nothing of it runs after the test.
  await close();
  await until(() => alert(right).title === "This device isn't paired with Matter");
});

/** A shown page of `index.html`'s own first styles, with Matter's root and,
 * beside it on the body, a card as a waiting dialog draws one. */
function shownPage() {
  const { window } = new JSDOM("", { pretendToBeVisual: true });
  vi.stubGlobal("document", window.document);
  vi.stubGlobal("window", window);
  vi.stubGlobal("MutationObserver", window.MutationObserver);
  const style = document.createElement("style");
  style.textContent = /<style>([^<]*)<\/style>/.exec(
    readFileSync("src/renderer/index.html", "utf8"),
  )?.[1] as string;
  document.head.append(style);
  const root = document.createElement("div");
  root.id = "root";
  const card = document.createElement("div");
  card.setAttribute("role", "dialog");
  document.body.append(root, card);
  /** Answers once `found` holds, as the body changes. */
  const until = (found: () => boolean) =>
    new Promise<void>((done) => {
      const look = () => {
        if (!found()) return;
        observer.disconnect();
        done();
      };
      const observer = new window.MutationObserver(look);
      observer.observe(document.body, { subtree: true, childList: true, attributes: true });
      look();
    });
  const shown = (element: Element) => window.getComputedStyle(element).display !== "none";
  return { root, card, until, shown };
}

test("Reconnecting turns off everything of Matter's on the page, its cards beside the root too, and Matter's own 404 leaves only the words", async () => {
  const { port, close } = await door(true);
  const { root, card, until, shown } = shownPage();
  let answer: (answer: DocumentAnswer) => void = () => {};
  await startRenderer(
    root,
    undefined,
    "this-build",
    drawing(root),
    at(() => {}, {
      href: `http://127.0.0.1:${port}/index.html`,
      document: () =>
        new Promise((answered) => {
          answer = answered;
        }),
    }),
  );
  expect(root.textContent).toBe("Loaded");
  await close();
  await until(() => document.querySelector(".matter-reconnecting") !== null);
  const line = document.querySelector(".matter-reconnecting");
  expect(line?.textContent).toBe("Reconnecting");
  expect([root, card, line].map((each) => each?.hasAttribute("inert"))).toEqual([
    true,
    true,
    false,
  ]);
  // A dialog drawn after it is off too.
  const later = document.createElement("div");
  document.body.append(later);
  await until(() => later.hasAttribute("inert"));

  // Matter's word that it isn't paired: the words alone, nothing else of Matter's on screen.
  answer({ status: 404, notPaired: true });
  await until(() => alert(root).title === "This device isn't paired with Matter");
  expect(alert(root).guidance).toBe(
    "Pair it in Settings → Connections, in Matter on the computer.",
  );
  expect(document.querySelector(".matter-reconnecting")).toBeNull();
  expect([root, card, later].map(shown)).toEqual([true, false, false]);
  expect(root.hasAttribute("inert")).toBe(false);
});

test("a start that fails leaves only its words on screen", async () => {
  const { root, card, shown } = shownPage();
  await startRenderer(
    root,
    Promise.resolve(null),
    "this-build",
    drawing(root),
    at(() => {}),
  );
  expect(alert(root).title).toBe("Matter couldn't connect its window");
  expect([root, card].map(shown)).toEqual([true, false]);
});

test("a browser's page that can't load itself comes back by itself once, then says so in plain words, or that it isn't paired; the app says why", async () => {
  // What a browser throws when a file of the page doesn't arrive.
  const fault = new Error("Failed to fetch dynamically imported module: https://x/assets/a.js");
  const broken = () => Promise.reject(fault);
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const { port, close, start, reload } = await door(true);
  const browser = (more: Partial<Here>) =>
    at(() => {}, { href: `http://127.0.0.1:${port}/index.html`, ...more });

  // The first time since it connected: it asks for its document and loads
  // again when Matter answers, with nothing for the person to read.
  const { root } = shownPage();
  let reloads = 0;
  await startRenderer(root, undefined, "this-build", broken, {
    ...browser({
      loadsAgain: () => true,
      document: async () => ({ status: 200, notPaired: false }),
    }),
    reload: () => {
      reloads += 1;
    },
  });
  await vi.waitFor(() => expect(reloads).toBe(1));
  expect(alert(root).title).toBeUndefined();

  // It already did: plain words, and never the browser's.
  const said = async (document: Here["document"]) => {
    const again = rooted();
    await startRenderer(again, undefined, "this-build", broken, browser({ document }));
    return alert(again);
  };
  const notLoaded = { title: "Matter didn't load on this device", guidance: "Reload this page." };
  expect(await said(async () => ({ status: 200, notPaired: false }))).toEqual(notLoaded);
  expect(await said(() => Promise.reject(new Error("off")))).toEqual(notLoaded);
  // A 404 that isn't Matter's word, as a gateway answers in front of a Matter
  // that is quitting or starting: not loaded, never that it isn't paired.
  expect(await said(async () => ({ status: 404, notPaired: false }))).toEqual(notLoaded);
  expect(await said(async () => ({ status: 404, notPaired: true }))).toEqual({
    title: "This device isn't paired with Matter",
    guidance: "Pair it in Settings → Connections, in Matter on the computer.",
  });
  expect(logged).toHaveBeenCalledTimes(5);

  // The app's window says what was thrown: there it is a fault to report.
  const app = rooted();
  await startRenderer(app, Promise.resolve(start()), "this-build", broken, reload);
  expect(alert(app).title).toBe(fault.message);
  logged.mockRestore();
  await close();
});

/** A socket that closes with `code` before any frame, as a door does that
 * ends a page mid-start: Remote access turned off, a computer quitting, a
 * network gone as the page opens. */
const closingWith = (code: number) =>
  class extends EventTarget {
    binaryType = "blob";
    readyState = 0;
    constructor() {
      super();
      queueMicrotask(() => {
        this.readyState = 3;
        this.dispatchEvent(Object.assign(new Event("close"), { code, reason: "" }));
      });
    }
    send() {}
    close() {}
  };

test("a browser's page whose connection closes before its first frame comes back by itself, as one whose file didn't arrive; unpaired still says so", async () => {
  const browser = (reload: () => void) =>
    at(reload, {
      href: "http://127.0.0.1:1/index.html",
      loadsAgain: () => true,
      document: async () => ({ status: 200, notPaired: false }),
    });
  // An ordinary close: it asks for its document and loads again, with
  // nothing for the person to read.
  vi.stubGlobal("WebSocket", closingWith(1000));
  const { root } = shownPage();
  let reloads = 0;
  await startRenderer(
    root,
    undefined,
    "this-build",
    drawing(root),
    browser(() => {
      reloads += 1;
    }),
  );
  await vi.waitFor(() => expect(reloads).toBe(1));
  expect(alert(root).title).toBeUndefined();
  // Unpaired: its own words, and no coming back.
  vi.stubGlobal("WebSocket", closingWith(4003));
  const unpaired = rooted();
  let again = 0;
  await startRenderer(
    unpaired,
    undefined,
    "this-build",
    drawing(unpaired),
    browser(() => {
      again += 1;
    }),
  );
  expect(alert(unpaired).title).toBe("This device was unpaired");
  expect(again).toBe(0);
});

/** The declarations of every style rule, in every sheet and each of its
 * media, as `[selector, property → value]`. */
const declared = (sheets: StyleSheetList) => {
  const rules: [string, Map<string, string>][] = [];
  const walk = (list: CSSRuleList) => {
    for (const rule of list) {
      if ("cssRules" in rule) walk((rule as CSSGroupingRule).cssRules);
      if (!("selectorText" in rule)) continue;
      const { selectorText, style } = rule as CSSStyleRule;
      const properties = new Map<string, string>();
      for (const name of style) properties.set(name, style.getPropertyValue(name));
      rules.push([selectorText, properties]);
    }
  };
  for (const sheet of sheets) walk(sheet.cssRules);
  return rules;
};

test("a page that ends sets its ground and its words together, from one scheme, whatever Matter's theme", async () => {
  const { root } = shownPage();
  await startRenderer(
    root,
    Promise.resolve(null),
    "this-build",
    drawing(root),
    at(() => {}),
  );
  const said = root.querySelector('[role="alert"]') as Element;
  const rules = declared(document.styleSheets);
  // The element that lays the ground under the words gives them their colour too.
  const grounds = rules.filter(
    ([selector, properties]) =>
      (properties.has("background") || properties.has("background-color")) &&
      said.closest(selector) !== null,
  );
  expect(grounds.length).toBeGreaterThan(0);
  for (const [selector, properties] of grounds)
    expect([selector, properties.get("color")]).toEqual([selector, "var(--plain-text)"]);
  // Each scheme names both, so neither can come from one while the other comes from another.
  const schemes = rules.filter(([, properties]) => properties.has("--plain-ground"));
  expect(schemes.length).toBe(2);
  for (const [, properties] of schemes) expect(properties.has("--plain-text")).toBe(true);
});
