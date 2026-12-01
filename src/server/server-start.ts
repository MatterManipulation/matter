import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import type { DoorReach, ServerStart } from "../contract/server.ts";
import { Devices } from "../door/devices.ts";
import { StartSecret } from "../door/start-secret.ts";
import type { DevicesReach } from "../sdk/devices.ts";
import { LoopbackProxy } from "./loopback-proxy.ts";
import { serverLayer } from "./server-graph.ts";
import type { TerminalAsks } from "./terminal-links.ts";
import { WindowDoor } from "./window-door.ts";

/** The server as its program holds it: where it is reached once it
 * listens, and its stop. */
export interface RunningServer {
  /** The three values the shell reaches the server by, once its door
   * listens; rejected with why the server couldn't start. */
  readonly listening: Promise<DoorReach>;
  /** Stops the server and answers once all of it has settled: every page's
   * connection closes, then its owners settle while the desk still answers,
   * then the door and the rest. A start under way ends where it is. */
  readonly stop: () => Promise<void>;
  /** A new pairing link, in place of the last (`Devices.link`), whose
   * device `asks` lets in; rejected with why none can be made. */
  readonly link: (asks: TerminalAsks) => Promise<string>;
  /** Whether devices can reach Matter, read from Tailscale now, as
   * Settings → Connections shows it (`Devices.reach`). */
  readonly reach: () => Promise<DevicesReach>;
}

/**
 * Starts the server, in a runtime of its own, from its start values alone:
 * data in, data out. The shell's is another process's, and nothing joins
 * them but the values `listening` answers and the door's socket.
 */
export function startServer(
  values: ServerStart,
  options?: { readonly onRestoring?: () => Effect.Effect<void> },
): RunningServer {
  const runtime = ManagedRuntime.make(serverLayer({ ...values, ...options }).pipe(Layer.orDie));
  let closePages: Effect.Effect<void> | undefined;
  const listening = runtime.runPromise(
    Effect.gen(function* () {
      const door = yield* WindowDoor;
      closePages = door.closePages;
      return {
        port: door.port,
        deskTicket: door.deskTicket,
        secret: yield* StartSecret,
        loopback: (yield* LoopbackProxy).secret,
      };
    }),
  );
  // Said where it is awaited; once a stop ended the start, nothing waits for it.
  listening.catch(() => {});
  return {
    listening,
    stop: async () => {
      if (closePages) await runtime.runPromise(closePages);
      await runtime.dispose();
    },
    link: (asks) =>
      runtime.runPromise(
        Devices.use((devices) =>
          devices.link("terminal", (asked) => Effect.promise((signal) => asks(asked, signal))),
        ),
      ),
    reach: () => runtime.runPromise(Devices.use((devices) => devices.reach)),
  };
}

/** How long the server's program gives its stop, from when it began. */
export const STOP_BOUND = Duration.seconds(30);

/** `stop`, bounded on the `Clock`: whether it settled within `STOP_BOUND`.
 * What is still running at the bound the program's exit leaves to the next
 * start, which ends what `processes.json` recorded. */
export const withinBound = (stop: Effect.Effect<void>): Effect.Effect<boolean> =>
  stop.pipe(Effect.timeoutOption(STOP_BOUND), Effect.map(Option.isSome));
