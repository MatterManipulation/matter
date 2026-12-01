import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";

/**
 * The ports this Matter's own listeners hold on this computer now: the
 * door's, the MCP endpoint's, the listener that
 * carries a view of another computer's `localhost`, each that carries a port
 * of another computer's here (`LoopbackPorts`), and the server of
 * OpenCode the agent process runs, for the life it says (`EnginePorts`). A paired device's
 * carrier to this computer's loopback never reaches one (`loopbackRoute`):
 * Matter itself, as a page there would ask it, or a second hop through this
 * computer to a third. Each listener holds its port for the scope it listens in.
 */
export class OwnPorts extends Context.Service<
  OwnPorts,
  {
    readonly hold: (port: number) => Effect.Effect<void, never, Scope.Scope>;
    readonly now: Effect.Effect<ReadonlySet<number>>;
  }
>()("@matter/OwnPorts") {
  static readonly layer = Layer.effect(
    OwnPorts,
    Effect.gen(function* () {
      // One entry per hold: a port held twice is let go twice.
      const held = yield* Ref.make<readonly number[]>([]);
      const without = (all: readonly number[], port: number) => {
        const at = all.indexOf(port);
        return at < 0 ? all : [...all.slice(0, at), ...all.slice(at + 1)];
      };
      return OwnPorts.of({
        hold: (port) =>
          Effect.acquireRelease(
            Ref.update(held, (all) => [...all, port]),
            () => Ref.update(held, (all) => without(all, port)),
          ),
        now: Effect.map(Ref.get(held), (all) => new Set(all)),
      });
    }),
  );
}
