import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type { BrowserWindow } from "electron";
import { mayLoad } from "../contract/app-frames.ts";
import type { WindowLook } from "../contract/desk.ts";
import { DeskLink } from "./desk-link.ts";

/** What changes whether Matter's window is on screen or focused. */
const WINDOW_PRESENCE = ["show", "hide", "minimize", "restore", "focus", "blur", "closed"] as const;

/** The app hidden as a whole, which only a Mac does: whether it is now, and
 * each time that may have changed, which the window doesn't say. */
export interface HiddenApp {
  readonly now: () => boolean;
  /** Calls `heard` at each change until the answer is called. */
  readonly changes: (heard: () => void) => () => void;
}

/** How the shell paints Matter's window in a look: the window, once there
 * is one, and the app's own chrome either way. */
export type Painter = (window: BrowserWindow | undefined, look: WindowLook) => void;

/**
 * Matter's window, the `BrowserWindow` itself, and what the shell holds for
 * it as the server last said: the look it is painted in, and what frames
 * under each open app document may load. Each document of its page connects
 * to the door by a ticket of its own, and what lives for it lives in that
 * connection's scope. Each change of whether it is on screen or focused is
 * told to the server as it happens. Once a quit began (`closed`) it answers
 * no window to anyone and opens none, so nothing still starting, no second
 * launch and no notification puts one on screen again.
 */
export class MainWindow extends Context.Service<
  MainWindow,
  {
    /** Opens Matter's window, which `make` creates in the look it is
     * painted in. Matter quits with it. Once a quit began, it opens none and
     * is interrupted. */
    readonly open: (make: (look: WindowLook) => BrowserWindow) => Effect.Effect<BrowserWindow>;
    /** The window, until it closes or a quit began: a closed one throws on
     * any use. */
    readonly current: () => BrowserWindow | undefined;
    /** Brings the window to the front, restored and focused: the one it
     * brought, or none. */
    readonly front: () => BrowserWindow | undefined;
    /** Matter's window is on screen: not hidden, and not minimized. */
    readonly onScreen: () => boolean;
    /** Paints the window in `look`, kept for the window to open in. */
    readonly paint: (look: WindowLook) => Effect.Effect<void>;
    /** Paints it again in the look it was last given: what is drawn by its
     * page's zoom follows it, which is known once the page has loaded. */
    readonly repaint: () => void;
    /** Frames under app document `token` may load from `origins`. */
    readonly allowFrames: (token: string, origins: readonly string[]) => Effect.Effect<void>;
    readonly forgetFrames: (token: string) => Effect.Effect<void>;
    /** Whether a frame under `parents`, nearest first, may load `raw`, in
     * Electron's own turn (`mayLoad`). */
    readonly frameMayLoad: (raw: string, parents: readonly string[]) => boolean;
  }
>()("@matter/MainWindow") {
  static readonly layer = (
    hidden: HiddenApp,
    painter: Painter,
    closed: () => boolean,
  ): Layer.Layer<MainWindow, never, DeskLink> =>
    Layer.effect(
      MainWindow,
      Effect.gen(function* () {
        const link = yield* DeskLink;
        const window = yield* Ref.make<BrowserWindow | undefined>(undefined);
        const look = yield* Ref.make<WindowLook | undefined>(undefined);
        const frames = yield* Ref.make<ReadonlyMap<string, readonly string[]>>(new Map());
        const current = () => {
          const shown = Ref.getUnsafe(window);
          return shown && !shown.isDestroyed() && !closed() ? shown : undefined;
        };
        const onScreen = () => {
          const shown = current();
          return !!shown && shown.isVisible() && !shown.isMinimized() && !hidden.now();
        };
        // Said in Electron's turn, in order.
        const tell = () =>
          link.tell(
            link.raise.presence({ visible: onScreen(), focused: current()?.isFocused() ?? false }),
          );
        yield* Effect.acquireRelease(
          Effect.sync(() => hidden.changes(tell)),
          (stop) => Effect.sync(stop),
        );
        return MainWindow.of({
          open: Effect.fn("MainWindow.open")(function* (make: (look: WindowLook) => BrowserWindow) {
            if (closed()) return yield* Effect.interrupt;
            const painted = Ref.getUnsafe(look);
            if (!painted) return yield* Effect.die(new Error("No look to open the window in"));
            const shown = make(painted);
            yield* Ref.set(window, shown);
            for (const change of WINDOW_PRESENCE) shown.on(change as "show", tell);
            tell();
            return shown;
          }),
          current,
          front: () => {
            const shown = current();
            if (!shown) return undefined;
            if (shown.isMinimized()) shown.restore();
            shown.show();
            shown.focus();
            return shown;
          },
          onScreen,
          paint: (now) =>
            Effect.andThen(
              Ref.set(look, now),
              Effect.sync(() => painter(current(), now)),
            ),
          repaint: () => {
            const now = Ref.getUnsafe(look);
            if (now) painter(current(), now);
          },
          allowFrames: (token, origins) =>
            Ref.update(frames, (all) => new Map(all).set(token, origins)),
          forgetFrames: (token) =>
            Ref.update(frames, (all) => {
              const rest = new Map(all);
              rest.delete(token);
              return rest;
            }),
          frameMayLoad: (raw, parents) => mayLoad(Ref.getUnsafe(frames), raw, parents),
        });
      }),
    );
}
