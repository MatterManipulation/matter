import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type { BrowserWindow, WebContents } from "electron";
import type { DeskRaise, DeskServices, WindowLook } from "../src/contract/desk.ts";
import type { DictationEvent } from "../src/contract/desk-dictation.ts";
import { DeskEvents } from "../src/door/desk-events.ts";
import type { MatterFailure } from "../src/sdk/coded-error.ts";
import { DictationDesk } from "../src/server/dictation-desk.ts";
import { DeskLink } from "../src/shell/desk-link.ts";
import { DictationShell, type DictationSystem } from "../src/shell/dictation-shell.ts";
import { MainWindow } from "../src/shell/main-window.ts";
import { untrusted } from "../src/updates/manifest.ts";

/** The shell's link to the server as a test stands in for it: what the
 * shell tells is kept in `told`, by its path and arguments, as it is told;
 * a page's ticket is `ticket-<n>`. */
export function fakeLink() {
  const told: unknown[][] = [];
  let tickets = 0;
  const kept =
    (path: string) =>
    (...args: unknown[]) =>
      Effect.sync(() => void told.push([path, ...args]));
  const raise = {
    notification: kept("notification"),
    presence: kept("presence"),
    dictation: kept("dictation"),
    web: kept("web"),
    windowState: kept("windowState"),
    zoom: kept("zoom"),
    dev: kept("dev"),
    ticket: () => Effect.sync(() => `ticket-${++tickets}`),
  } as unknown as DeskRaise<MatterFailure>;
  return {
    told,
    layer: Layer.succeed(DeskLink, {
      raise,
      tell: (effect) => void Effect.runFork(effect),
      serve: () => Effect.void,
    }),
  };
}

/** A look a window can be painted in. */
export const LOOK: WindowLook = {
  palette: {
    mode: "dark",
    accent: "#000000",
    background: "#000000",
    dark_background: "#000000",
    darker_background: "#000000",
    lighter_background: "#000000",
    foreground: "#ffffff",
    bright_foreground: "#ffffff",
    red: "#ff0000",
    yellow: "#ffff00",
    green: "#00ff00",
    blue: "#0000ff",
    cyan: "#00ffff",
    magenta: "#ff00ff",
  },
  density: "comfortable",
};

/** Dictation's two halves joined in one process, as the desk's link joins
 * them: the shell's half (`DictationShell`), its events told in order to the
 * server's view of it (`DictationDesk`), and the page in Matter's window,
 * `field`, the one its mic presses in. */
export const dictationHalves = (system: DictationSystem, field: () => WebContents | undefined) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<DictationEvent>();
      const run = yield* FiberSet.makeRuntime<never>();
      const link = DeskLink.of({
        raise: {
          dictation: (event: DictationEvent) => Queue.offer(events, event).pipe(Effect.asVoid),
        } as unknown as DeskRaise<MatterFailure>,
        tell: (effect) => void run(Effect.ignore(effect)),
        serve: () => Effect.void,
      });
      const window = { current: () => field() && { webContents: field() } };
      const built = yield* Layer.build(DictationShell.layer(system)).pipe(
        Effect.provideService(DeskLink, link),
        Effect.provideService(MainWindow, window as unknown as MainWindow["Service"]),
      );
      const shell = Context.get(built, DictationShell);
      return Context.make(DictationShell, shell).pipe(
        Context.add(DictationDesk, { ...shell.desk, events: Stream.fromQueue(events) }),
      );
    }),
  );

/** The shell's link joined to the server's `DeskEvents` in one process: the
 * window's presence, a notification's click and dictation's key reach the
 * server as the desk's events would. */
export const linkToEvents = Layer.effect(
  DeskLink,
  Effect.map(DeskEvents, (events) =>
    DeskLink.of({
      raise: events.raise as unknown as DeskRaise<MatterFailure>,
      tell: (told) => void Effect.runFork(told),
      serve: () => Effect.void,
    }),
  ),
);

/** Opens Matter's window as `make` makes it, painted first in `LOOK`. */
export const openWindow = (make: () => BrowserWindow) =>
  MainWindow.use((window) => Effect.andThen(window.paint(LOOK), window.open(make)));

/** A desk that answers every call of the table, keeping what it was asked
 * in `asked`, each as its path and its arguments, and telling `told` of
 * each as it is asked. */
export function fakeDesk(
  asked: unknown[][],
  told: (call: unknown[]) => void = () => {},
): DeskServices {
  const keep = (call: unknown[]) => {
    asked.push(call);
    told(call);
  };
  const heard =
    (path: string) =>
    (...args: unknown[]) =>
      Effect.sync(() => keep([path, ...args]));
  const answers =
    <A>(path: string, answer: A) =>
    (...args: unknown[]) =>
      Effect.sync(() => {
        keep([path, ...args]);
        return answer;
      });
  const none = (path: string) => Effect.sync(() => keep([path]));
  return {
    attention: {
      badge: heard("attention.badge"),
      notify: heard("attention.notify"),
      close: heard("attention.close"),
      attend: none("attention.attend"),
      nudge: none("attention.nudge"),
      front: none("attention.front"),
    },
    chooser: {
      folder: answers("chooser.folder", "/Users/someone/picked"),
      file: answers("chooser.file", undefined),
      saveAs: answers("chooser.saveAs", undefined),
    },
    open: {
      file: answers("open.file", undefined),
      showInFolder: heard("open.showInFolder"),
      link: answers("open.link", "No app opens this link"),
    },
    window: {
      capture: answers("window.capture", "iVBORw0KGgo="),
      record: heard("window.record"),
      recordArea: heard("window.recordArea"),
      recorded: Effect.sync(() => {
        keep(["window.recorded"]);
        return undefined;
      }),
      stopRecording: heard("window.stopRecording"),
      keepDrafts: none("keep"),
      paint: heard("window.paint"),
      startedWell: Effect.as(none("window.startedWell"), true),
      allowFrames: heard("window.allowFrames"),
      forgetFrames: heard("window.forgetFrames"),
    },
    update: {
      restart: none("update.restart"),
      install: heard("update.install"),
      // A loader with no release key: it trusts nothing.
      verify: (text) =>
        Effect.andThen(
          Effect.sync(() => keep(["update.verify", text])),
          Effect.fail(untrusted("this desk holds no release key")),
        ),
    },
    dictation: {
      mark: answers("dictation.mark", "text" as const),
      write: answers("dictation.write", "written" as const),
      ended: heard("dictation.ended"),
      keyChoice: heard("dictation.keyChoice"),
      microphone: Effect.succeed("granted"),
      askMicrophone: Effect.succeed(true),
      toggle: none("dictation.toggle"),
      microphoneSettings: none("dictation.microphoneSettings"),
    },
    web: {
      request: answers("web.request", { handle: "0123456789abcdef0123456789abcdef" }),
      gone: heard("web.gone"),
      takeShortcuts: heard("web.takeShortcuts"),
      shown: heard("web.shown"),
      take: heard("web.take"),
      showPage: answers("web.showPage", "matter-page://0123456789abcdef/"),
      dropPage: heard("web.dropPage"),
      loopback: heard("web.loopback"),
      drawPage: answers("web.drawPage", { height: 320, console: [], png: "iVBORw0KGgo=" }),
    },
  };
}
