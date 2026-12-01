import { join } from "node:path";
import * as Layer from "effect/Layer";
import { DeskLink } from "./desk-link.ts";
import { dictationShellLayer } from "./electron-desks.ts";
import { webPagesLayer } from "./electron-web-desk.ts";
import { LoopbackViews } from "./loopback-views.ts";
import { type HiddenApp, MainWindow, type Painter } from "./main-window.ts";
import { matterWindowLayer, type WindowMaking } from "./matter-window.ts";
import { Recorders } from "./recorder.ts";
import { WindowRecorder } from "./window-recording.ts";

/** What the shell is built from: its window's making, Matter's home, where
 * web pages stage their downloads, and how its window is painted. */
export interface ShellConfig extends WindowMaking {
  readonly home: string;
  /** The app hidden as a whole, which only a Mac does. */
  readonly hidden: HiddenApp;
  readonly paint: Painter;
  /** A quit began: from then the shell shows no window. */
  readonly closed: () => boolean;
}

/**
 * The shell, as one layer: its desk's link to the server first, then
 * Matter's window, dictation's key, the web surfaces and pages and the
 * recorder of its windows, then the window itself, which opens once the
 * server's snapshot is in and loads its page last. It reaches the server only by its link and the `app://`
 * forward. As Matter quits its window hides first, and it goes last, once
 * the server's process has exited.
 */
export const shellLayer = (config: ShellConfig) =>
  matterWindowLayer(config).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        dictationShellLayer,
        webPagesLayer(config.home, join(config.root, "dist", "renderer", "assets", "fonts")),
        WindowRecorder.layer(config.home),
        LoopbackViews.layer(config.door.loopback),
      ),
    ),
    // One recorders' session for web pages' recordings and windows' alike.
    Layer.provideMerge(Recorders.layer),
    Layer.provideMerge(MainWindow.layer(config.hidden, config.paint, config.closed)),
    Layer.provideMerge(DeskLink.layer(config.door)),
  );
