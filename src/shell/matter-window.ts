import { Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import { app, type BrowserWindow, dialog, ipcMain, Menu, protocol, shell } from "electron";
import type { Handoff, WindowLook } from "../contract/desk.ts";
import type { DoorReach } from "../contract/server.ts";
import { TICKET_CHANNEL, type Ticketed } from "../contract/start.ts";
import { framePlace, webUrl } from "../contract/web-url.ts";
import type { MatterFailure } from "../sdk/coded-error.ts";
import { failureAccount } from "../sdk/errors.ts";
import { partitionComputer } from "../sdk/loopback.ts";
import { problemText } from "../sdk/problems.ts";
import { WITHOUT_QUARK_WINDOWS } from "../sdk/windows.ts";
import type { Manifest } from "../updates/manifest.ts";
import { appScheme } from "./app-scheme.ts";
import { DeskLink } from "./desk-link.ts";
import { DictationShell } from "./dictation-shell.ts";
import { deskServices } from "./electron-desks.ts";
import { LoopbackViews } from "./loopback-views.ts";
import { MainWindow } from "./main-window.ts";
import { appMenu, type ZoomChange } from "./matter-zoom.ts";
import { savePageDownloads } from "./page-downloads.ts";
import { Pages } from "./pages.ts";
import { Starting } from "./starting.ts";
import { type IpcSender, isMatterOrigin, isMatterPage, trustedSender } from "./trust.ts";
import { placeholderHandle } from "./web-rules.ts";
import { WebPages } from "./web-surfaces.ts";

/** What main.ts gives the window: how it is made, and what the shell is
 * handed of the server as it starts. */
export interface WindowMaking {
  readonly root: string;
  /** Only `pnpm dev`: its script drives restarts and reloads through stdin. */
  readonly development: boolean;
  readonly open: (look: WindowLook) => BrowserWindow;
  /** Moves the page's zoom (`matterZoom`); a repaint follows. */
  readonly zoom: (window: BrowserWindow, levels: number) => ZoomChange | undefined;
  readonly door: DoorReach;
  /** Gives Install's installer to Matter's end. */
  readonly handOff: (handoff: Handoff) => boolean;
  /** This version started well, as the loader marks it: whether that is on disk. */
  readonly started: () => boolean;
  /** The loader's check of `latest.json`, which throws its refusal. */
  readonly verify: (text: string) => Manifest;
}

/**
 * The shell's answer to a preload's ask for its page's ticket: none to
 * anything but Matter's own page in the window's main frame, checked as the
 * ask arrives, before anything is waited on; otherwise the ticket the server
 * issued for this ask (`ask`), and what only the shell knows. The asks reach
 * the server in the order they came, so the newest document's ticket is the
 * one it holds. An ask that fails is answered none, as the page reads it.
 */
export const ticketAnswer =
  (
    trusted: (event: IpcSender) => void,
    ask: Effect.Effect<string, MatterFailure>,
    known: () => Omit<Ticketed, "ticket">,
  ) =>
  (event: IpcSender): Effect.Effect<Ticketed | null> => {
    try {
      trusted(event);
    } catch {
      return Effect.succeed(null);
    }
    return ask.pipe(
      Effect.map((ticket) => ({ ...known(), ticket })),
      Effect.orElseSucceed(() => null),
    );
  };

/** Matter's window never leaves its page or opens another; a frame's
 * document gets no permission and never navigates Matter's page; each
 * <webview> attaches as a quark's web surface, a page an agent shows, or a
 * view of another computer's `localhost`. */
const guarded = (window: BrowserWindow) =>
  Effect.gen(function* () {
    const runSync = Effect.runSyncWith(yield* Effect.context<WebPages | Pages>());
    const mainWindow = yield* MainWindow;
    const webPages = yield* WebPages;
    const pages = yield* Pages;
    const views = yield* LoopbackViews;
    const { webContents } = window;
    // A web link, a quark's own or one in the conversation, opens in the
    // browser; a window a page asks for opens there when it is on the web.
    webContents.setWindowOpenHandler(({ url }) => {
      const web = webUrl(url);
      if (web) void shell.openExternal(web);
      return { action: "deny" };
    });
    webContents.on("will-navigate", (event) => {
      const fromMatter = event.initiator === webContents.mainFrame;
      if (fromMatter && isMatterPage(event.url)) return;
      event.preventDefault();
      const web = webUrl(event.url);
      if (web && fromMatter) void shell.openExternal(web);
    });
    webContents.on("will-frame-navigate", (event) => {
      const parents: string[] = [];
      for (let parent = event.frame?.parent; parent; parent = parent.parent)
        parents.push(parent.url);
      if (
        !event.isMainFrame &&
        !framePlace(event.url) &&
        !mainWindow.frameMayLoad(event.url, parents)
      )
        event.preventDefault();
    });
    webContents.on("will-attach-webview", (event, preferences, params) => {
      const partition = preferences.partition ?? params.partition;
      const admitted = placeholderHandle(partition)
        ? runSync(webPages.admit(preferences, params))
        : partitionComputer(partition) !== undefined
          ? views.admit(preferences, params)
          : runSync(pages.admit(preferences, params));
      if (!admitted) event.preventDefault();
    });
    views.embed(webContents);
    // No page holds Matter's window open: Electron would refuse the close
    // without asking, and quitting has ended the quarks by then, so a
    // document in a frame could leave Matter running empty and unable to quit.
    webContents.on("will-prevent-unload", (event) => event.preventDefault());
    // A document in a frame gets no permission: no camera, microphone or
    // location, and no app opened by a link of that app's scheme. Matter's
    // own page, where the quarks' windows are, keeps Electron's.
    const { session } = webContents;
    session.setPermissionRequestHandler((_contents, permission, allow, details) =>
      allow(permission !== "openExternal" && isMatterOrigin(details.requestingUrl)),
    );
    session.setPermissionCheckHandler(
      (_contents, permission, origin) => permission !== "openExternal" && isMatterOrigin(origin),
    );
  });

/** A frozen or stopped page, offered back to the person in a sheet on
 * Matter's window: a dialog of its own would hold main's event loop, and the
 * quarks with it, until it is answered. */
const recovered = (window: BrowserWindow, run: <A>(effect: Effect.Effect<A>) => Promise<A>) => {
  let offeringReload = false;
  let reloadingWithoutQuarkWindows = false;
  let askingStuck: AbortController | undefined;
  // Slow work ends by itself, and the question with it.
  window.on("responsive", () => askingStuck?.abort());
  // Electron says so only after input reached the page and went unanswered. A
  // stuck quark window stops the whole page, and Matter brings it back at the
  // next open, so this is the way out.
  window.on("unresponsive", () =>
    run(
      Effect.gen(function* () {
        if (askingStuck || window.isDestroyed()) return;
        const asking = new AbortController();
        askingStuck = asking;
        const { response } = yield* Effect.promise(() =>
          dialog.showMessageBox(window, {
            type: "warning",
            message: "Matter isn't responding",
            detail: "A quark's window has frozen Matter.",
            buttons: ["Wait", "Reload and close quark windows"],
            defaultId: 0,
            cancelId: 0,
            signal: asking.signal,
          }),
        );
        askingStuck = undefined;
        if (response !== 1 || asking.signal.aborted || window.isDestroyed()) return;
        reloadingWithoutQuarkWindows = true;
        // A stuck page can't be reloaded: it has to end first.
        window.webContents.forcefullyCrashRenderer();
      }),
    ),
  );
  window.webContents.on("render-process-gone", (_event, details) =>
    run(
      Effect.gen(function* () {
        if (reloadingWithoutQuarkWindows) {
          reloadingWithoutQuarkWindows = false;
          yield* Effect.tryPromise(() =>
            window.loadURL(`app://matter/index.html${WITHOUT_QUARK_WINDOWS}`),
          ).pipe(
            Effect.catch(({ cause }) =>
              Effect.logError(`Matter's window couldn't reload: ${failureAccount(cause)}`),
            ),
          );
          return;
        }
        if (details.reason === "clean-exit" || window.isDestroyed()) return;
        // The window is blank now, while main and the quarks run on: why is in Matter's log.
        yield* Effect.logError(
          `Matter's window stopped: ${details.reason}, exit code ${details.exitCode}`,
        );
        // Offered back once however often it went.
        if (offeringReload) return;
        offeringReload = true;
        const { response } = yield* Effect.promise(() =>
          dialog.showMessageBox(window, {
            type: "error",
            message: "Matter's window stopped",
            detail: "Your quarks are still running. Reload to continue.",
            buttons: ["Reload", "Quit Matter"],
            defaultId: 0,
            // Escape reloads: quitting ends every quark, so it is chosen, never fallen into.
            cancelId: 0,
          }),
        );
        offeringReload = false;
        if (response === 0) window.webContents.reload();
        else app.quit();
      }),
    ),
  );
};

/**
 * Matter's window, from its making to its page loaded. The desk answers the
 * server's calls first: the window opens once the shell has the desk's
 * snapshot, in the look it holds, and is repainted in the latest each time
 * its page finishes loading. It is guarded, and the person's dictation keys
 * heard from it. What the server asks of the window it says over the desk's
 * link: a page's ticket, its full screen, a dev command. Everything Electron
 * asks in its own turn is answered from what the shell holds.
 */
export const matterWindowLayer = (making: WindowMaking) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const mainWindow = yield* MainWindow;
      const link = yield* DeskLink;
      const dictation = yield* DictationShell;
      const runPromise = yield* FiberSet.makeRuntimePromise<never>();
      protocol.handle("app", yield* appScheme(join(making.root, "dist", "renderer"), making.door));
      yield* Effect.addFinalizer(() => Effect.sync(() => protocol.unhandle("app")));
      // Every call of the desk's table has its handler; what both sides hold
      // comes first, and the window opens in it.
      yield* link.serve(
        yield* deskServices({
          handOff: making.handOff,
          started: making.started,
          verify: making.verify,
        }),
      );
      // Before the window, which takes its menu as it is made.
      Menu.setApplicationMenu(
        appMenu((levels) => {
          const shown = mainWindow.current();
          if (!shown) return;
          const changed = making.zoom(shown, levels);
          if (changed)
            link.tell(
              link.raise.zoom(changed.level).pipe(Effect.ensuring(Effect.sync(changed.settled))),
            );
          mainWindow.repaint();
        }),
      );
      const window = yield* mainWindow.open(making.open);
      yield* (yield* Starting).opened;
      const fullScreen = (now: boolean) => link.tell(link.raise.windowState({ fullScreen: now }));
      // A copy the page saves goes to Downloads, and the page hears where.
      savePageDownloads(
        window.webContents.session,
        window.webContents,
        () => app.getPath("downloads"),
        (saved) => link.tell(link.raise.saved(saved)),
      );
      window.on("enter-full-screen", () => fullScreen(true));
      window.on("leave-full-screen", () => fullScreen(false));
      window.webContents.on("did-finish-load", () => mainWindow.repaint());
      yield* guarded(window);
      yield* (yield* Pages).embed(window.webContents, {
        key: (guest, input) => dictation.key(guest, input),
        pointer: () => dictation.pointer(),
      });
      recovered(window, runPromise);
      // Windows stops flashing once the person comes.
      if (process.platform === "win32") window.on("focus", () => window.flashFrame(false));
      // Dictation's key held in a field of the window, or of a page in it.
      window.webContents.on("before-input-event", (event, input) => {
        if (dictation.key(window.webContents, input)) event.preventDefault();
      });
      window.on("blur", () => dictation.blur());
      window.webContents.on("input-event", (_event, input) => {
        if (input.type === "mouseDown") dictation.pointer();
      });
      if (making.development) yield* devCommands(window, link);
      // The page's ticket, asked by its preload as it loads.
      const answer = ticketAnswer(trustedSender(mainWindow.current), link.raise.ticket(), () => ({
        door: `ws://127.0.0.1:${making.door.port}`,
        windowState: { fullScreen: mainWindow.current()?.isFullScreen() ?? false },
      }));
      ipcMain.handle(TICKET_CHANNEL, (event) => runPromise(answer(event)));
      yield* Effect.promise(() => window.loadURL("app://matter/index.html"));
    }),
  );

/** The dev script's commands, one per line, after it rebuilds what an edit
 * touched; its input closing or breaking quits, so Matter never outlives its
 * script. What the server restarts it is told. The input is descriptor 0, the
 * script's pipe, read as a socket: in Electron's main on Windows,
 * `process.stdin` is Node's empty stand-in for a program without a console,
 * which ends at once, though descriptor 0 is that pipe. */
const devCommands = (window: BrowserWindow, link: DeskLink["Service"]) =>
  Effect.gen(function* () {
    let input: Socket;
    try {
      input = new Socket({ fd: 0, readable: true, writable: false });
    } catch (error) {
      console.error(
        `[matter] --matter-dev reads pnpm dev's commands from a pipe on its input, and its input is no pipe (${problemText(error)}): Matter quits.`,
      );
      app.quit();
      return;
    }
    const lines = createInterface({ input });
    lines
      .on("line", (command) => {
        if (command === "restart-quarks" || command === "restart-agent")
          link.tell(link.raise.dev(command));
        else if (command === "reload") window.webContents.reload();
        else if (command === "quit") app.quit();
      })
      .on("close", () => app.quit())
      .on("error", () => app.quit());
    // As Matter quits, its input no longer asks it to.
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        lines.removeAllListeners("close");
        lines.removeAllListeners("error");
        lines.close();
        input.destroy();
      }),
    );
  });
