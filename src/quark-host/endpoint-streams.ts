// What the endpoint tells a session unasked: that the tools it lists moved,
// on the one stream MCP's HTTP transport gives a session (`GET /mcp`).
import type { ServerResponse } from "node:http";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as SubscriptionRef from "effect/SubscriptionRef";
import type { MatterState } from "../sdk/contracts.ts";
import { listMoves } from "./quark-tools.ts";

/** Streams open at most: past it, the one opened longest ago ends, and its
 * client opens it again when it next wants one. */
const STREAMS_AT_MOST = 256;

/** MCP's notification that a server's tools moved, as one server-sent event. */
const LIST_CHANGED = `event: message\ndata: ${JSON.stringify({
  jsonrpc: "2.0",
  method: "notifications/tools/list_changed",
})}\n\n`;

/** One open stream: its fiber, and for an outside client its session's ID. */
interface Open {
  readonly fiber: Fiber.Fiber<void>;
  readonly session: string | undefined;
}

/**
 * The sessions' streams, for the routes' `scope`: each hears
 * `notifications/tools/list_changed` when what tools/list would answer moved
 * (`listMoves`), from one comparison of the host's state shared by every
 * stream, so a quark started again on the same tools makes no session list
 * again and lose its prompt cache. One stream a session: a second for the
 * same key ends the first. Every stream ends with its client, its session,
 * or the routes.
 */
export const makeToolStreams = (
  state: SubscriptionRef.SubscriptionRef<MatterState>,
  scope: Scope.Scope,
) =>
  Effect.gen(function* () {
    // Each stream needs only that the list moved since it last heard, never how often.
    const moved = yield* PubSub.sliding<void>(1);
    yield* listMoves(state).pipe(
      Stream.runForEach(() => PubSub.publish(moved, undefined)),
      Effect.forkIn(scope),
    );
    const open = yield* Ref.make<ReadonlyMap<string, Open>>(new Map());

    /** Tells `response` each move from now on, while `holds` says its caller
     * still holds its token. */
    const told = (response: ServerResponse, holds: Effect.Effect<boolean>) =>
      Effect.gen(function* () {
        const heard = yield* PubSub.subscribe(moved);
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        });
        response.flushHeaders();
        // A client that stopped reading has its stream ended rather than
        // Matter holding what it doesn't read: it opens another as it connects.
        yield* Stream.fromSubscription(heard).pipe(
          Stream.mapEffect(() => holds),
          Stream.takeWhile((held) => held),
          Stream.map(() => response.write(LIST_CHANGED)),
          Stream.takeWhile((taken) => taken),
          Stream.runDrain,
        );
      }).pipe(Effect.scoped, Effect.ensuring(Effect.sync(() => response.end())));

    /** Ends `streams`, each where it is. */
    const end = (streams: readonly Open[]) =>
      Effect.forEach(streams, ({ fiber }) => Fiber.interrupt(fiber), { discard: true });

    return {
      /** Serves `key`'s stream on `response` until its client leaves; an
       * outside client's names its `session`. */
      serve: (
        response: ServerResponse,
        key: string,
        session: string | undefined,
        holds: Effect.Effect<boolean>,
      ) =>
        Effect.gen(function* () {
          const fiber = yield* Effect.forkIn(told(response, holds), scope);
          yield* end(
            yield* Ref.modify(open, (now): [Open[], ReadonlyMap<string, Open>] => {
              const next = new Map(now);
              const ended = [next.get(key)];
              next.delete(key);
              next.set(key, { fiber, session });
              const oldest = next.size > STREAMS_AT_MOST ? next.keys().next().value : undefined;
              if (oldest !== undefined) {
                ended.push(next.get(oldest));
                next.delete(oldest);
              }
              return [ended.filter((each) => each !== undefined), next];
            }),
          );
          yield* Fiber.join(fiber).pipe(
            Effect.onInterrupt(() => Fiber.interrupt(fiber)),
            Effect.ensuring(
              Ref.update(open, (now) => {
                if (now.get(key)?.fiber !== fiber) return now;
                const left = new Map(now);
                left.delete(key);
                return left;
              }),
            ),
          );
        }),
      /** The outside client of `session` left, or Matter forgot it. */
      ended: (session: string) =>
        Effect.flatMap(
          Ref.modify(open, (now): [Open[], ReadonlyMap<string, Open>] => {
            const left = new Map(now);
            const ended: Open[] = [];
            for (const [key, stream] of now)
              if (stream.session === session) {
                ended.push(stream);
                left.delete(key);
              }
            return [ended, left];
          }),
          end,
        ),
    };
  });
