import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import type { DeskRaise, DeskServices } from "../contract/desk.ts";
import { type DeskClient, deskClient } from "../contract/desk-client.ts";
import type { DoorReach } from "../contract/server.ts";
import { holdSocket } from "../contract/start.ts";
import type { MatterFailure } from "../sdk/coded-error.ts";

/**
 * The shell's one way to the server: its desk's connection on the door's
 * socket, opened as this is built. What the desktop tells or asks the server
 * goes through `raise`; `tell` sends one in Electron's turn and waits for
 * nothing, in the order told, and a failure other than the door closing, as
 * Matter quits, is logged. `serve` answers the server's calls once every
 * handler is made. The connection ends with this layer's scope.
 */
export class DeskLink extends Context.Service<
  DeskLink,
  {
    readonly raise: DeskRaise<MatterFailure>;
    readonly tell: (told: Effect.Effect<unknown, MatterFailure>) => void;
    readonly serve: (services: DeskServices) => ReturnType<DeskClient["serve"]>;
  }
>()("@matter/DeskLink") {
  static readonly layer = (door: Pick<DoorReach, "port" | "deskTicket">) =>
    Layer.effect(
      DeskLink,
      Effect.gen(function* () {
        const held = holdSocket(`ws://127.0.0.1:${door.port}/?ticket=${door.deskTicket}`);
        const client = yield* deskClient(held);
        const run = yield* FiberSet.makeRuntime<never>();
        return DeskLink.of({
          raise: client.raise,
          tell: (told) =>
            void run(
              told.pipe(
                Effect.catch((failure) =>
                  failure.code === "DOOR_CLOSED"
                    ? Effect.void
                    : Effect.logError(
                        `The server refused what the desk told it: ${failure.message}`,
                      ),
                ),
              ),
            ),
          serve: client.serve,
        });
      }),
    );
}
