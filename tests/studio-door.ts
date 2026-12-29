// Studio's door with its real loopback route, and the Mac that reaches it.
import { WebSocket } from "@effect/platform-node/NodeWS";
import * as Effect from "effect/Effect";
import type { Device, Devices } from "../src/door/devices.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { loopbackRoute } from "../src/door/loopback.ts";
import { leftOf, pairedBy, sessionCookieName } from "../src/door/session.ts";
import { listeners } from "../src/listeners.ts";
import { served } from "./served-door.ts";

export const STUDIO = "0f9a3c1e-2b4d-4e6f-8a1b-3c5d7e9f1a2b";
export const ORIGIN = "https://studio.example.ts.net:4000";
const TOKEN = "mac-on-studio";
/** The Mac's own ID, which its device's record on studio carries. */
const MAC = "6b1f0e2a-3c4d-4e5f-8a9b-0c1d2e3f4a5b";

/** Studio's door with its real route, the Mac paired there as a device, at
 * most `most` carriers open for it at once. */
export async function studioDoor(most?: number, own: readonly number[] = []) {
  const devices = {
    address: () => 4000,
    whose: (token: string) =>
      token === TOKEN
        ? ({ id: "mac", name: "Matter on mac", origin: ORIGIN, computer: MAC } as Device)
        : undefined,
    open: () => true,
    unpaired: listeners<string>().heard,
    off: listeners<void>().heard,
  } as unknown as Devices["Service"];
  const door = await served(
    makeDoor<never>(() => {}),
    undefined,
    undefined,
    false,
    {
      loopback: loopbackRoute(
        {
          paired: (headers) => pairedBy(headers, devices),
          leaves: (paired) => leftOf(devices, paired),
          own: Effect.succeed(new Set(own)),
          offered: () => Effect.succeed(undefined),
        },
        most,
      ),
    },
  );
  return door.port;
}

/** The Mac's carriers to studio's loopback, through its door at `door`. */
export const reaching = (door: number) => (_computer: string, port: number) =>
  new WebSocket(`ws://127.0.0.1:${door}/computer/loopback?port=${port}`, {
    headers: { cookie: `${sessionCookieName(4000)}=${TOKEN}`, origin: ORIGIN },
  });
