import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { EveryonePush, Heard } from "../contract/channels.ts";
import { Connection, type Opened, type Sides } from "./connection.ts";

/** A connection live now, and how its transport reaches it. */
interface Live {
  readonly connection: Connection["Service"];
  readonly send: Sides["send"];
}

/**
 * The connections live now. A transport opens one for the scope it lives
 * in (the door's socket, one per socket it lets in: Matter's window's, one
 * per document, the desk's, and each paired device's page's), and it leaves as that scope
 * closes. A push goes to every connection here or to one through its own
 * `push`, as the table marks it. The person is looking at Matter while some
 * connection here has their focus, whichever said it: the desk for Matter's
 * window, a page for itself.
 */
export class Connections extends Context.Service<
  Connections,
  {
    /** A connection of `opened`'s, live for the scope this runs in. */
    readonly open: (
      opened: Opened,
      sides: Sides,
    ) => Effect.Effect<Connection["Service"], never, Scope.Scope>;
    /** One of the table's pushes to everyone, to every connection live now. */
    readonly everyone: <P extends EveryonePush>(path: P, ...args: Heard<P>) => void;
    /** Matter's window's connection, the last it opened, while one is live:
     * what only a window can answer is asked of it. */
    readonly window: () => Connection["Service"] | undefined;
    /** The desk's connection, while one is live: what only a desktop can do
     * is asked of it. */
    readonly desk: () => Connection["Service"] | undefined;
    /** The person is looking at Matter: some connection has their focus. */
    readonly focused: () => boolean;
    /** Runs `change`, a presence as its client said it (the desk's, for
     * Matter's window): a connection it gives the person's focus is heard on
     * `cameToLook`, once. */
    readonly said: (change: Effect.Effect<void>) => Effect.Effect<void>;
    /** Each time the person came to look at Matter where they weren't, for
     * its one reader. */
    readonly cameToLook: Stream.Stream<void>;
  }
>()("@matter/Connections") {
  static readonly layer = Layer.effect(
    Connections,
    Effect.gen(function* () {
      const live = yield* Ref.make<readonly Live[]>([]);
      const now = () => Ref.getUnsafe(live);
      const focusedNow = () =>
        now().flatMap(({ connection }) => (connection.presence().focused ? [connection] : []));
      // One presence at a time, so none is missed between another's before and after.
      const saying = yield* Semaphore.make(1);
      // One per focus gained: the person's pace bounds it.
      const looks = yield* Queue.unbounded<void>();
      const open = (opened: Opened, sides: Sides) =>
        Effect.acquireRelease(
          Effect.tap(Connection.make(opened, sides), (connection) =>
            Ref.update(live, (all) => [...all, { connection, send: sides.send }]),
          ),
          (connection) =>
            Ref.update(live, (all) => all.filter((each) => each.connection !== connection)),
        );
      const last = (kind: "window" | "desk") =>
        now().findLast(({ connection }) => connection.kind === kind)?.connection;
      return Connections.of({
        open,
        everyone: (path, ...args) => {
          for (const { send } of now()) send(path, args);
        },
        window: () => last("window"),
        desk: () => last("desk"),
        focused: () => focusedNow().length > 0,
        said: (change) =>
          saying.withPermit(
            Effect.gen(function* () {
              const before = focusedNow();
              yield* change;
              if (focusedNow().some((each) => !before.includes(each)))
                yield* Queue.offer(looks, undefined);
            }),
          ),
        cameToLook: Stream.fromQueue(looks),
      });
    }),
  );
}
