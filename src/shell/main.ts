import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import {
  app,
  BrowserWindow,
  dialog,
  shell as electronShell,
  nativeTheme,
  protocol,
  session,
} from "electron";
import type { WindowLook } from "../contract/desk.ts";
import type { DoorReach } from "../contract/server.ts";
import { HOME_FORMAT, MIN_HOME_FORMAT } from "../home/home-format.ts";
import { matterHome } from "../home/home-path.ts";
import { writeMatterLineSync } from "../home/matter-log-line.ts";
import { holdNamedMutex } from "../job-objects.ts";
import { macLightsPosition, systemButtonsHeight } from "../renderer/title-row.ts";
import { failureAccount, problemOf } from "../sdk/errors.ts";
import { logoColors } from "../sdk/logo.ts";
import { loaderOf } from "../updates/loader.ts";
import { appUserModelId, desktopNameFor, MATTER_APP_ID, MATTER_PRODUCT_NAME } from "./app-id.ts";
import { dockIcon } from "./dock-icon.ts";
import { startingWindow } from "./electron-desks.ts";
import { type QuitOwner, quitOwner } from "./end-matter.ts";
import { failureBox, refusalDialog, refusedThenQuit } from "./failure-box.ts";
import { openingHome } from "./home-opening.ts";
import { MainWindow } from "./main-window.ts";
import { matterZoom, zoomFactorOf } from "./matter-zoom.ts";
import { PAGE_SCHEME } from "./page-rules.ts";
import { placedWindow, WINDOW_PLACE_FILE } from "./placed-window.ts";
import { runningMarkName } from "./running-mark.ts";
import {
  failedStart,
  forkServer,
  type ServerEnd,
  ServerStopped,
  stoppedWorking,
} from "./server-child.ts";
import { shellLayer } from "./shell-root.ts";
import { softwareDrawing } from "./software-drawing.ts";
import { disableSpellcheck } from "./spellcheck.ts";
import { RESTORING_NOTICE, Starting } from "./starting.ts";

app.setName(MATTER_PRODUCT_NAME);
disableSpellcheck(app, () => session.defaultSession);
// Windows shows Matter's notifications only under the ID its Start menu shortcut carries;
// unpackaged runs use the development ID so they stay separate from an installed Matter.
if (process.platform === "win32") app.setAppUserModelId(appUserModelId(app.isPackaged));
// Unpackaged Linux runs override package.json's desktopName so window grouping and badges
// stay separate from an installed Matter.
if (process.platform === "linux" && !app.isPackaged)
  app.setDesktopName(desktopNameFor(app.isPackaged));
const home = matterHome(app.isPackaged);
// What started this Matter, and which code: the app's own or a downloaded version's.
const loader = loaderOf();
// Only `pnpm dev` passes this flag: the dev script then drives restarts and
// reloads through stdin. Nothing a quark or the renderer controls can set it.
const development = process.argv.includes("--matter-dev");
const mac = process.platform === "darwin";
// Decided before Electron writes to the home, by the loader's rule for the
// code running, whatever loader picked it: a refused home is left exactly as
// it was, Electron's own files going to a folder of their own.
const opening = openingHome({
  home,
  bundled: {
    root: loader.root,
    version: loader.version,
    homeFormat: HOME_FORMAT,
    minHomeFormat: MIN_HOME_FORMAT,
  },
  here: { platform: `${process.platform}-${process.arch}`, electron: loader.electron },
  keys: undefined,
  log: () => {},
});
const refused = opening.kind === "refused" ? opening.problem : undefined;
const userData =
  opening.kind === "ready" ? opening.userData : mkdtempSync(join(tmpdir(), "matter-refused-"));
// The loader set Electron's folder, in the home, and took the lock before it
// picked this code. A refused home uses the temporary folder above.
app.setPath("userData", userData);
protocol.registerSchemesAsPrivileged([
  // A page an agent shows: a secure context of its own, served by the pages' session alone.
  { scheme: PAGE_SCHEME, privileges: { standard: true, secure: true } },
  {
    scheme: "app",
    // Streamed, so a video or audio file from the disk plays as it loads.
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);
/** What went wrong in the shell that no window shows, on stderr and in
 * `<home>/logs/_matter.log`, written at once as boot writes it; the server
 * keeps its own lines there. Not in a refused home, which nothing is written to. */
const logShell = (why: string, detail?: string) => {
  console.error(`[matter] ${why}`);
  if (refused) return;
  try {
    writeMatterLineSync(home, why, detail);
  } catch {
    // stderr has it.
  }
};
// A stray rejection is logged, never the end of Matter. Host failures
// themselves show in the quark state.
process.on("unhandledRejection", (reason) =>
  logShell(
    `Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`,
    reason instanceof Error ? reason.stack : undefined,
  ),
);

const zoom = matterZoom();
const markSoftwareDrawing = softwareDrawing(app, logShell);
/** The size Matter's window first opens at. */
const WINDOW_SIZE = { width: 1440, height: 960 };
// Off a Mac, Electron draws the window's buttons over the title row's end, in
// the theme's ink, as tall as the row the zoom makes it: over the window
// there, whose header keeps clear of them.
const controls = (look: WindowLook, factor: number) => ({
  color: "#00000000",
  symbolColor: look.palette.foreground,
  height: systemButtonsHeight(factor),
});

/** The shell, handed the three values it reaches the server by, and
 * Matter's end: whether a quit began, from when it shows no window, and
 * where Install hands its installer. */
const shellOf = (
  door: DoorReach,
  ending: Pick<QuitOwner, "quitting" | "handOff">,
): ReturnType<typeof shellLayer> =>
  shellLayer({
    root: loader.root,
    home,
    development,
    door,
    closed: () => ending.quitting,
    handOff: (handoff) => ending.handOff(handoff),
    started: () => loader.started(),
    verify: (text) => loader.verify(text),
    // Only a Mac hides an app as a whole, and only there does Electron ask.
    hidden: {
      now: () => mac && app.isHidden(),
      changes: (heard) => {
        app.on("did-become-active", heard).on("did-resign-active", heard);
        return () => app.off("did-become-active", heard).off("did-resign-active", heard);
      },
    },
    // Native chrome follows the theme's mode, and the icon its colours: the
    // Dock's on a Mac, the window's elsewhere.
    paint: (window, look) => {
      nativeTheme.themeSource = look.palette.mode;
      const factor = zoom.inLook(window, look.density, look.zoom);
      const icon = dockIcon(
        join(loader.root, "dist", "renderer", "assets", "logo.png"),
        logoColors(look.palette),
      );
      if (mac) app.dock?.setIcon(icon);
      else {
        window?.setIcon(icon);
        window?.setTitleBarOverlay(controls(look, factor));
      }
      // The lights stay centred on the headers' row as the zoom moves it.
      if (mac) window?.setWindowButtonPosition(macLightsPosition(factor));
    },
    zoom: zoom.by,
    open: (look) => {
      nativeTheme.themeSource = look.palette.mode;
      const factor = zoomFactorOf(look.density, look.zoom);
      // Where the person left it, kept in Electron's folder for this home.
      const window = placedWindow(
        join(userData, WINDOW_PLACE_FILE),
        WINDOW_SIZE,
        logShell,
        (bounds) =>
          new BrowserWindow({
            ...bounds,
            minWidth: 980,
            minHeight: 680,
            title: "Matter",
            // No title bar: the stage runs to the top edge, and the window's
            // buttons sit in its title row, the top row of windows' headers,
            // which the renderer makes a drag region where nothing else is.
            titleBarStyle: "hidden",
            ...(mac
              ? { trafficLightPosition: macLightsPosition(factor) }
              : // The menu bar shows while Alt is held; its shortcuts work throughout.
                { titleBarOverlay: controls(look, factor), autoHideMenuBar: true }),
            backgroundColor: look.palette.darker_background,
            webPreferences: {
              preload: join(loader.root, "dist", "desktop", "preload.cjs"),
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
              spellcheck: false,
              // Chrome's PDF viewer, for a PDF a quark shows in a frame.
              plugins: true,
              // A page an agent shows draws in a <webview>: a frame with a session of
              // its own, which `pages.embed` admits only for a page it serves.
              webviewTag: true,
              // One owner (`appearance.json`): Chromium neither restores a stale
              // per-origin zoom before first paint nor writes one to `Preferences`.
              zoomMode: "isolated",
              zoomFactor: factor,
            },
          }),
      );
      markSoftwareDrawing(window);
      return window;
    },
  });

if (refused) {
  app.on("quit", () => {
    try {
      rmSync(userData, { recursive: true, force: true });
    } catch {
      // Still held as Matter ends, as on Windows: the system's temporary folder keeps it.
    }
  });
  void app.whenReady().then(() => {
    console.error(`[matter] Matter couldn't start: ${failureAccount(refused)}`);
    return refusedThenQuit("Matter couldn't start", refused, logShell);
  });
} else if (!app.requestSingleInstanceLock()) app.quit();
// The loader took the lock before it picked: this asks again, and holds it.
else run();

/** Matter, once this is the one shell on its home. */
function run() {
  // The server, forked at the shell's first moment, so it starts while
  // Electron does: its process, from the root the loader picked, on this
  // binary as Node. Its start values are all data: the locale is the
  // system's preferred language, which is read before Electron is ready.
  const server = forkServer({
    entry: join(loader.root, "dist", "desktop", "server-process.mjs"),
    node: process.execPath,
    values: {
      home,
      root: loader.root,
      node: process.execPath,
      development,
      locale:
        app.getPreferredSystemLanguages()[0] ?? Intl.DateTimeFormat().resolvedOptions().locale,
      shell: true,
      loader: loader.updates
        ? {
            updates: true,
            version: loader.version,
            electron: loader.electron,
            loaderVersion: loader.loaderVersion,
            trying: loader.trying,
          }
        : { updates: false, version: loader.version, released: app.isPackaged },
    },
  });
  // What the installer waits on before it replaces the app (`runningMarkName`).
  if (process.platform === "win32" && app.isPackaged)
    try {
      holdNamedMutex(runningMarkName(MATTER_APP_ID));
    } catch (error) {
      logShell(`Matter couldn't mark itself running for its installer: ${failureAccount(error)}`);
    }
  // The shell's runtime, which shares nothing with the server's process but
  // the three values it answers and the door's socket: the wait it shows
  // while Matter starts, from its first moment, then, once the server
  // listens, the shell itself, which reaches the server only over the door's
  // socket and the forwarded routes.
  const shell = ManagedRuntime.make(
    Layer.unwrap(Effect.map(server.listening, (door) => shellOf(door, ending))).pipe(
      Layer.provideMerge(
        Starting.layer(
          startingWindow(() => ending.quitting),
          Effect.as(server.restoring, RESTORING_NOTICE),
        ),
      ),
      Layer.orDie,
    ),
  );
  /** Matter's one way out, which Quit and Apply share: the first quit hides
   * Matter's windows at once, asks the server to stop and waits for its
   * exit, disposes the shell's runtime, opens Install's installer if one was
   * handed off and the server stopped in order, and only then ends Matter. */
  const ending: QuitOwner = Effect.runSync(
    quitOwner({
      hide: () => {
        for (const each of BrowserWindow.getAllWindows()) each.hide();
      },
      server,
      steps: () => [Effect.promise(() => shell.dispose())],
      open: (file) => Effect.promise(() => electronShell.openPath(file)),
      log: (line) => Effect.sync(() => logShell(line)),
      tell: failureBox,
      relaunch: () => app.relaunch(),
      quit: () => app.quit(),
      exit: () => app.exit(0),
    }),
  );
  /** The server's process ended while Matter's window shows and no quit
   * began: a failed try while the version is still tried (`stoppedWorking`),
   * then the window goes, and the person reopens Matter or quits it. */
  const serverStopped = (end: ServerEnd) =>
    void stoppedWorking(end, {
      failed: () => loader.failed(),
      log: logShell,
      hide: () => {
        for (const each of BrowserWindow.getAllWindows()) each.hide();
      },
      ask: () =>
        dialog
          .showMessageBox({
            type: "error",
            message: "Matter stopped working.",
            buttons: ["Reopen", "Quit"],
            defaultId: 0,
            cancelId: 1,
          })
          .then(({ response }) => (response === 0 ? "reopen" : "quit")),
      relaunch: () => app.relaunch(),
      quit: () => app.quit(),
    });
  // A second launch brings Matter's window forward once it is made; once a
  // quit began, Matter opens again as the quit ends (`openAgain`): a launch
  // never finds the last Matter still stopping and opens nothing.
  app.on("second-instance", () => {
    if (ending.openAgain()) return;
    void shell.context().then(
      (context) => Context.get(context, MainWindow).front(),
      // Matter is quitting, or its start failed, which is said where it
      // fails: no window comes forward.
      () => {},
    );
  });
  app.on("before-quit", (event) => {
    if (!ending.asked()) event.preventDefault();
  });
  app.on("window-all-closed", () => app.quit());
  // No site is handed a certificate from the person's store, which Electron
  // would do unasked with the first one: their identity, to any site a quark's
  // window or main's own fetches reach.
  app.on("select-client-certificate", (event, _contents, _url, _list, callback) => {
    event.preventDefault();
    callback();
  });
  // The server's process ending once it listened, before Matter's window
  // opened, is the start's failure too, said with how it ended.
  const stoppedAsItStarted = server.listening.pipe(
    Effect.andThen(server.exited),
    Effect.flatMap(({ how, printed }) => Effect.fail(new ServerStopped({ how, report: printed }))),
  );
  // The shell's runtime builds: its wait, then the server's answer, then the
  // shell's window, which loads its page last. Quitting meanwhile ends both.
  void app
    .whenReady()
    .then(() => Promise.race([shell.context(), Effect.runPromise(stoppedAsItStarted)]))
    .then(
      () => Effect.runPromise(server.exited).then((end) => !ending.quitting && serverStopped(end)),
      (error) => {
        if (ending.quitting) return;
        failedStart(error, {
          failed: () => loader.failed(),
          log: logShell,
          tell: (title, message, getMatter) =>
            getMatter
              ? refusalDialog(title, problemOf(error), logShell)
              : failureBox(title, message),
          quit: () => app.quit(),
          quitting: () => ending.quitting,
          ...(loader.trying ? { trying: loader.version } : {}),
        });
      },
    );
}
