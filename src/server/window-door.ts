import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { DeskSnapshot, WindowLook } from "../contract/desk.ts";
import { Connections } from "../door/connections.ts";
import { DeskEvents } from "../door/desk-events.ts";
import { deviceTickets } from "../door/device-tickets.ts";
import { Devices } from "../door/devices.ts";
import { type Door, makeDoor } from "../door/dispatch.ts";
import { loopbackRoute } from "../door/loopback.ts";
import { deviceAdmitted, leftOf, pairedBy, ticketAdmitted } from "../door/session.ts";
import { type Admitted, serveDoor } from "../door/socket.ts";
import { StartSecret } from "../door/start-secret.ts";
import { ticketSlot } from "../door/ticket.ts";
import { ThisComputer } from "../home/computer.ts";
import { listenKept } from "../home/door-ports.ts";
import { EndpointAccess } from "../quark-host/endpoint-access.ts";
import { LoopbackOffers } from "../quark-host/ports.ts";
import { type AppearanceSnapshot, resolveTheme } from "../sdk/appearance.ts";
import { failureAccount } from "../sdk/errors.ts";
import { Updates } from "../updates/updates.ts";
import { Agent } from "./agent.ts";
import { Attention } from "./attention.ts";
import type { ConfirmationAnswers } from "./confirmation-answers.ts";
import { Confirmations } from "./confirmations.ts";
import type { WebDesk } from "./desks.ts";
import { WindowDesk } from "./desks.ts";
import { onAKnockCard } from "./devices-handlers.ts";
import { Dictation, keyChoiceOf } from "./dictation.ts";
import { DictationDesk } from "./dictation-desk.ts";
import { registerDictationIpc } from "./dictation-handlers.ts";
import { type Handled, registerDoorHandlers } from "./door-handlers.ts";
import { registerForwardIpc } from "./loopback-ports.ts";
import { registerLoopbackIpc } from "./loopback-proxy.ts";
import { OwnPorts } from "./own-ports.ts";
import { registerPageIpc } from "./page-handlers.ts";
import { QuarkChanges } from "./quark-changes.ts";
import { QuarkNotices } from "./quark-notifications.ts";
import { listenedRoutes } from "./served-routes.ts";
import { Looks } from "./themes.ts";
import { WebRoutes } from "./web-routes.ts";
import { registerWindowIpc, type Windows } from "./window-handlers.ts";

/** What the window's requests reach: the door's handlers', and what only
 * the window has. */
type Answered = Handled | ConfirmationAnswers | WebDesk | Windows;

/** The door Matter's window and its desk reach, on the socket they connect to. */
export class WindowDoor extends Context.Service<
  WindowDoor,
  {
    /** Every handler, and the one way to them. */
    readonly door: Door<Answered>;
    /** The listener's port, where the desk connects and the shell forwards
     * what `app://` loads. */
    readonly port: number;
    /** The one-use ticket that opens the desk's connection. */
    readonly deskTicket: string;
    /** Closes every page's connection, as Matter quits, the desk's left. */
    readonly closePages: Effect.Effect<void>;
  }
>()("@matter/WindowDoor") {}

/** What the door is built with: where the page's own files are, and
 * whether this is a development run, whose dev commands it acts on. */
export interface DoorConfig {
  readonly uiRoot: string;
  readonly development: boolean;
}

/** The look Matter's window is painted in, from the person's look and the themes. */
const lookOf = (snapshot: AppearanceSnapshot): WindowLook => ({
  palette: resolveTheme(snapshot, snapshot.appearance.theme).theme.palette,
  density: snapshot.appearance.density,
  ...(snapshot.appearance.zoom === undefined ? {} : { zoom: snapshot.appearance.zoom }),
});

/**
 * Every request of Matter's window and of a paired device's page, and every
 * event of its desk, behind the door, served on a socket at 127.0.0.1 that
 * a ticket opens for the window and the desk, and a device's session
 * cookie, from the origin it paired at, for its page, or a ticket that
 * device bought (`deviceTickets`), as another computer's Matter does. The desk's
 * ticket is issued once, as this is built; a page's is issued when its
 * desk asks for it (`DESK.events.ticket`), a new one replacing the last, so
 * each document gets its own and none a second. The server never waits for
 * a desk: what both sides hold (the look, dictation's key) is in the desk's
 * snapshot and called again at each change, which with no desk does
 * nothing, and an act with no desk fails `DESK_UNAVAILABLE`. A window's
 * connection's presence is what the desk last said; a focus any connection
 * gains, the window's or a page's, is seen by attention and quarks'
 * notices, once. Once the page's first connection was sent its snapshot,
 * this version started well: the desk is told, then Matter's own update is
 * checked. The pages' connections close first as Matter quits
 * (`closePages`), so what the window asked stops
 * before the owners it uses, and its page doesn't reload into a Matter that
 * is going; the desk's closes with this layer's scope. It listens on the
 * port the home kept (`listenKept`). The same listener
 * answers the routes of what the page loads, from `uiRoot`, to the start-up
 * secret and to a paired device (`listenedRoutes`).
 */
export const windowDoorLayer = (config: DoorConfig) =>
  Layer.effect(
    WindowDoor,
    Effect.gen(function* () {
      // A failure the window reads less of than happened, in Matter's log.
      const run = yield* FiberSet.makeRuntime<never>();
      const log = (why: string, detail?: string) =>
        void run(Effect.logError(detail ? `${why}\n${detail}` : why));
      const door = makeDoor<Answered>(log);
      yield* registerDoorHandlers(door);
      // What needs Matter's own window: the quark windows and pages it shows,
      // and the field dictation types into.
      registerWindowIpc(door.answer);
      yield* registerPageIpc(door.answer);
      yield* registerLoopbackIpc(door.answer);
      yield* registerForwardIpc(door.answer);
      const dictation = yield* Dictation;
      registerDictationIpc(door.answer, dictation, yield* DictationDesk);
      // Every request the window may make has its handler before any connects.
      const unanswered = door.unanswered();
      if (unanswered.length)
        return yield* Effect.die(new Error(`No handler answers ${unanswered.join(", ")}`));

      const events = yield* DeskEvents;
      const routes = yield* WebRoutes;
      const connections = yield* Connections;
      const attention = yield* Attention;
      const notices = yield* QuarkNotices;
      const changes = yield* QuarkChanges;
      const agent = yield* Agent;
      const looks = yield* Looks;
      const windowDesk = yield* WindowDesk;
      const started = yield* Deferred.make<void>();
      const windows = ticketSlot<Admitted>();
      const desks = ticketSlot<Admitted>();
      const window: Admitted = {
        kind: "window",
        // The window's, as the desk last said it.
        presence: events.presence,
        snapshotSent: Effect.asVoid(Deferred.succeed(started, undefined)),
      };
      door.hear({
        notification: events.raise.notification,
        dictation: events.raise.dictation,
        presence: (now) => connections.said(events.raise.presence(now)),
        web: (event) => Effect.sync(() => routes.said(event)),
        windowState: (state) =>
          Effect.sync(() => void connections.window()?.push("matter.onWindowState", state)),
        zoom: (level) =>
          looks
            .setZoom(level)
            .pipe(
              Effect.catch((error) =>
                Effect.logError(`Matter couldn't save the page's zoom: ${failureAccount(error)}`),
              ),
            ),
        saved: (saved) =>
          Effect.sync(() => void connections.window()?.push("matter.onSaved", saved)),
        dev: (command) =>
          !config.development
            ? Effect.void
            : command === "restart-quarks"
              ? Effect.asVoid(changes.restart)
              : agent.restart,
        ticket: () => Effect.sync(() => windows.issue(window)),
      });
      // The person came to Matter, on any connection: what ended meanwhile is seen.
      yield* connections.cameToLook.pipe(
        Stream.runForEach(() => Effect.andThen(attention.looked, notices.focused)),
        Effect.forkScoped,
      );

      const snapshot: Effect.Effect<DeskSnapshot> = Effect.gen(function* () {
        const look = lookOf(yield* looks.painted);
        const { key } = yield* dictation.view;
        return { "window.paint": [look], "dictation.keyChoice": [keyChoiceOf(key)] };
      });
      const devices = yield* Devices;
      const own = yield* OwnPorts;
      const offers = yield* LoopbackOffers;
      // Bought by another computer's Matter, a paired device, on its own
      // clock: none is one of the window's slots.
      const clock = yield* Clock.Clock;
      const bought = deviceTickets(() => clock.currentTimeMillisUnsafe());
      const entry = {
        build: __MATTER_BUILD__,
        admit: (ticket: string | null, headers: Headers) =>
          ticket !== null
            ? (windows.redeem(ticket) ??
              desks.redeem(ticket) ??
              ticketAdmitted(devices, bought.redeem(ticket), headers))
            : deviceAdmitted(devices, headers),
        routes: yield* listenedRoutes(
          config.uiRoot,
          yield* StartSecret,
          bought,
          onAKnockCard(yield* Confirmations, yield* ThisComputer),
        ),
        loopback: loopbackRoute({
          paired: (headers) => pairedBy(headers, devices),
          leaves: (paired) => leftOf(devices, paired),
          own: own.now,
          offered: offers.offered,
        }),
      };
      // On the port the home kept, or another when that is taken.
      const { served, ports, left } = yield* listenKept((port) => serveDoor(door, entry, port));
      const { port, closePages } = served;
      // Matter's own, which a device's carrier to this computer's loopback
      // never reaches: the door, and the endpoint, which listens from the
      // start. The address is Serve's port on the tailnet, no listener here.
      yield* own.hold(ports.door);
      const endpoint = yield* Effect.option((yield* EndpointAccess).address);
      if (endpoint._tag === "Some") yield* own.hold(Number(new URL(endpoint.value.url).port));
      yield* devices.listening(ports, left);
      // Before the listener closes: the forward goes first.
      yield* devices.forward;
      // Each change of the look after the desk's snapshot is a call; with no
      // desk it is nothing, and the next has it at connect.
      yield* looks.heard((painted) => run(Effect.ignore(windowDesk.paint(lookOf(painted)))));

      const updates = yield* Updates;
      // The page has connected and the quarks are loading: this version
      // started well. A page that loads and never connects keeps the last.
      yield* Deferred.await(started).pipe(
        Effect.andThen(Effect.ignore(windowDesk.startedWell)),
        // Checked now, then an hour after each check ends.
        Effect.andThen(updates.startedWell),
        Effect.forkScoped,
      );
      return WindowDoor.of({
        door,
        port,
        deskTicket: desks.issue({ kind: "desk", snapshot }),
        closePages,
      });
    }),
  );
