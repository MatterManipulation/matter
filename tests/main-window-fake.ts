import { EventEmitter } from "node:events";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Scope from "effect/Scope";
import type { BrowserWindow } from "electron";
import { ClientGone } from "../src/door/connection.ts";
import { Connections } from "../src/door/connections.ts";

/** Matter's window as main's owners use it, without Electron: its page loads
 * and goes as a test says, and what main pushes to it is kept in `sent`. */
export function fakeWindow(
  options: {
    visible?: () => boolean;
    focused?: () => boolean;
    /** Hears each message as main sends it, in the turn it is sent. */
    heard?: (channel: string, args: unknown[]) => void;
    /** Runs as the page is captured, before the capture answers. */
    capturing?: () => Promise<void>;
  } = {},
) {
  const sent: { channel: string; args: unknown[] }[] = [];
  /** The rectangles captured, in the page's pixels. */
  const captured: unknown[] = [];
  const webContents = Object.assign(new EventEmitter(), {
    isCrashed: () => false,
    send: (channel: string, ...args: unknown[]) => {
      sent.push({ channel, args });
      options.heard?.(channel, args);
    },
    getZoomFactor: () => 1,
    capturePage: async (rect?: unknown) => {
      captured.push(rect);
      await options.capturing?.();
      return { toPNG: () => pngOf(8, 8), getScaleFactors: () => [1] };
    },
  });
  let destroyed = false;
  /** What brought it to the front, in order. */
  const brought: string[] = [];
  const window = Object.assign(new EventEmitter(), {
    webContents,
    show: () => brought.push("show"),
    focus: () => brought.push("focus"),
    restore: () => brought.push("restore"),
    isDestroyed: () => destroyed,
    isVisible: () => options.visible?.() ?? true,
    isMinimized: () => false,
    isFocused: () => options.focused?.() ?? true,
  });
  return {
    window: window as unknown as BrowserWindow,
    sent,
    captured,
    brought,
    /** Its page commits a document and finishes loading it. */
    loads() {
      webContents.emit("did-navigate");
      webContents.emit("did-finish-load");
    },
    /** Its page commits another document, which hasn't loaded yet. */
    navigates: () => webContents.emit("did-navigate"),
    /** Its page's renderer goes. */
    crashes: () => webContents.emit("render-process-gone"),
    closes() {
      destroyed = true;
      window.emit("closed");
    },
  };
}

/** An app no one hides as a whole, as everywhere but a Mac. */
export const SHOWN_APP = { now: () => false, changes: () => () => {} };

/** The bytes a PNG's header says its size with: all `capturePng` reads. */
export function pngOf(width: number, height: number) {
  const png = Buffer.alloc(24);
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  return png;
}

/**
 * The window's connection to the door as its page keeps one, one per
 * document of `fake`'s page, for the scope this runs in: its page committing
 * another document, its renderer going or its window closing ends the
 * connection, as its socket's close does, and the next document's is
 * another, until the window closes. It hears what main pushes in `sent`, and what main asks it too,
 * as its path, the number it gave the call and its arguments; `reply`
 * answers that call, and the connection's end fails what it was asked
 * `CLIENT_GONE`, as a socket's does.
 */
export const windowConnections = (fake: ReturnType<typeof fakeWindow>) =>
  Effect.gen(function* () {
    const connections = yield* Connections;
    const life = yield* Effect.scope;
    const run = yield* FiberSet.makeRuntime<never>();
    const { window } = fake;
    const asked = new Map<number, Deferred.Deferred<unknown, ClientGone>>();
    let next = 0;
    const reachable = () => !window.isDestroyed() && !window.webContents.isCrashed();
    const opened = Effect.gen(function* () {
      const scope = yield* Scope.fork(life);
      const own = new Set<number>();
      yield* Scope.addFinalizer(
        scope,
        Effect.sync(() => {
          for (const id of own) {
            const waiting = asked.get(id);
            if (waiting) Deferred.doneUnsafe(waiting, Effect.fail(new ClientGone()));
          }
        }),
      );
      yield* connections
        .open("window", {
          // To its page, as the window's socket would carry it, while it has one.
          send: (path, args) => {
            if (!reachable()) return false;
            window.webContents.send(path, ...args);
            return true;
          },
          ask: (path, args) =>
            Effect.suspend(() => {
              if (!reachable()) return Effect.fail(new ClientGone());
              const id = next++;
              const answered = Deferred.makeUnsafe<unknown, ClientGone>();
              asked.set(id, answered);
              own.add(id);
              window.webContents.send(path, id, ...args);
              return Effect.ensuring(
                Deferred.await(answered),
                Effect.sync(() => {
                  asked.delete(id);
                  own.delete(id);
                }),
              );
            }),
          presence: () => ({ visible: window.isVisible(), focused: true }),
          report: () => {},
        })
        .pipe(Scope.provide(scope));
      return scope;
    });
    let current = yield* opened;
    const gone = () =>
      run(
        Effect.gen(function* () {
          const last = current;
          current = yield* opened;
          yield* Scope.close(last, Exit.void);
        }),
      );
    window.webContents.on("did-navigate", gone);
    window.webContents.on("render-process-gone", gone);
    // A closed window's page connects no more.
    window.on("closed", () => run(Scope.close(current, Exit.void)));
    return {
      /** The page answers call `id`; one no longer asked is let go. */
      reply: (id: number, value: unknown) => {
        const answered = asked.get(id);
        if (answered) Deferred.doneUnsafe(answered, Effect.succeed(value));
      },
    };
  });
