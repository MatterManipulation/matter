// The person's own engine program, updated by its own update command when
// they press Update in Settings → Providers.
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import type { CodedFailure } from "../sdk/coded-error.ts";
import { failureAccount } from "../sdk/errors.ts";
import type { SetupFailure } from "./engine.ts";
import { type EngineProgram, programView } from "./engine-program.ts";
import { compareVersions, ENGINE_IDS, ENGINES, type EngineId } from "./engines.ts";
import type { UpdateView } from "./view.ts";

interface UpdateDeps {
  /** The engine's program as Matter finds it now. */
  program(engine: EngineId): Effect.Effect<EngineProgram, SetupFailure>;
  /** Matter looks for the engine's program again and builds the engine on
   * what it finds, which the next conversation starts. */
  lookAgain(engine: EngineId): Effect.Effect<EngineProgram, SetupFailure>;
  /** `path args` run to its end with nothing on its stdin (`commandToEnd`). */
  run(
    path: string,
    args: readonly string[],
    heard: (line: string) => Effect.Effect<void>,
  ): Effect.Effect<{ code: number | null; last?: string }, CodedFailure, Scope.Scope>;
  /** The view changed. */
  changed(): void;
  /** A line for Matter's log. */
  log(text: string): void;
}

/** What the row showed of the program the person pressed Update for. */
export interface Seen {
  readonly path: string;
  readonly version: string;
}

const older = (engine: EngineId, program: EngineProgram) =>
  program.by === "person" &&
  compareVersions(program.version, ENGINES[engine].program.triedWith) < 0;

/** The arguments Matter updates `program` with: the person's own, older than
 * this Matter was tried with, where its installer puts it (`ownUpdate`). */
const updateOf = (engine: EngineId, program: EngineProgram) =>
  program.by === "person" && older(engine, program) ? program.update : undefined;

/**
 * Each engine's update, owned apart from the engine: an update replaces the
 * program the engine was built on, which builds the engine anew
 * (`ensureEngine`), so it can't live in that engine's scope. It runs on what
 * the person saw in the row, or not at all. It holds the engine's one setup
 * step (`admitted`): no sign-in or download of it starts while it runs, nor it
 * while one of them does. Cancel or the agent's end ends it with all it
 * started. Nothing is retried by itself: one that failed, or left the program
 * older, says so until Matter finds another program (`forget`), and Update
 * isn't offered meanwhile.
 */
export const makeUpdates = Effect.fn("EngineUpdates.make")(function* (deps: UpdateDeps) {
  const scope = yield* Effect.scope;
  const views = yield* Ref.make(new Map<EngineId, UpdateView>());
  const handles = new Map<EngineId, FiberHandle.FiberHandle<void, never>>();
  for (const engine of ENGINE_IDS) handles.set(engine, yield* FiberHandle.make<void, never>());
  const handleOf = (engine: EngineId) => {
    const handle = handles.get(engine);
    if (!handle) throw new Error(`No update for ${engine}`);
    return handle;
  };
  /** Each engine whose update, sign-in or download runs: one at a time,
   * claimed before anything is read or started. */
  const held = new Set<EngineId>();
  const claim = (engine: EngineId) => !held.has(engine) && Boolean(held.add(engine));
  const leave = (engine: EngineId) => Effect.sync(() => void held.delete(engine));
  const show = (engine: EngineId, view: UpdateView | undefined) =>
    Ref.update(views, (all) => {
      const next = new Map(all);
      if (view) next.set(engine, view);
      else next.delete(engine);
      return next;
    }).pipe(Effect.andThen(Effect.sync(deps.changed)));
  const said = (engine: EngineId, text: string) =>
    Effect.sync(() => deps.log(`${ENGINES[engine].title}: ${text}`));
  /** Looks again, and says why where it couldn't: what is found then is what
   * the row says. */
  const lookAgain = (engine: EngineId) =>
    deps.lookAgain(engine).pipe(
      Effect.map((program): EngineProgram | undefined => program),
      Effect.catch((error) =>
        said(engine, `it wasn't looked for again: ${failureAccount(error)}`).pipe(
          Effect.as(undefined),
        ),
      ),
    );
  const work = (engine: EngineId, seen: Seen) =>
    Effect.gen(function* () {
      const program = yield* deps.program(engine);
      const shown = programView(engine, program, { unread: false });
      const args = updateOf(engine, program);
      // The program the row showed is no longer there, or not one Matter
      // updates: nothing runs, and the row shows what is.
      if (
        !args ||
        program.by !== "person" ||
        shown.by !== "person" ||
        shown.path !== seen.path ||
        shown.version !== seen.version
      ) {
        yield* lookAgain(engine);
        return yield* show(engine, undefined);
      }
      const ended = yield* Effect.scoped(
        deps.run(program.path, args, (line) => show(engine, { state: "running", line })),
      );
      // What it left is looked at whole: a Cancel now waits for it.
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const after = yield* lookAgain(engine);
          if (ended.code === 0 && after && !older(engine, after))
            return yield* show(engine, undefined);
          yield* said(
            engine,
            `its update ended (${ended.code ?? "stopped"})${ended.last ? `: ${ended.last}` : ""}`,
          );
          yield* show(engine, { state: "failed", ...(ended.last ? { line: ended.last } : {}) });
        }),
      );
    }).pipe(
      Effect.catch((error) =>
        said(engine, `its update didn't run: ${failureAccount(error)}`).pipe(
          Effect.andThen(show(engine, { state: "failed", line: error.message })),
        ),
      ),
    );
  return {
    /** What `engine`'s row says of its update, while it runs or since it failed. */
    view: (engine: EngineId): UpdateView | undefined => Ref.getUnsafe(views).get(engine),

    /** The person's Update of the program the row showed (`seen`): runs its
     * own update command, unless its update failed or another setup step of
     * the engine runs. Shown as running before anything is read. */
    update: Effect.fn("EngineUpdates.update")(function* (engine: EngineId, seen: Seen) {
      if (Ref.getUnsafe(views).has(engine) || !claim(engine)) return;
      yield* show(engine, { state: "running" });
      yield* FiberHandle.run(
        handleOf(engine),
        work(engine, seen).pipe(Effect.ensuring(leave(engine))),
      );
    }),

    /** `work`, an engine's sign-in or download, as its one setup step: not
     * at all while its update or another such step runs. */
    admitted: <A, E, R>(engine: EngineId, work: Effect.Effect<A, E, R>) =>
      Effect.suspend(() =>
        claim(engine)
          ? work.pipe(
              Effect.map((done): A | undefined => done),
              Effect.ensuring(leave(engine)),
            )
          : Effect.succeed(undefined),
      ),

    /** The person's Cancel: the command ends with all it started, and Matter
     * looks at what it left. */
    cancel: Effect.fn("EngineUpdates.cancel")(function* (engine: EngineId) {
      if (Ref.getUnsafe(views).get(engine)?.state !== "running") return;
      yield* FiberHandle.clear(handleOf(engine));
      yield* show(engine, undefined);
      yield* lookAgain(engine).pipe(Effect.forkIn(scope));
    }),

    /** Matter found another program for `engine`: what a failure said of the
     * last one goes. One that runs carries on. */
    forget: (engine: EngineId) =>
      Ref.getUnsafe(views).get(engine)?.state === "failed" ? show(engine, undefined) : Effect.void,
  };
});

export type EngineUpdates = Effect.Success<ReturnType<typeof makeUpdates>>;
