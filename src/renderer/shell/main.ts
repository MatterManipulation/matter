import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Stream from "effect/Stream";
import { toast } from "sonner";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import { isIpcFailure } from "../../sdk/ipc-failure.ts";

/** A request to main as an effect: its answer, or why main refused it, in the
 * words main gave. A rejection that isn't main's refusal is a bug. `signal`
 * aborts as the effect is interrupted. */
export const asked = <A>(request: (signal: AbortSignal) => Promise<A>): Effect.Effect<A, Problem> =>
  Effect.promise(request).pipe(
    Effect.catchDefect((cause) =>
      isIpcFailure(cause) ? Effect.fail(problemOf(cause)) : Effect.die(cause),
    ),
  );

/** What a bug in a request reads as to the person, as main words its own:
 * its cause goes to the page's log. */
const unexpected = (cause: Cause.Cause<unknown>): Problem => {
  console.error("A request to Matter failed unexpectedly:", Cause.pretty(cause));
  return { message: "Matter couldn't do that" };
};

/** A request whose bug is a failure like main's own, so nothing past it has
 * a second kind of failure to forget. The log gets all that went wrong: a
 * refusal beside the bug too. */
export const told = <A>(request: Effect.Effect<A, Problem>): Effect.Effect<A, Problem> =>
  Effect.catchCause(request, (cause) =>
    Cause.hasDies(cause) ? Effect.fail(unexpected(cause)) : Effect.failCause(cause),
  );

/** A request run to its end, as its value, or why not. */
export const settledWith = <A>(
  request: Effect.Effect<A, Problem>,
): Promise<A | { readonly problem: Problem }> =>
  Effect.runPromiseExit(told(request)).then((exit) =>
    Exit.isSuccess(exit)
      ? exit.value
      : { problem: Option.getOrUndefined(Cause.findErrorOption(exit.cause)) ?? UNANSWERED },
  );
const UNANSWERED: Problem = { message: "Matter didn't answer that" };

/** Runs a request where the person asked for it (an event handler), each run
 * with its own outcome: why it failed, or nothing once main did it or the
 * run was only interrupted. The run is the caller's and no component's, so
 * it ends when main answers, whatever window has closed meanwhile. */
export const settled = <A>(request: Effect.Effect<A, Problem>): Promise<Problem | undefined> =>
  Effect.runPromiseExit(told(request)).then((exit) =>
    Exit.isSuccess(exit) ? undefined : Option.getOrUndefined(Cause.findErrorOption(exit.cause)),
  );

/** Says a request's failure where the person is, in `line`'s words; the
 * request ends as it did. */
export const saying =
  (line: (problem: Problem) => string) =>
  <A>(request: Effect.Effect<A, Problem>): Effect.Effect<A, Problem> =>
    Effect.tapError(told(request), (problem) => Effect.sync(() => toast.error(line(problem))));

/**
 * A request the page makes of main for the person, made once for the page:
 * a function whose caller runs what it returns (`settled`). `make` holds
 * what its runs share, as the lane that orders them.
 */
export const request = <Args extends readonly unknown[], A>(
  make: (get: Atom.AtomContext) => (...args: Args) => Effect.Effect<A, Problem>,
): Atom.Atom<(...args: Args) => Effect.Effect<A, Problem>> => Atom.keepAlive(Atom.readable(make));

/** A channel of main's: what it holds now, and everything it sends after. */
export interface Pushes<T> {
  snapshot(): Promise<T>;
  subscribe(listener: (value: T) => void): () => void;
}

/** A computer the page holds no connection to says nothing. */
export const SILENT: Pushes<never> = {
  snapshot: () => new Promise(() => {}),
  subscribe: () => () => {},
};

/** What the page knows of a fact main holds: nothing until main answers; why
 * a read was refused, until a push brings the fact; else its latest value. */
export type Fact<T> = Atom.Atom<AsyncResult.AsyncResult<T, Problem>>;

/** Hears a channel from now on, for as long as the scope lives. */
const listening = <T>(channel: Pushes<T>, hear: (value: T) => void) =>
  Effect.acquireRelease(
    Effect.sync(() => channel.subscribe(hear)),
    (stop) => Effect.sync(stop),
  );

/** What main answers a channel's read: a read that broke for a reason main
 * didn't give reads as refused too, so a bug in one fact leaves that fact
 * without a value until main next pushes it, and every other one as it was. */
const read = <T>(channel: Pushes<T>) => Effect.result(told(asked(() => channel.snapshot())));

/**
 * What main says over a channel whose pushes are changes, in order: its
 * answer to the read, then every change it sent since the page began
 * listening. The page listens before it asks, so no change is lost between
 * the two, and one that came before the answer follows it: main sends every
 * change, so it is in the answer already or newer than it. A refused read
 * doesn't end the listening. No change is dropped: more than `waiting` of
 * them unread is a bug, which fails the stream.
 */
export const heard = <T>(
  channel: Pushes<T>,
  waiting: number,
): Stream.Stream<Result.Result<T, Problem>> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const sent = yield* Queue.bounded<T>(waiting);
      yield* listening(channel, (value) => {
        if (!Queue.offerUnsafe(sent, value))
          Queue.failCauseUnsafe(
            sent,
            Cause.die(new Error(`More than ${waiting} changes from main wait to be read`)),
          );
      });
      return Stream.concat(
        Stream.fromEffect(read(channel)),
        Stream.map(Stream.fromQueue(sent), Result.succeed),
      );
    }),
  );

/**
 * What main says of a fact each push carries whole: its answer to the read
 * or the first push, whichever comes first, then each push, the latest alone
 * waiting to be read. A push that comes before the answer is the answer's own
 * value or a newer one (the page listens before it asks, and main pushes
 * every change), so the answer is dropped: a slow read never holds back what
 * the page already heard.
 */
export const said = <T>(channel: Pushes<T>): Stream.Stream<Result.Result<T, Problem>> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const pushes = yield* Queue.sliding<T>(1);
      yield* listening(channel, (value) => void Queue.offerUnsafe(pushes, value));
      const first = yield* Effect.raceFirst(
        read(channel),
        Effect.map(Queue.take(pushes), Result.succeed),
      );
      return Stream.concat(
        Stream.succeed(first),
        Stream.map(Stream.fromQueue(pushes), Result.succeed),
      );
    }),
  );

/** The bug that ended one of the page's streams, once one has: the page
 * can't know what it missed, so its root shows Reload in place of everything
 * (`ShellAtoms`, `ShellBoundary`). A value and not a throw where the stream
 * is read: a reader already on screen isn't drawn again by a read that throws. */
export const brokenAtom = Atom.keepAlive(Atom.make<Cause.Cause<unknown> | undefined>(undefined));

/** The latest a stream has said, `silent` before its first, heard for as
 * long as the page lives: one subscription, whoever reads. The stream is one
 * that neither ends nor fails: a failure is a bug, kept as the page's
 * (`brokenAtom`), and its readers keep the last it said. */
export const latest = <A, S>(
  stream: (get: Atom.AtomContext) => Stream.Stream<A>,
  silent: S,
): Atom.Atom<A | S> =>
  Atom.keepAlive(
    Atom.map(
      Atom.make((get) =>
        Stream.catchCause(stream(get), (cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Stream.empty
            : Stream.drain(Stream.sync(() => get.registry.set(brokenAtom, cause))),
        ),
      ),
      (said): A | S => Option.getOrElse(AsyncResult.value(said), () => silent),
    ),
  );

/** A fact main holds and pushes, as one atom every reader shares. */
export const pushed = <T>(of: (get: Atom.AtomContext) => Pushes<T>): Fact<T> =>
  Atom.map(
    latest((get) => said(of(get)), undefined),
    (said): AsyncResult.AsyncResult<T, Problem> =>
      said === undefined
        ? AsyncResult.initial(true)
        : Result.match(said, {
            onSuccess: (value) => AsyncResult.success(value),
            onFailure: (problem) => AsyncResult.fail(problem),
          }),
  );

/** A fact's value, or `absent` while the page has none: before main's first
 * answer, and while a read stands refused. */
export const valueOr = <T, U>(fact: Fact<T>, absent: U): Atom.Atom<T | U> =>
  Atom.map(fact, (said) => (AsyncResult.isSuccess(said) ? said.value : absent));

/** Why a fact's read was refused, while it stands so. */
export const refusal = <T>(said: AsyncResult.AsyncResult<T, Problem>): Problem | undefined =>
  Option.getOrUndefined(AsyncResult.error(said));

/** A fact main delivered as the page opened, then pushes: never absent. */
export const started = <T>(
  of: (get: Atom.AtomContext) => {
    snapshot: T;
    subscribe(listener: (value: T) => void): () => void;
  },
): Atom.Atom<T> =>
  Atom.keepAlive(
    Atom.readable((get) => {
      const channel = of(get);
      get.addFinalizer(channel.subscribe((value) => get.setSelf(value)));
      return channel.snapshot;
    }),
  );
