import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { type BrowserWindow, shell, type WebContents } from "electron";
import type { Chord } from "../sdk/shortcuts.ts";
import { WEB_LIMITS } from "../sdk/web.ts";
import type { MainWindow } from "./main-window.ts";
import type { WebDeskSaid } from "./web-desk.ts";
import type { Asks } from "./web-requests.ts";
import { destinationOf, surfacePreferences } from "./web-rules.ts";
import { permits, type Surface, tell } from "./web-surface.ts";

/** Popup windows a surface's page has open at once. */
const POPUPS_AT_ONCE = 1;

/** What the parts of main's web surfaces share, built once in its layer. */
export interface World {
  readonly window: MainWindow["Service"];
  /** Says what happened to the server: what a run's surfaces hear, and
   * what Matter's window is told. */
  readonly said: WebDeskSaid["Service"]["said"];
  readonly surfaces: Ref.Ref<ReadonlyMap<string, Surface>>;
  /** Each guest's and popup window's surface, by its contents' ID. */
  readonly contents: Ref.Ref<ReadonlyMap<number, Surface>>;
  readonly asks: Asks;
  /** Matter's own shortcuts that work inside a page, as its page last gave them. */
  readonly chords: Ref.Ref<readonly Chord[]>;
  /** Starts work from an Electron callback, in the layer's scope. */
  readonly start: <A, E>(effect: Effect.Effect<A, E>) => void;
  /** Answers an Electron callback that needs an answer in its turn. */
  readonly now: <A>(effect: Effect.Effect<A>) => A;
}

/** A blocked navigation, for the surface's quark. */
const blocked = (surface: Surface, url: string, where: string) =>
  tell(surface, {
    type: "blocked",
    handle: surface.handle,
    url: url.slice(0, WEB_LIMITS.urlChars),
    by: where === "load" ? "directive" : "scheme",
  });

/** Another app for one of `APP_SCHEMES`' links, opened on the quark's yes. */
export const openApp = (world: World, surface: Surface, contents: WebContents, url: string) =>
  destinationOf(url, "main") !== "app"
    ? Effect.void
    : world.asks.ask(
        surface,
        contents.id,
        { kind: "external-app", url: url.slice(0, WEB_LIMITS.urlChars) },
        (answer) => {
          if (answer?.kind === "external-app" && answer.open)
            world.start(Effect.ignore(Effect.tryPromise(() => shell.openExternal(url))));
        },
      );

/** Keeps Electron's own box for a page's alert, confirm and prompt off
 * Matter's window, where the person would answer for the page: Electron shows
 * it from this event of its own. A dialog nothing `hears` is dismissed. */
export function withoutBoxes(contents: WebContents, hears: () => boolean) {
  const dialogs = contents as unknown as NodeJS.EventEmitter;
  dialogs.removeAllListeners("-run-dialog");
  dialogs.on("-run-dialog", (_dialog: unknown, answer: (ok: boolean, text: string) => void) => {
    if (!hears()) answer(false, "");
  });
}

/** Where a page may go by itself: web schemes, and the quark's directive. */
function guardNavigation(
  world: World,
  surface: Surface,
  contents: WebContents,
  kind: "guest" | "popup",
) {
  const allowed = (url: string, isMainFrame: boolean) =>
    !isMainFrame || permits(world.now(Ref.get(surface.state)), url);
  contents.on("will-frame-navigate", (event) => {
    const where = destinationOf(event.url, event.isMainFrame ? "main" : "sub");
    if (where === "load" && allowed(event.url, event.isMainFrame)) return;
    // A popup's first document, and a frame's own, are blank.
    if (where === "blank" && (!event.isMainFrame || kind === "popup")) return;
    event.preventDefault();
    if (where === "app" && event.isMainFrame)
      world.start(openApp(world, surface, contents, event.url));
    else if (event.isMainFrame) world.start(blocked(surface, event.url, where));
  });
  contents.on("will-redirect", (event) => {
    const where = destinationOf(event.url, event.isMainFrame ? "main" : "sub");
    if (where === "load" && allowed(event.url, event.isMainFrame)) return;
    event.preventDefault();
    if (event.isMainFrame) world.start(blocked(surface, event.url, where));
  });
}

/** What a page may open: another app on its quark's yes, a hardened popup
 * window where its quark lets it, and otherwise a popup event for the quark. */
function guardWindows(
  world: World,
  surface: Surface,
  contents: WebContents,
  kind: "guest" | "popup",
) {
  contents.setWindowOpenHandler((details) => {
    const where = destinationOf(details.url, "main");
    const state = world.now(Ref.get(surface.state));
    if (where === "app") {
      world.start(openApp(world, surface, contents, details.url));
      return { action: "deny" };
    }
    if (
      (where !== "load" && where !== "blank") ||
      (where === "load" && !permits(state, details.url))
    ) {
      world.start(blocked(surface, details.url, where));
      return { action: "deny" };
    }
    if (
      kind === "guest" &&
      state.popups === "window" &&
      details.disposition === "new-window" &&
      state.windows.length < POPUPS_AT_ONCE
    ) {
      // A real popup, for sign-in flows that need their opener: hardened, and no popup of its own.
      // It stays while its opener's page goes, as when the person switches tabs, and closes with the surface.
      const parent = world.window.current();
      return {
        action: "allow",
        outlivesOpener: true,
        overrideBrowserWindowOptions: {
          width: 520,
          height: 680,
          autoHideMenuBar: true,
          ...(parent ? { parent } : {}),
          webPreferences: { ...surfacePreferences(surface.profile.partition) },
        },
      };
    }
    if (kind === "guest" && where === "load")
      world.start(
        tell(surface, {
          type: "popup",
          handle: surface.handle,
          url: details.url,
          background: details.disposition === "background-tab",
        }),
      );
    return { action: "deny" };
  });
  if (kind === "guest")
    contents.on("did-create-window", (popup) => world.start(popupOpened(world, surface, popup)));
}

/** A popup window its page opened: guarded as a page is, its dialogs
 * dismissed, and gone from the surface as it closes. */
const popupOpened = (world: World, surface: Surface, popup: BrowserWindow) =>
  Effect.gen(function* () {
    const id = popup.webContents.id;
    yield* Ref.update(surface.state, (now) => ({ ...now, windows: [...now.windows, popup] }));
    yield* Ref.update(world.contents, (all) => new Map(all).set(id, surface));
    guard(world, surface, popup.webContents, "popup");
    // No quark hears a popup window's dialogs: each is dismissed.
    withoutBoxes(popup.webContents, () => false);
    popup.once("closed", () =>
      world.start(
        Ref.update(surface.state, (now) => ({
          ...now,
          windows: now.windows.filter((each) => each !== popup),
        })).pipe(
          Effect.andThen(
            Ref.update(world.contents, (all) => {
              const rest = new Map(all);
              rest.delete(id);
              return rest;
            }),
          ),
        ),
      ),
    );
  });

/** What a page never gets: a client certificate, a device; and a sign-in
 * goes to its quark. */
function guardAsks(world: World, surface: Surface, contents: WebContents) {
  contents.on("select-client-certificate", (event, _url, _list, callback) => {
    event.preventDefault();
    (callback as (certificate?: Electron.Certificate) => void)();
  });
  contents.on("select-bluetooth-device", (event, _devices, callback) => {
    event.preventDefault();
    callback("");
  });
  contents.on("login", (event, details, authInfo, callback) => {
    event.preventDefault();
    world.start(
      world.asks.ask(
        surface,
        contents.id,
        { kind: "sign-in", url: details.url, realm: authInfo.realm.slice(0, 300) },
        (answer) => {
          const credentials = answer?.kind === "sign-in" ? answer.credentials : undefined;
          if (credentials) callback(credentials.user, credentials.password);
          else callback();
        },
      ),
    );
  });
}

/** What every surface's guest and popup window is kept to: web schemes,
 * the quark's navigation and popup directives, and no client certificates
 * or devices. What its page asked ends as it navigates or goes. */
export function guard(
  world: World,
  surface: Surface,
  contents: WebContents,
  kind: "guest" | "popup",
) {
  const id = contents.id;
  contents.on("did-navigate", () => world.start(world.asks.endOfContents(id)));
  contents.once("destroyed", () => world.start(world.asks.endOfContents(id)));
  guardNavigation(world, surface, contents, kind);
  guardWindows(world, surface, contents, kind);
  guardAsks(world, surface, contents);
}
