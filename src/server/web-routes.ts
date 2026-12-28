import { randomUUID } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import type { WebDeskEvent } from "../contract/desk-web.ts";
import type { QuarkIdentity } from "../contract/quark-identity.ts";
import { Connections } from "../door/connections.ts";
import * as Ports from "../quark-host/ports.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import type { WebEvent } from "../sdk/web.ts";
import { WebDesk } from "./desks.ts";

type Untyped = (path: string, ...args: readonly unknown[]) => boolean;

/**
 * Where what the shell says of its web surfaces and pages goes, on the
 * server's side: a quark run's events to that run's process, while the
 * server routes them; a push for Matter's window to the window's
 * connection, while one is live. What reaches no one is dropped.
 */
export class WebRoutes extends Context.Service<
  WebRoutes,
  {
    /** The events of `run` reach `heard` for the scope this runs in, and
     * nothing of it after. */
    readonly route: (
      run: string,
      heard: (event: WebEvent) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** What the shell said happened, where it goes (`DESK.events.web`). */
    readonly said: (event: WebDeskEvent) => void;
  }
>()("@matter/WebRoutes") {
  static readonly layer: Layer.Layer<WebRoutes, never, Connections> = Layer.effect(
    WebRoutes,
    Effect.gen(function* () {
      const connections = yield* Connections;
      const runs = yield* Ref.make<ReadonlyMap<string, (event: WebEvent) => void>>(new Map());
      const said = (event: WebDeskEvent) => {
        if (event.type === "web") return Ref.getUnsafe(runs).get(event.run)?.(event.event);
        const window = connections.window();
        // Each push's arguments are its own (`WebDeskEvent`), which a
        // union of them can't say to `push`.
        if (window) (window.push as Untyped)(event.push, ...event.args);
      };
      const route = (run: string, heard: (event: WebEvent) => void) =>
        Effect.acquireRelease(
          Ref.update(runs, (all) => new Map(all).set(run, heard)),
          () =>
            Ref.update(runs, (all) => {
              const rest = new Map(all);
              rest.delete(run);
              return rest;
            }),
        );
      return WebRoutes.of({ route, said });
    }),
  );
}

/** A quark's web pages, in the shell, for one run under an ID minted for
 * it: its events reach it while it runs, and as it ends the shell closes
 * them, the last of what they say heard, and nothing after. A quark Matter
 * no longer runs can't ask. */
export const webPort = Layer.effect(
  Ports.WebPages,
  Effect.gen(function* () {
    const states = yield* QuarkStates;
    const desk = yield* WebDesk;
    const routes = yield* WebRoutes;
    return Ports.WebPages.of({
      open: Effect.fn("WebPages.open")(function* (identity: QuarkIdentity, heard) {
        const run = randomUUID();
        yield* routes.route(run, heard);
        // The shell opens the run at its first request; told gone, it closes
        // what it opened, and a desk that is gone has nothing of it.
        yield* Effect.addFinalizer(() => Effect.ignore(desk.gone({ kind: "run", run })));
        return {
          request: (request, person) =>
            Effect.andThen(
              states.bound(identity),
              desk.request({ run, identity, request, person }),
            ),
        };
      }),
    });
  }),
);
