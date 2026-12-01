// Owns a conversation's engine choice: between turns, latest pick wins, and
// each pick is saved before it is used.
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import type { AgentChoice } from "../sdk/agent-state.ts";
import { isCodedFailure } from "../sdk/coded-error.ts";
import { type Problem, problemOf } from "../sdk/errors.ts";
import { type EngineId, engineSpec } from "./engines.ts";
import type { PickOutcome } from "./protocol.ts";
import { SelectionEnded, SelectionNotSaved, SelectionRefused } from "./service-failures.ts";

type PendingSelection = { engine: EngineId; state: "saving" | "pending" | "applying" };
type Selection = PendingSelection | { engine: EngineId; state: "failed"; problem: Problem };
interface Deps<S, A> {
  current(): Effect.Effect<EngineId | undefined>;
  running(): Effect.Effect<boolean>;
  save?(engine: EngineId): Effect.Effect<void, S>;
  apply(engine: EngineId): Effect.Effect<void, A>;
  changed(): void;
  /** A pick that held the next turn is let go of, the engine staying as it
   * was: what waits may go now. */
  released?(): Effect.Effect<void>;
}

export function engineSelection<S, A>(deps: Deps<S, A>) {
  const state = Ref.makeUnsafe<Selection | "closed" | undefined>(undefined);
  const changes = Semaphore.makeUnsafe(1);
  const applying = Ref.makeUnsafe<Fiber.Fiber<unknown, unknown> | undefined>(undefined);
  const selected = () => state.ref.current;
  const set = (value: Selection | "closed" | undefined) => {
    state.ref.current = value;
  };
  /** A pick that didn't hold, as the person reads it: Matter's own coded
   * failure in its words, anything else in one line, what was thrown the
   * report. */
  const refused = (
    pick: Selection,
    code: "AGENT_ENGINE_NOT_SAVED" | "AGENT_ENGINE_REFUSED",
    error: unknown,
  ) => {
    const { message, report } = problemOf(error);
    const coded = isCodedFailure(error);
    const said = coded ? report : message;
    const Failure = code === "AGENT_ENGINE_NOT_SAVED" ? SelectionNotSaved : SelectionRefused;
    const failure = new Failure({
      words: coded ? message : `Couldn't switch to ${engineSpec(pick.engine).title}`,
      ...(said ? { report: said } : {}),
      cause: error,
    });
    if (selected() === pick) {
      set({ engine: pick.engine, state: "failed", problem: problemOf(failure) });
      deps.changed();
    }
    return failure;
  };
  const apply = Effect.fn("EngineSelection.apply")(function* (pick: PendingSelection) {
    if (selected() === "closed") return yield* Effect.interrupt;
    pick.state = "applying";
    deps.changed();
    const fiber = yield* Effect.fiber;
    yield* Ref.set(applying, fiber);
    yield* Effect.suspend(() =>
      selected() === "closed" ? Effect.interrupt : deps.apply(pick.engine),
    ).pipe(
      Effect.mapError((error) => refused(pick, "AGENT_ENGINE_REFUSED", error)),
      // Applying may wait for the owner's installation lane. Close interrupts
      // that wait without joining it. Keep the move on its calling fiber: it
      // can close the session scope that owns that fiber.
      Effect.interruptible,
      Effect.ensuring(Ref.set(applying, undefined)),
    );
    if (selected() === pick) set(undefined);
    deps.changed();
  });
  return {
    get switching(): EngineId | undefined {
      const pick = selected();
      return pick && pick !== "closed" && pick.state === "applying" ? pick.engine : undefined;
    },
    get choice(): AgentChoice | undefined {
      const pick = selected();
      if (!pick || pick === "closed") return undefined;
      const value = pick.engine;
      if (pick.state === "failed") return { state: "failed", value, problem: pick.problem };
      return pick.state === "pending"
        ? { state: "pending", value, when: "turn" }
        : { state: "applying", value };
    },
    /** Saves and applies `engine`, answering where it went: `applied` once
     * the conversation is on it, `queued` when a running turn holds the move
     * until its end, `superseded` when a later pick replaced it first. */
    choose: Effect.fn("EngineSelection.choose")(function* (engine: EngineId) {
      if (selected() === "closed") return yield* new SelectionEnded({});
      const pick: PendingSelection = { engine, state: "saving" };
      set(pick);
      deps.changed();
      return yield* changes
        .withPermit(
          Effect.gen(function* (): Effect.fn.Return<
            PickOutcome,
            SelectionRefused | SelectionNotSaved | S | A
          > {
            yield* (deps.save?.(engine) ?? Effect.void).pipe(
              Effect.mapError((error) => refused(pick, "AGENT_ENGINE_NOT_SAVED", error)),
            );
            if (selected() !== pick) return "superseded";
            const current = yield* deps.current();
            if (selected() !== pick) return "superseded";
            if (current === engine) {
              set(undefined);
              deps.changed();
              if (deps.released) yield* deps.released();
              return "applied";
            }
            pick.state = "pending";
            deps.changed();
            if (yield* deps.running()) return "queued";
            yield* apply(pick);
            return "applied";
          }),
        )
        .pipe(Effect.uninterruptible);
    }),
    beforeTurn: Effect.fn("EngineSelection.beforeTurn")(function* (engine: EngineId) {
      const pick = selected();
      if (pick && pick !== "closed" && pick.state === "applying" && pick.engine === engine)
        return true;
      yield* changes
        .withPermit(
          Effect.gen(function* () {
            const pick = selected();
            if (pick && pick !== "closed" && pick.state === "pending") yield* apply(pick);
          }).pipe(Effect.uninterruptible),
        )
        // A session being left may be waiting for this selection's lock.
        // Closing it must interrupt that wait; only an acquired change is atomic.
        .pipe(Effect.catch(() => Effect.void));
      return selected() === undefined && (yield* deps.current()) === engine;
    }),
    /** Mark closed immediately; never join work that may need the caller's lane. */
    close: Effect.fn("EngineSelection.close")(function* () {
      set("closed");
      const fiber = yield* Ref.get(applying);
      // Fiber.interrupt waits for completion, which may need the caller's lane.
      fiber?.interruptUnsafe();
    }),
    /** Drain saved choices only outside the installation lane and scope closure. */
    drain: Effect.fn("EngineSelection.drain")(() =>
      changes.withPermit(Effect.void).pipe(Effect.uninterruptible),
    ),
  };
}
