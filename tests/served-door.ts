import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { onTestFinished } from "vitest";
import type { DeskSnapshot } from "../src/contract/desk.ts";
import {
  APP_SERVED,
  type AppStart,
  doorAddress,
  holdSocket,
  type Start,
} from "../src/contract/start.ts";
import { Connections } from "../src/door/connections.ts";
import type { Devices } from "../src/door/devices.ts";
import type { Door } from "../src/door/dispatch.ts";
import { deviceAdmitted } from "../src/door/session.ts";
import { type Admitted, type Entry, serveDoor } from "../src/door/socket.ts";
import { ticketSlot } from "../src/door/ticket.ts";
import { LOOK } from "./desk-link-fake.ts";

/** Main's build, which a page and its preload must be. */
const BUILD = "this-build";
/** What a desk is sent first: a look, and dictation's key on either Option. */
export const DESK_SNAPSHOT: DeskSnapshot = {
  "window.paint": [LOOK],
  "dictation.keyChoice": ["either"],
};

/**
 * `door` served for a test, until it ends or `close`: `start` is what the
 * preload hands a page, with a new ticket in place of the last, and `open`
 * opens the socket a page of `build` opens with it; `openDesk` opens a desk's
 * socket with a new ticket of the desk's own slot. `sent` counts the
 * connections sent their snapshot; `connections` are the door's. Any other
 * request is `routes`' to answer. With `bare`, a page with no ticket is let
 * in too, as a window's: the test's own rule, for a page with no preload.
 * With `more.devices`, a page with no ticket is let in as the listener lets
 * a paired device's in (`deviceAdmitted`), and with `more.clock` the door
 * runs on a test clock of its own, which `adjust` moves on. `more.build` is
 * the build the door lets in, its own by default. With `more.device`, a page
 * with no ticket is let in as that device, and `more.logged` hears each line
 * the door logs. `more.loopback` answers an upgrade at the loopback path
 * (404 by default).
 */
export async function served<R>(
  door: Door<R>,
  outgoingMax?: number,
  routes: (request: Request) => Promise<Response> = async () => new Response(null, { status: 404 }),
  bare = false,
  more: {
    readonly devices?: Devices["Service"];
    readonly clock?: boolean;
    readonly build?: string;
    readonly device?: Admitted & { readonly kind: "device" };
    readonly logged?: string[];
    readonly loopback?: Entry["loopback"];
  } = {},
) {
  const scope = Effect.runSync(Scope.make());
  onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const windows = ticketSlot<Admitted>();
  const desks = ticketSlot<Admitted>();
  let sent = 0;
  const admitted: Admitted = {
    kind: "window",
    presence: () => ({ visible: true, focused: true }),
    snapshotSent: Effect.sync(() => {
      sent += 1;
    }),
  };
  const context = await Effect.runPromise(
    Scope.provide(
      Layer.build(
        Layer.mergeAll(
          Connections.layer,
          more.clock ? TestClock.layer() : Layer.empty,
          more.logged
            ? Logger.layer([
                Logger.make(({ message }) => {
                  more.logged?.push(
                    (Array.isArray(message) ? message : [message]).map(String).join(" "),
                  );
                }),
              ])
            : Layer.empty,
        ),
      ),
      scope,
    ),
  );
  const { port, closePages } = await Effect.runPromise(
    Scope.provide(
      serveDoor(
        door as unknown as Door<never>,
        {
          build: more.build ?? BUILD,
          admit: (ticket, headers) =>
            (ticket !== null && (windows.redeem(ticket) ?? desks.redeem(ticket))) ||
            (more.devices
              ? deviceAdmitted(more.devices, headers)
              : (more.device ?? (bare ? admitted : undefined))),
          routes,
          loopback:
            more.loopback ?? (() => Effect.succeed(HttpServerResponse.empty({ status: 404 }))),
        },
        0,
        outgoingMax,
      ).pipe(Effect.provide(context)),
      scope,
    ),
  );
  const start = (): AppStart => ({
    kind: "app",
    door: `ws://127.0.0.1:${port}`,
    ticket: windows.issue(admitted),
    windowState: { fullScreen: false },
    preload: BUILD,
    platform: "linux",
    pathOf: () => null,
    served: APP_SERVED,
  });
  return {
    port,
    start,
    open: (given: Start = start(), build = BUILD) => holdSocket(doorAddress(given, build)),
    openDesk: () =>
      holdSocket(
        `ws://127.0.0.1:${port}/?ticket=${desks.issue({ kind: "desk", snapshot: Effect.succeed(DESK_SNAPSHOT) })}`,
      ),
    sent: () => sent,
    /** Moves the test clock on by `ms`. */
    adjust: (ms: number) => Effect.runPromise(TestClock.adjust(ms).pipe(Effect.provide(context))),
    connections: Context.get(context, Connections),
    /** Closes the pages' connections, as Matter does first as it quits. */
    closePages: () => Effect.runPromise(closePages),
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}
