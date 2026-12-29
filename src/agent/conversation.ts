import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { carryMode, saveChoice } from "../home/agent-sessions.ts";
import { type ConversationFiles, openJournal, saveEngine } from "../home/conversation-files.ts";
import { inHomeFiles } from "../home/home-files.ts";
import type { Transcript } from "../home/transcript.ts";
// biome-ignore lint/correctness/noUnusedImports: the kit's declarations name makeConversation's failures by it (`tests/kit-declarations.ts`)
import type { CodedFailure } from "../sdk/coded-error.ts";
import type { CutOffKind } from "../sdk/cut-off.ts";
import type { ConversationError } from "./conversation-failures.ts";
import { ConversationClosed, ConversationNeedsEngine } from "./conversation-failures.ts";
import { engineSelection } from "./engine-selection.ts";
import type { EngineSession } from "./engine-session.ts";
import { type EngineId, engineSpec } from "./engines.ts";

/** What a conversation runs on, and moves between engines. */
export type Movable = Pick<
  EngineSession,
  "view" | "load" | "leave" | "close" | "release" | "continueCutOff"
>;
export interface ConversationDeps<S> {
  files: ConversationFiles;
  /** Made before leaving the previous engine; loaded only after it leaves. */
  make(
    engine: EngineId,
    journal: Transcript,
    scope: Scope.Scope,
  ): Effect.Effect<S, ConversationError>;
  changed(): void;
  apply(engine: EngineId): Effect.Effect<void, ConversationError>;
}

/** One journal and engine choice, shared by Matter's and quarks' conversations.
 * The scope owns automatic continuation and ends it with the conversation. */
export const makeConversation = Effect.fn("Conversation.make")(function* <S extends Movable>(
  deps: ConversationDeps<S>,
) {
  const inHome = yield* inHomeFiles;
  const scope = yield* Effect.scope;
  const current = yield* Ref.make<S | undefined>(undefined);
  const opened = yield* Ref.make<Transcript | undefined>(undefined);
  const closed = yield* Ref.make(false);
  /** The move on its way: what acts on the conversation waits for it (`live`). */
  const moving = yield* Ref.make<Deferred.Deferred<void> | undefined>(undefined);
  const moves = yield* Semaphore.make(1);
  const spawn = <A, E>(work: Effect.Effect<A, E>) =>
    work.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Conversation background work failed", cause)),
      Effect.forkIn(scope, { startImmediately: true }),
      Effect.asVoid,
    );
  const live = Effect.fn("Conversation.live")(function* () {
    while (true) {
      const pending = yield* Ref.get(moving);
      if (pending) yield* Deferred.await(pending);
      if (pending === (yield* Ref.get(moving))) return yield* Ref.get(current);
    }
  });
  const chosen = Effect.fn("Conversation.chosen")(function* () {
    const session = yield* live();
    if (!session) return yield* new ConversationNeedsEngine({});
    return session;
  });
  const selection = engineSelection({
    current: () =>
      Ref.get(current).pipe(
        Effect.flatMap((session) =>
          session ? Effect.map(session.view, (view) => view.engine) : Effect.succeed(undefined),
        ),
      ),
    running: () =>
      Ref.get(current).pipe(
        Effect.flatMap((session) =>
          session ? Effect.map(session.view, (view) => view.running) : Effect.succeed(false),
        ),
      ),
    save: (engine) =>
      Effect.gen(function* () {
        const session = yield* Ref.get(current);
        const left = session ? (yield* session.view).engine : undefined;
        if (left === engine) return;
        // Persist the choice with its mode before applying it: quitting cannot grant more access.
        if (left) yield* inHome(carryMode(deps.files, left, engine));
        yield* inHome(saveEngine(deps.files, engine));
      }),
    apply: deps.apply,
    changed: deps.changed,
    released: () =>
      spawn(
        Effect.suspend(() => {
          const session = current.ref.current;
          return session ? session.release() : Effect.void;
        }),
      ),
  });
  const move = Effect.fn("Conversation.move")(function* (engine: EngineId) {
    const done = yield* Deferred.make<void>();
    yield* Ref.set(moving, done);
    return yield* moves
      .withPermit(
        Effect.gen(function* () {
          const left = yield* Ref.get(current);
          const previous = left ? yield* left.view : undefined;
          if (previous?.engine === engine) return;
          const ended = () => new ConversationClosed({ engine: engineSpec(engine).title });
          if (yield* Ref.get(closed)) return yield* ended();
          let journal = yield* Ref.get(opened);
          if (!journal) {
            journal = yield* inHome(openJournal(deps.files));
            yield* Ref.set(opened, journal);
          }
          // Made before the one left closes, so a failure leaves that one as it
          // was; loaded after, so it reads the queue as that one left it.
          const next = yield* deps.make(engine, journal, scope);
          if (left) yield* left.leave();
          // Carried once the one left can change nothing more, and before the
          // next first reads its file, in `load`: a mode the person restricted
          // there while the next was being made is the one the next opens in.
          if (previous) yield* inHome(carryMode(deps.files, previous.engine, engine));
          yield* next.load();
          // A close meanwhile closes the session it was moving to as well.
          if (yield* Ref.get(closed)) {
            yield* next.close("The agent closed as it moved");
            return yield* ended();
          }
          yield* Ref.set(current, next);
          // Only its first engine since Matter started carries on a cut-off turn.
          if (!left) yield* spawn(next.continueCutOff());
        }),
      )
      .pipe(Effect.ensuring(Deferred.succeed(done, undefined)));
  });
  const close = Effect.fn("Conversation.close")(function* (reason: string, cutOff?: CutOffKind) {
    if (yield* Ref.get(closed)) return;
    yield* Ref.set(closed, true);
    // Closing the selection interrupts a pick waiting for the installation lane.
    yield* selection.close();
    const session = yield* Ref.get(current);
    if (session) yield* session.close(reason, cutOff);
  });
  yield* Effect.addFinalizer(() =>
    close("The conversation ended").pipe(
      Effect.catchCause((cause) => Effect.logWarning("Closing the conversation failed", cause)),
    ),
  );
  return {
    files: deps.files,
    /** A choice saved for the session on `engine`, for when it next connects
     * there, as a move to it with a model carries one. */
    keepChoice: (engine: EngineId, option: string, value: string) =>
      inHome(saveChoice(deps.files, engine, option, value)),
    background: spawn,
    current: Ref.get(current),
    get session() {
      return current.ref.current;
    },
    selection,
    live,
    chosen,
    move,
    close,
  };
});

export type Conversation<S extends Movable> = Effect.Success<
  ReturnType<typeof makeConversation<S>>
>;
