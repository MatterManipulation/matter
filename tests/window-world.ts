import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import { WINDOW_REQUEST } from "../src/contract/start.ts";
import { Connections } from "../src/door/connections.ts";
import { DeskEvents } from "../src/door/desk-events.ts";
import { Devices } from "../src/door/devices.ts";
import { Permissions } from "../src/home/permissions.ts";
import type { ShellRequest } from "../src/sdk/windows.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import type { WindowDesk } from "../src/server/desks.ts";
import { Windows } from "../src/server/window-handlers.ts";
import { MainWindow } from "../src/shell/main-window.ts";
import { linkToEvents, openWindow } from "./desk-link-fake.ts";
import { onHome } from "./home.ts";
import { fakeWindow, SHOWN_APP, windowConnections } from "./main-window-fake.ts";
import { fakeTailscale } from "./tailscale-fixture.ts";

/** Main's window tools over `desk`, on the home at `home`. */
export const windowLayer = (home: string, desk: Layer.Layer<WindowDesk, never, MainWindow>) =>
  Windows.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(desk, Connections.layer, Confirmations.layer)),
    Layer.provideMerge(
      MainWindow.layer(
        SHOWN_APP,
        () => {},
        () => false,
      ),
    ),
    Layer.provideMerge(linkToEvents),
    Layer.provideMerge(DeskEvents.layer),
    Layer.provideMerge(onHome(home, Permissions.layer)),
    // A fixture's tailnet: no test reads a real one's.
    Layer.provideMerge(onHome(home, Devices.layerWith(fakeTailscale()))),
    Layer.orDie,
  );

/** A window whose page has loaded, Matter on screen unless `visible` says not,
 * and "Let agents see Matter's windows" as `allowed` says. */
export const windowWorld = (options: { allowed: boolean; visible?: () => boolean }) =>
  Effect.gen(function* () {
    /** Each request sent to the page, as it is sent. */
    const sent = yield* Queue.unbounded<{ id: number; request: ShellRequest }>();
    const fake = fakeWindow({
      ...options,
      heard: (channel, [id, request]) => {
        if (channel === WINDOW_REQUEST)
          Queue.offerUnsafe(sent, { id: id as number, request: request as ShellRequest });
      },
    });
    yield* openWindow(() => fake.window);
    const { reply } = yield* windowConnections(fake);
    yield* Effect.orDie(Permissions.use((switches) => switches.setSeeWindows(options.allowed)));
    return {
      fake,
      sent,
      windows: yield* Windows,
      /** Matter's page answers the next request it was asked, which this returns. */
      answer: (value: unknown) =>
        Effect.map(Queue.take(sent), ({ id, request }) => {
          reply(id, value);
          return request;
        }),
      /** Matter's page answers request `id`. */
      reply,
    };
  });
