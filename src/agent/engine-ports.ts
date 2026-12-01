import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

/** Says that a server an engine runs listens at `port` on this computer, for
 * the scope it listens in: Matter's own port, which a paired computer's carrier
 * to this computer's loopback never reaches (`OwnPorts`, in the server). Says
 * nothing where no agent process hears it, as in a driver's own test. */
export const EnginePorts = Context.Reference<
  (port: number) => Effect.Effect<void, never, Scope.Scope>
>("@matter/EnginePorts", { defaultValue: () => () => Effect.void });
