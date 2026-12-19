// Updates of the programs the person runs in their terminal.
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberHandle from "effect/FiberHandle";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { type CodedFailure, matterFailure } from "../sdk/coded-error.ts";
import { failureAccount } from "../sdk/errors.ts";
import type { SetupFailure } from "./engine.ts";
import { type EngineProgram, programView } from "./engine-program.ts";
import { compareVersions, ENGINE_IDS, ENGINES, type EngineId } from "./engines.ts";
import type { AgentRequest } from "./protocol.ts";
import type { EngineRelease, UpdateView } from "./view.ts";

interface UpdateDeps {
  release(engine: EngineId): EngineRelease | undefined;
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
    extraEnv?: Readonly<Record<string, string>>,
  ): Effect.Effect<{ code: number | null; last?: string }, CodedFailure, Scope.Scope>;
  /** The view changed. */
  changed(): void;
  /** A line for Matter's log. */
  log(text: string): void;
}

/** What the row showed of the program the person pressed Update for. */
type Seen = Extract<AgentRequest, { type: "update-engine" }>["program"];

class UpdateRefused extends matterFailure<UpdateRefused>()("ENGINE_UPDATE_FAILED", {
  fields: { words: Schema.String },
  unsent: ["words"],
  message: ({ words }) => words,
}) {}

/**
 * Each engine's update, owned apart from the engine: an update replaces the
 * program the engine was built on, which builds the engine anew
 * (`ensureEngine`), so it can't live in that engine's scope. It runs on what
 * the person saw in the row, or not at all. It holds the engine's one setup
 * step (`admitted`): no sign-in or download of it starts while it runs, nor it
 * while one of them does. Cancel or the agent's end ends it with all it
 * started. A failure stays until the person retries or Matter finds
 * another program (`forget`).
 */
export const makeUpdates = Effect.fn("EngineUpdates.make")(function* (deps: UpdateDeps) {
  const views = yield* Ref.make(new Map<EngineId, UpdateView>());
  const handles = new Map<EngineId, FiberHandle.FiberHandle<void, UpdateRefused>>();
  for (const engine of ENGINE_IDS)
    handles.set(engine, yield* FiberHandle.make<void, UpdateRefused>());
  // Serialize shared package managers on this computer even across multiple callers.
  const managerLanes = {
    npm: yield* Semaphore.make(1),
    brew: yield* Semaphore.make(1),
  };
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
      const runInLane = Effect.gen(function* () {
        const title = ENGINES[engine].title;
        const program = yield* deps.program(engine);
        const shown = programView(engine, program, { unread: false });
        const release = deps.release(engine);
        if (
          program.by !== "person" ||
          shown.by !== "person" ||
          shown.path !== seen.path ||
          shown.version !== seen.version ||
          program.update?.by !== seen.by ||
          release?.by !== seen.by ||
          release.latest !== seen.latest ||
          compareVersions(program.version, release.latest) >= 0
        ) {
          yield* lookAgain(engine);
          return yield* new UpdateRefused({
            words: `${title} or its update changed. Check again.`,
          });
        }
        const command = program.update;
        // npm takes a version. Native updaters and brew choose their current
        // release, so verify what will actually run before reporting success.
        const args =
          command.by === "npm"
            ? [...command.args.slice(0, -1), `${command.args.at(-1)}@${release.latest}`]
            : command.args;
        // Prevent Homebrew from upgrading unrelated dependents outside the review.
        const extraEnv =
          command.by === "brew" ? { HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK: "1" } : undefined;
        const ended = yield* Effect.scoped(
          deps.run(
            command.path,
            args,
            (line) => show(engine, { state: "running", line }),
            extraEnv,
          ),
        );
        return { title, path: program.path, ended };
      });
      // Revalidate after acquiring the shared manager lane so an installation
      // upgraded while queued is never downgraded.
      const { title, path, ended } = yield* seen.by === "npm" || seen.by === "brew"
        ? managerLanes[seen.by].withPermit(runInLane)
        : runInLane;
      const after = yield* lookAgain(engine);
      if (
        ended.code === 0 &&
        after?.by === "person" &&
        after.path === path &&
        compareVersions(after.version, seen.latest) >= 0
      )
        return;
      yield* said(
        engine,
        `its update ended (${ended.code ?? "stopped"})${ended.last ? `: ${ended.last}` : ""}`,
      );
      return yield* new UpdateRefused({
        words:
          ended.code === 0
            ? `Matter couldn't verify ${title} ${seen.latest} after updating. Check again.`
            : (ended.last ?? `${title} couldn't update.`),
      });
    }).pipe(
      Effect.mapError((error) =>
        error instanceof UpdateRefused ? error : new UpdateRefused({ words: error.message }),
      ),
      Effect.onExit((exit) => {
        if (Exit.isSuccess(exit)) return show(engine, undefined);
        if (Cause.hasInterruptsOnly(exit.cause))
          return lookAgain(engine).pipe(Effect.andThen(show(engine, undefined)));
        const error = Cause.squash(exit.cause);
        return show(engine, {
          state: "failed",
          ...(error instanceof UpdateRefused ? { line: error.message } : {}),
        });
      }),
      Effect.ensuring(leave(engine)),
    );
  return {
    /** What `engine`'s row says of its update, while it runs or since it failed. */
    view: (engine: EngineId): UpdateView | undefined => Ref.getUnsafe(views).get(engine),

    /** True while an update, sign-in, or install holds `engine`. */
    busy: (engine: EngineId): boolean => held.has(engine),

    /** A batch may restart this computer only after the actual command
     * has ended and Matter has checked which version it now runs. */
    update: Effect.fn("EngineUpdates.update")(function* (engine: EngineId, seen: Seen) {
      if (!claim(engine))
        return yield* new UpdateRefused({
          words: `${ENGINES[engine].title} is busy. Try again when it's ready.`,
        });
      yield* show(engine, { state: "running" });
      const fiber = yield* FiberHandle.run(handleOf(engine), work(engine, seen));
      const exit = yield* Fiber.await(fiber);
      if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause))
        return yield* new UpdateRefused({
          words: `${ENGINES[engine].title}'s update was cancelled.`,
        });
      return yield* exit;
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
    }),

    /** Matter found another program for `engine`: what a failure said of the
     * last one goes. One that runs carries on. */
    forget: (engine: EngineId) =>
      Ref.getUnsafe(views).get(engine)?.state === "failed" ? show(engine, undefined) : Effect.void,
  };
});

export type EngineUpdates = Effect.Success<ReturnType<typeof makeUpdates>>;
