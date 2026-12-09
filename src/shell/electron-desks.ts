import * as Effect from "effect/Effect";
import {
  app,
  BrowserWindow,
  dialog,
  Notification,
  nativeTheme,
  type OpenDialogOptions,
  type SaveDialogOptions,
  session,
  shell,
  systemPreferences,
} from "electron";
import {
  ChooserUnavailable,
  type DeskService,
  type DeskServices,
  type Handoff,
} from "../contract/desk.ts";
import { PLAIN_GROUND, PLAIN_STYLE } from "../contract/plain-page.ts";
import { failureAccount, problemText } from "../sdk/errors.ts";
import { trusting } from "../updates/installer.ts";
import type { Manifest } from "../updates/manifest.ts";
import { capturePng } from "./capture.ts";
import { DeskLink } from "./desk-link.ts";
import { DictationShell, type DictationSystem } from "./dictation-shell.ts";
import { webDesk } from "./electron-web-desk.ts";
import type { LoopbackViews } from "./loopback-views.ts";
import { MainWindow } from "./main-window.ts";
import type { Pages } from "./pages.ts";
import { STARTING_NOTICE } from "./starting.ts";
import type { WebPages } from "./web-surfaces.ts";
import { WindowRecorder } from "./window-recording.ts";

const mac = process.platform === "darwin";
const windows = process.platform === "win32";

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The HTML shown in the starting window for `message` (either
 * `STARTING_NOTICE` or `RESTORING_NOTICE`). */
export const startingPage = (message: string) =>
  `<!doctype html><meta charset="utf-8"><title>Matter</title><style>${PLAIN_STYLE}</style><body class="matter-plain"><span role="status">${escapeHtml(message)}</span>`;

/** What shows while Matter starts, from two seconds in — or at once when a
 * migration restore runs — until its window opens (`Starting`), in Matter's
 * ground and words by the system's scheme and with no menu: closing it quits,
 * as closing the last window does. Hidden, not closed, until Matter's window
 * exists: closing it before would read as the last window closing, which
 * quits. Once a quit began (`closed`) it shows none. */
export const startingWindow = (closed: () => boolean) => {
  let shown: BrowserWindow | undefined;
  const display = (message: string) =>
    Effect.sync(() => {
      if (closed()) return;
      const page = `data:text/html,${encodeURIComponent(startingPage(message))}`;
      if (shown && !shown.isDestroyed()) {
        shown.loadURL(page).catch(() => {});
        return;
      }
      shown = new BrowserWindow({
        width: 480,
        height: 136,
        title: "Matter",
        resizable: false,
        fullscreenable: false,
        backgroundColor: nativeTheme.shouldUseDarkColors ? PLAIN_GROUND.dark : PLAIN_GROUND.light,
        webPreferences: { spellcheck: false },
      });
      shown.removeMenu();
      shown.loadURL(page).catch(() => {});
    });
  return {
    show: display(STARTING_NOTICE),
    notice: display,
    hide: Effect.sync(() => {
      const now = shown;
      shown = undefined;
      if (!now || now.isDestroyed()) return;
      now.hide();
      if (BrowserWindow.getAllWindows().some((each) => each !== now)) now.destroy();
      else app.once("browser-window-created", () => !now.isDestroyed() && now.destroy());
    }),
  };
};

/** Draws the person to Matter without a banner, which no system needs
 * permission for: a Mac's Dock icon bounces, until Matter is active when
 * `until` is asked, once otherwise; Windows flashes the taskbar button until
 * the window is focused. Linux draws nobody: GNOME answers a window asking
 * for attention with a banner of its own ("Matter" is ready). */
const draw = (window: BrowserWindow | undefined, until: boolean) => {
  if (mac) app.dock?.bounce(until ? "critical" : "informational");
  else if (windows) window?.flashFrame(true);
};

/** The microphone, as each system asks for it: only macOS asks; elsewhere
 * the recording finds out, and Linux asks no one. Linux has no one place for
 * its settings either: the window offers no button there. */
const microphone: DictationSystem["microphone"] =
  mac || windows
    ? {
        status: Effect.sync(() => {
          const status = systemPreferences.getMediaAccessStatus("microphone");
          if (status === "not-determined") return mac ? status : "granted";
          // "unknown" leaves it to the recording, which says if it is refused.
          return status === "denied" || status === "restricted" ? "denied" : "granted";
        }),
        ask: mac
          ? Effect.promise(() => systemPreferences.askForMediaAccess("microphone"))
          : Effect.succeed(false),
        settings: Effect.promise(() =>
          shell.openExternal(
            mac
              ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
              : "ms-settings:privacy-microphone",
          ),
        ),
      }
    : { status: Effect.succeed("granted"), ask: Effect.succeed(true), settings: Effect.void };
/** Dictation's shell half, on this desktop. */
export const dictationShellLayer = DictationShell.layer({ mac, microphone });

/** The Dock icon, the system's notifications, and Matter's window drawn
 * forward. Each notification is kept by the id the server gave it until it
 * closes; its click and its close are told back by that id. */
const attentionDesk = Effect.gen(function* () {
  const window = yield* MainWindow;
  const link = yield* DeskLink;
  const posted = new Map<string, Notification>();
  return {
    badge: (count) => Effect.sync(() => void app.setBadgeCount(count)),
    notify: (id, { title, body }) =>
      Effect.sync(() => {
        const note = new Notification({ title, body });
        posted.set(id, note);
        note.on("click", () => link.tell(link.raise.notification({ id, act: "clicked" })));
        note.on("close", () => {
          posted.delete(id);
          link.tell(link.raise.notification({ id, act: "closed" }));
        });
        note.show();
      }),
    close: (id) =>
      Effect.sync(() => {
        posted.get(id)?.close();
        posted.delete(id);
      }),
    // A request waits however long: it keeps drawing the person until they come.
    attend: Effect.sync(() => draw(window.current(), true)),
    // A turn that ended needs no answer: once is enough.
    nudge: Effect.sync(() => draw(window.current(), false)),
    front: Effect.sync(() => {
      if (window.front() && mac) app.focus({ steal: true });
    }),
  } satisfies DeskService<"attention">;
});

/** A chooser's file types, when it names them. */
const filters = (shown: {
  title?: string | undefined;
  extensions?: readonly string[] | undefined;
}) =>
  shown.extensions
    ? { filters: [{ name: shown.title ?? "Files", extensions: [...shown.extensions] }] }
    : {};
const titled = (title: string | undefined) => (title ? { title } : {});

/** What the system's chooser `open` answers, or `ChooserUnavailable` when it
 * can't open, with what the system said in Matter's log. One that opens and
 * is never answered waits as long as the person does: no deadline. */
const chooser = <A>(open: () => Promise<A>) =>
  Effect.tryPromise(open).pipe(
    Effect.tapError((error) =>
      Effect.logError(`The system's chooser didn't open: ${failureAccount(error.cause)}`),
    ),
    Effect.mapError(() => new ChooserUnavailable()),
  );

/** The system's choosers, each over Matter's window; none without one. */
export const chooserDesk = Effect.map(MainWindow, (window): DeskService<"chooser"> => {
  const opened = (options: OpenDialogOptions) =>
    Effect.gen(function* () {
      const over = window.current();
      if (!over) return undefined;
      const choice = yield* chooser(() => dialog.showOpenDialog(over, options));
      return choice.canceled ? undefined : choice.filePaths[0];
    });
  const saved = (options: SaveDialogOptions) =>
    Effect.gen(function* () {
      const over = window.current();
      if (!over) return undefined;
      // Linux's GTK save dialog replaces an existing file without asking unless
      // `showOverwriteConfirmation` is set; macOS and Windows confirm by themselves.
      const properties: NonNullable<SaveDialogOptions["properties"]> = options.properties?.includes(
        "showOverwriteConfirmation",
      )
        ? options.properties
        : ["showOverwriteConfirmation", ...(options.properties ?? [])];
      const choice = yield* chooser(() => dialog.showSaveDialog(over, { ...options, properties }));
      return choice.canceled || !choice.filePath ? undefined : choice.filePath;
    });
  return {
    folder: ({ title, button }) =>
      opened({
        properties: ["openDirectory"],
        ...titled(title),
        ...(button ? { buttonLabel: button } : {}),
      }),
    file: (shown) =>
      opened({ properties: ["openFile"], ...titled(shown.title), ...filters(shown) }),
    saveAs: (shown) =>
      saved({
        ...titled(shown.title),
        ...(shown.suggestedName ? { defaultPath: shown.suggestedName } : {}),
        ...filters(shown),
      }),
  };
});

const openDesk: DeskService<"open"> = {
  file: (path) =>
    Effect.map(
      Effect.promise(() => shell.openPath(path)),
      (problem) => problem || undefined,
    ),
  showInFolder: (path) => Effect.sync(() => shell.showItemInFolder(path)),
  link: (url) =>
    Effect.promise(() =>
      shell.openExternal(url).then(
        () => undefined,
        (refused: unknown) => problemText(refused),
      ),
    ),
};

/** Matter's window as the desktop draws it: what is on screen of it, a
 * recording of one of its windows, its page's storage, its look, the frames
 * its app documents may load, and this version's good start, which
 * `started` marks for the loader. */
const windowDesk = (started: () => boolean) =>
  Effect.map(
    Effect.all([MainWindow, WindowRecorder]),
    ([window, recorder]): DeskService<"window"> => ({
      ...recorder,
      capture: (rect) =>
        Effect.suspend(() => {
          const frame = window.current();
          return frame && window.onScreen() ? capturePng(frame, rect) : Effect.succeed(undefined);
        }),
      // Matter's page keeps its storage in the default session.
      keepDrafts: Effect.sync(() => session.defaultSession.flushStorageData()),
      paint: window.paint,
      startedWell: Effect.sync(started),
      allowFrames: window.allowFrames,
      forgetFrames: window.forgetFrames,
    }),
  );

/** Matter's own update: `handOff` gives Install's installer to Matter's end,
 * which opens it once everything else has stopped, and `verify` is the
 * loader's, which alone holds the release keys. */
const updateDesk = (
  handOff: (handoff: Handoff) => boolean,
  verify: (text: string) => Manifest,
): DeskService<"update"> => ({
  restart: Effect.sync(() => {
    app.relaunch();
    app.quit();
  }),
  install: (handoff) =>
    Effect.sync(() => {
      handOff(handoff);
      app.quit();
    }),
  verify: (text) => trusting(() => verify(text)),
});

/** What the desk answers the server with, every call of its table:
 * attention, choosers, files and links opened, Matter's window as the
 * desktop draws it, Matter's own update, handed to its end by `handOff` and
 * verified by the loader, dictation's shell half, and the web surfaces and
 * pages. Each reads nothing of the server's: what it is told comes in its
 * calls. */
export const deskServices = (shell: {
  readonly handOff: (handoff: Handoff) => boolean;
  /** This version started well, as the loader marks it: whether that is on disk. */
  readonly started: () => boolean;
  /** The loader's check of `latest.json`, which throws its refusal. */
  readonly verify: (text: string) => Manifest;
}): Effect.Effect<
  DeskServices,
  never,
  MainWindow | DeskLink | DictationShell | WebPages | Pages | WindowRecorder | LoopbackViews
> =>
  Effect.gen(function* () {
    return {
      attention: yield* attentionDesk,
      chooser: yield* chooserDesk,
      open: openDesk,
      window: yield* windowDesk(shell.started),
      update: updateDesk(shell.handOff, shell.verify),
      dictation: (yield* DictationShell).desk,
      web: yield* webDesk,
    };
  });
