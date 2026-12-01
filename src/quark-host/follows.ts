// A quark run's states with an input (a member with `state`), as their
// readers hold them: one per member and input, opened by its handler at the
// first reader and let go as the last leaves or the run ends. Effect's
// `RcMap` counts the readers and owns each one's scope; the quark's process
// serves a window's `Watch` from it, and `startQuark` a test's `follow`.

import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Hash from "effect/Hash";
import * as RcMap from "effect/RcMap";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { type CodedFailure, matterFailure } from "../sdk/coded-error.ts";
import { inputKey } from "../sdk/input-key.ts";
import { QUARK_LIMITS } from "../sdk/limits.ts";
import type { Failure } from "./rpc.ts";
import { NOT_RUNNING } from "./settled.ts";

/** What a follow's opening or its work fails with: the quark's own coded
 * failure, as the SDK declares a handler's, or Matter's refusal. */
export type FollowFailure = CodedFailure | Failure;

/** What a handler answers for one input (`Followed`), its work running with
 * the run's context `R`. */
export interface Opened<R = never> {
  readonly state: unknown;
  readonly work?: Effect.Effect<unknown, CodedFailure, R>;
}

/** A follow as its readers hold it: its state, and its end, which fails
 * with why its work failed or with the run's end, a defect as a defect. */
export interface Reading {
  readonly state: unknown;
  readonly ended: Effect.Effect<never, FollowFailure>;
}

/** A run that owns as many follows as it may, those being let go included. */
class FollowsFull extends matterFailure<FollowsFull>()("FOLLOW_LIMIT", {
  message: `The quark already has ${QUARK_LIMITS.follows} live data reads open, its limit.`,
  guidance: "Close a window or a view that reads one, then try again.",
  agentGuidance: `Close a window or a view that reads one, then try again.\nIt has ${QUARK_LIMITS.follows} states with an input open, its most`,
}) {}
const FOLLOWS_FULL = new FollowsFull();

/** An opening that runs past a call's deadline. */
class OpeningTimedOut extends matterFailure<OpeningTimedOut>()("QUARK_TIMEOUT", {
  message: `It didn't open within ${QUARK_LIMITS.callMs / 1000} s`,
  guidance: "Read it again.",
}) {}
const OPENING_TIMED_OUT = new OpeningTimedOut();

/** A reader that waited a call's time for its input's last reader to let
 * it go: that release still holds the input and its place, and the reader
 * stops waiting. */
class ReleaseTimedOut extends matterFailure<ReleaseTimedOut>()("QUARK_TIMEOUT", {
  message: `The quark didn't finish closing a live data read within ${QUARK_LIMITS.callMs / 1000} seconds.`,
  guidance: "Turn the quark off and on again.",
  agentGuidance: `Start the quark again: what its last reader began hasn't let go.\nIt was still being let go after ${QUARK_LIMITS.callMs / 1000} s`,
}) {}
const RELEASE_TIMED_OUT = new ReleaseTimedOut();

/** A follow's key in the run's `RcMap`: equal by `id` (`followKey`), with
 * how it opens, of which its first reader's is the one used. */
class FollowKey<R> implements Equal.Equal {
  constructor(
    readonly id: string,
    readonly start: () => Effect.Effect<Opened<R>, FollowFailure, R | Scope.Scope>,
  ) {}
  [Equal.symbol](that: Equal.Equal): boolean {
    return that instanceof FollowKey && that.id === this.id;
  }
  [Hash.symbol](): number {
    return Hash.string(this.id);
  }
}

/** One lane per key, made when the first use waits on it and dropped when
 * the last leaves, so the map holds only keys in use; a follow holds its
 * input's lane for its scope. Unlike makeLanes, it holds the permit through
 * the last release finalizer, rather than for one operation. */
const keyedLanes = Effect.gen(function* () {
  const lanes = yield* Ref.make(
    new Map<string, { readonly lane: Semaphore.Semaphore; readonly users: number }>(),
  );
  const join = (key: string) =>
    Ref.modify(lanes, (held) => {
      const entry = held.get(key) ?? { lane: Semaphore.makeUnsafe(1), users: 0 };
      return [entry.lane, new Map(held).set(key, { lane: entry.lane, users: entry.users + 1 })];
    });
  const leave = (key: string) =>
    Ref.update(lanes, (held) => {
      const next = new Map(held);
      const entry = held.get(key);
      if (!entry || entry.users <= 1) next.delete(key);
      else next.set(key, { lane: entry.lane, users: entry.users - 1 });
      return next;
    });
  return { join, leave };
});

/**
 * The follows of one run, whose scope is `run` and whose handlers run with
 * `context` (the run's, which has no `Call`). `read` holds one reader of the
 * follow `key` for as long as the scope it runs in, and fails as its opening
 * fails: the first opens it with `start`, and a reader that leaves while it
 * opens interrupts it; the last lets it go, and hears how its release ended,
 * a cleanup that died as a defect. The run's end lets go every follow still
 * read, and hears each.
 *
 * One owner for each input: opening takes its input's lane, and a follow
 * holds that, and one of the run's 64 places, from its opening until its
 * release has finished, both given back by its scope's last finalizer. So a
 * reader that comes while one is being let go opens it anew once it has, or
 * fails QUARK_TIMEOUT after a call's 30 s, leaving that release holding
 * both; and the run's end waits for every one.
 */
export const runFollows = <R>(run: Scope.Scope, context: Context.Context<R>) =>
  Effect.gen(function* () {
    const lanes = yield* keyedLanes;
    const room = yield* Semaphore.make(QUARK_LIMITS.follows);
    // Last as the run ends, after the map has let go what it holds: those
    // being let go by their last reader have finished when every place is
    // free. Each one's release ends with whoever let it go.
    yield* Scope.addFinalizer(
      run,
      Effect.andThen(room.take(QUARK_LIMITS.follows), room.release(QUARK_LIMITS.follows)),
    );

    /** Opens `key` in `scope`, its own: its end fails as its work fails,
     * and as the run ends, for whoever still reads it. What dies as its
     * opening or its work is stopped, which no reader hears, goes to `keep`. */
    const open = (
      key: FollowKey<R>,
      scope: Scope.Scope,
      keep: (stopped: Cause.Cause<unknown>) => void,
    ) =>
      Effect.gen(function* () {
        const ended = yield* Deferred.make<never, FollowFailure>();
        yield* Scope.addFinalizer(scope, Deferred.fail(ended, NOT_RUNNING));
        const { state, work } = yield* Effect.suspend(key.start).pipe(
          // Inside the deadline: stopped by it, or by its last reader leaving.
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)) keep(exit.cause);
            }),
          ),
          Effect.timeoutOrElse({
            duration: Duration.millis(QUARK_LIMITS.callMs),
            orElse: () => Effect.fail(OPENING_TIMED_OUT),
          }),
        );
        // Work that ends leaves its value shown. Its own stop is nothing but
        // the interruption of its scope's end, which no reader is left to
        // hear; anything else that ends it, an interruption from within, or a
        // failure or a defect with or without one, its readers hear, and
        // leave, and the last lets it go.
        if (work)
          yield* work.pipe(
            // What dies as it is stopped goes to whoever let it go; what
            // dies while it is read, its readers hear.
            Effect.onExit((exit) =>
              Effect.sync(() => {
                if (
                  Exit.isFailure(exit) &&
                  scope.state._tag === "Closed" &&
                  Cause.hasInterrupts(exit.cause)
                )
                  keep(exit.cause);
              }),
            ),
            Effect.catchCause((cause) =>
              scope.state._tag === "Closed" && Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : Deferred.failCause(ended, cause),
            ),
            Effect.forkIn(scope),
          );
        return { state, ended: Deferred.await(ended) } satisfies Reading;
      }).pipe(Effect.provideService(Scope.Scope, scope), Effect.provideContext(context));

    const lookup = (key: FollowKey<R>) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const scope = yield* Scope.Scope;
          const lane = yield* lanes.join(key.id);
          let laneHeld = false;
          let placeHeld = false;
          /** What died as its opening or its work was stopped. */
          let died: Cause.Cause<never> | undefined;
          const keep = (stopped: Cause.Cause<unknown>) => {
            const dies = stopped.reasons.filter(Cause.isDieReason);
            if (dies.length === 0) return;
            const more = Cause.fromReasons(dies) as Cause.Cause<never>;
            died = died ? Cause.combine(died, more) : more;
          };
          // Its scope's first finalizer, so its last: the input and its
          // place are free once everything it acquired has been let go.
          // Before RcMap's interrupt of this fiber too, so after it, which
          // waits for the opening to end: `RcMap.get` forks this lookup and
          // runs it at once, and nothing before this line waits. A cleanup
          // that died as the opening or the work was stopped is then a defect
          // to whoever let it go, as every other cleanup's is.
          yield* Scope.addFinalizer(
            scope,
            Effect.suspend(() =>
              Effect.all([
                placeHeld ? room.release(1) : Effect.void,
                laneHeld ? lane.release(1) : Effect.void,
                lanes.leave(key.id),
              ]).pipe(Effect.andThen(died ? Effect.failCause(died) : Effect.void)),
            ),
          );
          // Its last reader's release may still hold the input: waited for
          // a call's time at most, as the opening is.
          yield* restore(
            lane.take(1).pipe(
              Effect.timeoutOrElse({
                duration: Duration.millis(QUARK_LIMITS.callMs),
                orElse: () => Effect.fail(RELEASE_TIMED_OUT),
              }),
            ),
          );
          laneHeld = true;
          placeHeld = yield* room.takeIfAvailable(1);
          if (!placeHeld) return yield* Effect.fail(FOLLOWS_FULL);
          return yield* restore(open(key, scope, keep));
        }),
      );
    const follows = yield* RcMap.make({ lookup }).pipe(Effect.provideService(Scope.Scope, run));

    const read = (
      key: string,
      start: () => Effect.Effect<Opened<R>, FollowFailure, R | Scope.Scope>,
    ): Effect.Effect<Reading, FollowFailure, Scope.Scope> =>
      RcMap.get(follows, new FollowKey(key, start));
    return { read };
  });

/** A follow's key: its member and its input's (`inputKey`). */
export const followKey = (service: string, member: string, input: unknown) =>
  `${service}\0${member}\0${inputKey(input)}`;
