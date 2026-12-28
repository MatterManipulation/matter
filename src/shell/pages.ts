import { randomBytes } from "node:crypto";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import {
  BrowserWindow,
  type Input,
  session,
  type WebContents,
  type WebPreferences,
} from "electron";
import { DRAW_MS, type DrawFailed, PageStopped, PageTimedOut } from "../contract/desk-web.ts";
import {
  type DrawnPage,
  PAGE_HEIGHT_SEEN,
  PAGE_HEIGHT_SHOWN,
  PAGE_WIDTH,
  PAGES_PARTITION,
  type PageTheme,
} from "../sdk/pages.ts";
import type { PagePress } from "../sdk/shortcuts.ts";
import { watchCommandTaps } from "./command-taps.ts";
import { type PageLook, pageFaces } from "./page-faces.ts";
import {
  admitPage,
  ConsoleLines,
  PAGE_POLICY,
  PAGE_PREFERENCES,
  PAGE_PROXY,
  PAGE_SCHEME,
  type PageType,
  pageDocument,
  pageGoes,
  pageUrl,
  servedAddress,
  tokenOf,
} from "./page-rules.ts";
import { disableSessionSpellcheck } from "./spellcheck.ts";
import { type WebDeskInput, WebDeskSaid } from "./web-desk.ts";
import { WebPages } from "./web-surfaces.ts";

/** How long a page's scripts have to lay it out once it has loaded. */
const SETTLE_MS = 300;
/** How long a hidden page has to paint again at the height it is seen at. */
const PAINT_MS = 100;

/** What Matter's window hears of a page it shows, in Electron's turn. */
export interface PageHeard {
  /** A key in the page, before it hears it, that isn't Matter's own: true
   * keeps it from the page. */
  key(guest: WebContents, input: Input): boolean;
  /** A press of the mouse in the page. */
  pointer(): void;
}

/**
 * The pages agents show, served by their own Electron session, which loads
 * nothing but a page served now and grants nothing a page asks for. Matter's
 * page draws each in a `<webview>` this admits (`embed`), served until it is
 * dropped or the server says the connection that showed it is gone; a check
 * draws one in a hidden window (`draw`). Either way it runs under the same
 * preferences, policy and guards. What Matter's page hears of one (its
 * height, a wheel, a key of Matter's) is said to the server.
 */
export class Pages extends Context.Service<
  Pages,
  {
    /** Serves `html` with `theme`, in the person's type and corners (`look`),
     * for a frame of the page of the connection `asker`, under a URL of its
     * own, until it is dropped or `asker` is gone. */
    readonly show: (input: WebDeskInput<"showPage">) => Effect.Effect<string>;
    readonly drop: (url: string) => Effect.Effect<void>;
    /** The connection `asker` ended: no page it showed is served again. */
    readonly gone: (asker: string) => Effect.Effect<void>;
    /** Whether Matter's window may attach this `<webview>` as a page: only
     * one that loads a page served now, with a page's preferences whatever it
     * asked for (`admitPage`). */
    readonly admit: (
      preferences: WebPreferences,
      params: Record<string, string>,
    ) => Effect.Effect<boolean>;
    /** Matter's window: each `<webview>` admitted as a page is guarded as one,
     * and `heard` hears its keys and presses. */
    readonly embed: (contents: WebContents, heard: PageHeard) => Effect.Effect<void>;
    /** `html` drawn in a hidden window at the conversation's width, in
     * `theme` and `look`, as `show` serves it: its height and first console
     * lines, and when `seen`, a PNG of its top. One draws at a time, within
     * `DRAW_MS`; its window goes when it ends, fails or is interrupted. */
    readonly draw: (
      html: string,
      seen: boolean,
      theme: PageTheme,
      look: PageLook,
    ) => Effect.Effect<DrawnPage, DrawFailed>;
  }
>()("@matter/Pages") {
  /** `fonts` is Matter's window's font files' folder, whose faces pages carry. */
  static readonly layer = (fonts: string): Layer.Layer<Pages, never, WebPages | WebDeskSaid> =>
    Layer.effect(
      Pages,
      Effect.gen(function* () {
        const typeOf = yield* pageFaces(fonts);
        const served = yield* Ref.make<ServedPages>(new Map());
        const said = yield* pageSaid;
        const isServed = (token: string) => Ref.getUnsafe(served).has(token);
        // Electron's callbacks start work only through this, in the layer's scope.
        const start = yield* FiberSet.makeRuntime<never>();
        /** One hidden page at a time: checks never pile up processes. */
        const hidden = yield* Semaphore.make(1);
        const pages = yield* pagesSession(served);
        return Pages.of({
          show: Effect.fn("Pages.show")(function* ({ asker, html, theme, look }) {
            const document = pageDocument(html, theme, "transparent", yield* typeOf(look));
            return pageUrl(yield* serve(served, { document, asker }));
          }),
          drop: (url) => {
            const token = tokenOf(url);
            return token === undefined ? Effect.void : unserve(served, token);
          },
          gone: (asker) =>
            Ref.update(
              served,
              (all) => new Map([...all].filter(([, page]) => page.asker !== asker)),
            ),
          admit: (preferences, params) =>
            Effect.sync(() => admitPage(preferences, params, isServed)),
          embed: (contents, heard) =>
            Effect.sync(() => embed(pages, contents, { ...said, ...heard }, isServed)),
          draw: (html, seen, theme, look) =>
            Effect.flatMap(typeOf(look), (type) =>
              hidden.withPermit(Effect.scoped(drawHidden(served, start, html, seen, theme, type))),
            ),
        });
      }),
    );
}

/** A document served now, and the connection it is shown for: none for a
 * hidden draw's, served for the draw alone. */
interface ServedPage {
  readonly document: string;
  readonly asker?: string;
}
/** Each document served now, by its token. */
type ServedPages = ReadonlyMap<string, ServedPage>;
type Served = Ref.Ref<ServedPages>;

/** The pages' session, set up once: it serves only what is served now and
 * grants nothing. Its handlers stay registered for Matter's process: Electron
 * gives no way to remove a partition's. Its dead proxy is in place before
 * any page is served. */
const pagesSession = (served: Served) =>
  Effect.gen(function* () {
    const pages = session.fromPartition(PAGES_PARTITION);
    yield* Effect.promise(() => pages.setProxy(PAGE_PROXY));
    pages.protocol.handle(PAGE_SCHEME, (request) => {
      const token = tokenOf(request.url);
      const found = token === undefined ? undefined : Ref.getUnsafe(served).get(token);
      if (!found) return new Response("Not found", { status: 404 });
      return new Response(found.document, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": PAGE_POLICY,
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
        },
      });
    });
    // A served page's document is the one request this session makes.
    pages.webRequest.onBeforeRequest((details, callback) => {
      const token = tokenOf(details.url);
      callback({ cancel: token === undefined || !Ref.getUnsafe(served).has(token) });
    });
    pages.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    pages.setPermissionCheckHandler(() => false);
    pages.setDevicePermissionHandler(() => false);
    disableSessionSpellcheck(pages);
    pages.on("will-download", (event) => event.preventDefault());
    return pages;
  });

/** Serves `page` under a token of its own, until it is unserved. */
const serve = (served: Served, page: ServedPage) =>
  Effect.gen(function* () {
    const token = randomBytes(16).toString("hex");
    yield* Ref.update(served, (all) => new Map(all).set(token, page));
    return token;
  });

const unserve = (served: Served, token: string) =>
  Ref.update(served, (all) => {
    const rest = new Map(all);
    rest.delete(token);
    return rest;
  });

/** What Matter's page hears of a page it shows that it doesn't otherwise,
 * said to the server, and Matter's own keys pressed in it, which the shell
 * answers in Electron's turn from the shortcuts it holds (`WebPages`). */
interface Said {
  /** Its height as it lays out. */
  height(url: string, height: number): void;
  /** A wheel over it; the event names no direction. */
  wheel(url: string): void;
  /** A key pressed in it that is Matter's: Escape, which Matter's page
   * hears too, or one of Matter's shortcuts that work in a page, which it
   * doesn't. True keeps it from the page. */
  matterKey(url: string, input: Input): boolean;
  /** The command key tapped twice in it (`watchCommandTaps`). */
  commandTwice(url: string, press: PagePress): void;
}

const pageSaid = Effect.gen(function* () {
  const { said } = yield* WebDeskSaid;
  const webPages = yield* WebPages;
  // Electron asks in its turn whether the page has a key.
  const now = Effect.runSyncWith(yield* Effect.context<never>());
  return {
    height: (url, height) =>
      said({ type: "window", push: "matter.pages.onHeight", args: [url, height] }),
    wheel: (url) => said({ type: "window", push: "matter.pages.onWheel", args: [url] }),
    matterKey: (url, input) => {
      if (input.type !== "keyDown") return false;
      if (input.key === "Escape") {
        said({ type: "window", push: "matter.pages.onEscape", args: [url] });
        return false;
      }
      const press = now(webPages.shortcutOf(input));
      if (!press) return false;
      // As a quark's page passes it on, named by the page's own URL.
      if (!input.isAutoRepeat)
        said({ type: "window", push: "matter.web.onShortcut", args: [url, press] });
      return true;
    },
    commandTwice: (url, press) =>
      said({ type: "window", push: "matter.web.onShortcut", args: [url, press] }),
  } satisfies Said;
});

/** A page stays where it is: it opens no window, goes nowhere but its own
 * page again, can't hold its frame open, and its WebRTC takes no UDP, only
 * the session's proxy, which reaches no one. */
function guard(contents: WebContents, isServed: (token: string) => boolean) {
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-frame-navigate", (event) => {
    if (!pageGoes(event.url, event.isMainFrame, isServed)) event.preventDefault();
  });
  contents.on("will-redirect", (event) => event.preventDefault());
  contents.on("will-prevent-unload", (event) => event.preventDefault());
}

/** Matter's window: each `<webview>` of the pages' session is guarded as a
 * page, and what Matter's page doesn't otherwise hear goes to `heard`. */
function embed(
  pages: Electron.Session,
  contents: WebContents,
  heard: PageHeard & Said,
  isServed: (token: string) => boolean,
) {
  contents.on("did-attach-webview", (_event, guest) => {
    if (guest.session !== pages) return;
    guard(guest, isServed);
    guest.on("preferred-size-changed", (_changed, { height }) =>
      heard.height(servedAddress(guest.getURL()), height),
    );
    watchCommandTaps(guest, (press) => heard.commandTwice(servedAddress(guest.getURL()), press));
    guest.on("before-input-event", (event, input) => {
      if (heard.matterKey(servedAddress(guest.getURL()), input) || heard.key(guest, input))
        event.preventDefault();
    });
    guest.on("input-event", (_event, { type }) => {
      if (type === "mouseWheel") heard.wheel(servedAddress(guest.getURL()));
      if (type === "mouseDown") heard.pointer();
    });
  });
}

/** A hidden window for one draw, destroyed as the draw's scope ends. */
const hiddenWindow = Effect.acquireRelease(
  Effect.sync(
    () =>
      new BrowserWindow({
        show: false,
        focusable: false,
        skipTaskbar: true,
        useContentSize: true,
        width: PAGE_WIDTH,
        height: PAGE_HEIGHT_SHOWN,
        webPreferences: { ...PAGE_PREFERENCES },
      }),
  ),
  (drawn) => Effect.sync(() => drawn.destroy()),
);

/** What a hidden draw hears of its page: its console, its height, its
 * document loading, and its process stopping or its document not loading,
 * which end the check at once. */
const watched = (
  contents: WebContents,
  url: string,
  start: <A, E>(effect: Effect.Effect<A, E>) => void,
) =>
  Effect.gen(function* () {
    const lines = new ConsoleLines();
    contents.on("console-message", ({ level, message }) => lines.add(level, message));
    // A page that lays out to nothing never reports a size.
    const height = yield* Ref.make(0);
    contents.on("preferred-size-changed", (_event, size) => start(Ref.set(height, size.height)));
    const stopped = yield* Deferred.make<never, PageStopped>();
    contents.on("render-process-gone", (_event, { reason }) =>
      start(Deferred.fail(stopped, new PageStopped({ reason, ...lines.read() }))),
    );
    contents.on("did-fail-load", (_event, _code, description, failed, mainFrame) => {
      if (mainFrame && failed === url)
        start(Deferred.die(stopped, new Error(`The page didn't load: ${description}`)));
    });
    // Its document loading, not `loadURL`'s promise, which a page that tries
    // to go elsewhere as it loads rejects, though the guard kept it in place.
    const loaded = yield* Deferred.make<void>();
    contents.once("did-finish-load", () => start(Deferred.succeed(loaded, undefined)));
    return { lines, height, stopped, loaded };
  });

/** One hidden draw: its window and its page served for its scope alone,
 * ended at once by its process stopping or its document not loading, and
 * within `DRAW_MS` on the Clock. */
const drawHidden = Effect.fn("Pages.draw")(function* (
  served: Served,
  start: <A, E>(effect: Effect.Effect<A, E>) => void,
  html: string,
  seen: boolean,
  theme: PageTheme,
  type: PageType,
) {
  // Under the page, as the conversation's glass would show it, Matter's window.
  const token = yield* Effect.acquireRelease(
    serve(served, { document: pageDocument(html, theme, theme["--matter-window"], type) }),
    (token) => unserve(served, token),
  );
  const url = pageUrl(token);
  const drawn = yield* hiddenWindow;
  const contents = drawn.webContents;
  guard(contents, (token) => Ref.getUnsafe(served).has(token));
  const { lines, height, stopped, loaded } = yield* watched(contents, url, start);
  const unless = <A, E>(work: Effect.Effect<A, E>) =>
    Effect.raceFirst(work, Deferred.await(stopped));
  const steps = Effect.gen(function* () {
    // Whether `loadURL` settles says nothing a check reads (`loaded` does).
    yield* Effect.forkScoped(Effect.ignore(Effect.tryPromise(() => drawn.loadURL(url))));
    yield* unless(Deferred.await(loaded));
    yield* unless(Effect.sleep(SETTLE_MS));
    if (!seen) return { height: yield* Ref.get(height), ...lines.read() };
    drawn.setContentSize(
      PAGE_WIDTH,
      Math.min(Math.max(yield* Ref.get(height), 1), PAGE_HEIGHT_SEEN),
    );
    yield* unless(Effect.sleep(PAINT_MS));
    const image = yield* unless(Effect.promise(() => contents.capturePage()));
    const png = image.resize({ width: PAGE_WIDTH, quality: "good" }).toPNG().toString("base64");
    return { height: yield* Ref.get(height), ...lines.read(), png };
  });
  return yield* steps.pipe(
    Effect.timeoutOrElse({
      duration: DRAW_MS,
      orElse: () => Effect.fail(new PageTimedOut(lines.read())),
    }),
  );
});
