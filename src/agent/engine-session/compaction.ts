import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { loggedAccount } from "../engine-failures.ts";
import { failure, type SessionError } from "./failures.ts";
import type { Link } from "./link.ts";

import type { SessionState } from "./state.ts";

interface Port
  extends Pick<
    SessionState,
    "live" | "view" | "title" | "scope" | "gate" | "lane" | "updateSession"
  > {
  readonly busy: Effect.Effect<boolean>;
  open: Effect.Effect<void, SessionError>;
  drain(): Effect.Effect<void, SessionError>;
  takeUp(): Effect.Effect<boolean, SessionError>;
  log(text: string): void;
}
export const makeSessionCompaction = Effect.fn("SessionCompaction.make")(function* (port: Port) {
  /** New chat from a summary: the fork's session compacts before it takes any
   * message, then goes on to what waits; one that couldn't stays held, its
   * connection failed and saying so, until a reconnect tries again. */
  const summarizeFirst = Effect.fn("SessionCompaction.summarizeFirst")(function* (link: Link) {
    yield* Effect.gen(function* () {
      const compacted = yield* port.lane(
        Effect.gen(function* () {
          const live = yield* port.live;
          if (live?.link !== link) return yield* Effect.interrupt;
          return yield* live.session.compact.pipe(Effect.forkIn(link.scope));
        }),
      );
      yield* Fiber.join(compacted);
      // Compacted, the fork is a session of its own to take up again.
      yield* port.lane(
        Effect.gen(function* () {
          const live = yield* port.live;
          if (live?.link !== link) return yield* Effect.interrupt;
          yield* port.updateSession((file) => ({
            ...file,
            origin: { kind: "resume", session: live.id },
            seen: file.seen ?? null,
          }));
          live.resumable = true;
          yield* port.gate(live, () => ({ state: "ready" }));
        }),
      );
      yield* port.drain().pipe(
        Effect.catchCause((cause) => Effect.logWarning(cause)),
        Effect.forkIn(port.scope),
      );
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          const live = yield* port.live;
          if (live?.link !== link) return;
          port.log(`a fork didn't compact first: ${loggedAccount(error)}`);
          yield* port.gate(live, () => ({
            state: "failed",
            problem: {
              code: "FORK_NOT_SUMMARIZED",
              message: `${port.title} couldn't summarize the conversation it forked`,
              guidance: "Restart the agent to try again.",
            },
          }));
        }),
      ),
    );
  });
  /** Compacts the conversation's context now, between turns, waking an
   * engine at rest; the compaction line reports how it went. */
  const compact = Effect.fn("SessionCompaction.compact")(function* () {
    yield* port.open;
    // Begun in the lane, but not waited for there: its events go through it.
    const compacted = yield* port.lane(
      Effect.gen(function* () {
        const live = yield* port.live;
        if (!live || (yield* port.view).connection.state !== "ready")
          return yield* failure("AGENT_NOT_READY", "The agent isn't connected.", {
            guidance: "Compact once it is.",
          });
        if (yield* port.busy)
          return yield* failure("AGENT_BUSY", "The context can be compacted between turns.", {
            guidance: "Wait for the turn to end, then compact.",
          });
        if (!(yield* port.takeUp()))
          return yield* failure("TRANSCRIPT_WRITE_FAILED", "The change couldn't be saved yet.", {
            guidance: "Try again once the conversation can be written.",
          });
        // The scoped fiber starts in the lane; join happens outside it so events can settle.
        return yield* live.session.compact.pipe(Effect.forkIn(live.link.scope));
      }),
    );
    yield* Fiber.join(compacted);
  });
  return { summarizeFirst, compact };
});
