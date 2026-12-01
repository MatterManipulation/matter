import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import {
  GenerateBusy,
  type GenerateFailure,
  GenerateLimited,
  GenerateTimedOut,
  GenerateUnavailable,
  GenerateUnreadable,
} from "../sdk/failures.ts";
import type { AgentPreferences } from "../sdk/preferences-schema.ts";
import { QUICK_ANSWER_LIMITS, type QuickAnswerRequest } from "../sdk/quick-answer.ts";
import { stackOf } from "./agent-context.ts";
import { type EngineDriver, type StartFailure, usedFor } from "./drivers/engine.ts";
import { loggedAccount } from "./engine-failures.ts";
import { type EngineId, engineSpec } from "./engines.ts";

/** An engine starts in a folder: this one holds nothing and goes with the answer. */
const emptyFolder = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "matter-quick-answer-"))),
  (folder) => Effect.promise(() => rm(folder, { recursive: true, force: true })),
);

/** What Matter's log says of one answer: who was asked last, and why each
 * one asked couldn't, where the person reads only a reason. */
interface Told {
  readonly by: string;
  readonly whys: readonly string[];
  readonly report?: string;
}

interface Deps<P, D> {
  preferences: Effect.Effect<AgentPreferences, P>;
  defaultEngine: Effect.Effect<EngineId | undefined, P>;
  driver: (engine: EngineId, installation: string) => Effect.Effect<EngineDriver, D>;
  log: (text: string, report?: string) => void;
}

/** One quick answer from the engine the person chose for them, else the one
 * Matter's agent runs on, with the chosen fallback after an unavailable or
 * limited first try. */
const answer = <P, D>(
  deps: Deps<P, D>,
  installation: string,
  request: QuickAnswerRequest,
  told: Ref.Ref<Told>,
  unclocked: Pausable["unclocked"],
) => {
  /** No agent could answer: the person reads the reason's words, the log why. */
  const unavailable = (
    reason: GenerateUnavailable["reason"],
    why: string,
    report?: string,
  ): Effect.Effect<never, GenerateUnavailable> =>
    Ref.update(told, ({ by, whys }) => ({
      by,
      whys: [...whys, why],
      ...(report === undefined ? {} : { report }),
    })).pipe(Effect.andThen(Effect.fail(new GenerateUnavailable({ reason }))));
  const refused = (
    title: string,
    error: StartFailure,
  ): Effect.Effect<never, GenerateUnavailable | GenerateUnreadable> =>
    error._tag === "ENGINE_UNREADABLE"
      ? Ref.update(told, (said) => ({ ...said, report: loggedAccount(error) })).pipe(
          Effect.andThen(Effect.fail(new GenerateUnreadable())),
        )
      : error._tag === "ENGINE_SIGNED_OUT"
        ? unavailable("signed-out", `${title} is signed out`)
        : // What the engine said is the log's: its own words, where it gave any.
          unavailable("failed", `${title} couldn't answer: ${error._tag}`, loggedAccount(error));
  /** One engine's answer on `chosen`, or on what Automatic means there: its
   * own small-model alias, else its default model, which its driver runs at
   * its lowest effort. Automatic never leaves what the person chose. */
  const on = Effect.fn("QuickAnswers.on")(function* (engine: EngineId, chosen?: string) {
    const { title, quickModel } = engineSpec(engine);
    const model = chosen ?? quickModel;
    yield* Ref.update(told, (said) => ({
      ...said,
      by: `${title} · ${model ?? "its default model"}`,
    }));
    const driver = yield* deps
      .driver(engine, installation)
      .pipe(
        Effect.catch((error) => unavailable("failed", `${title} couldn't start`, stackOf(error))),
      );
    const identity = yield* driver.identity.pipe(
      Effect.catch((error) =>
        unavailable("failed", `${title} didn't say who is signed in`, loggedAccount(error)),
      ),
    );
    if (!identity.signedIn) return yield* unavailable("signed-out", `${title} is signed out`);
    // A quick answer uses the engine: what it needs before its first use
    // downloads with the answer's clock stopped.
    if (driver.firstUse)
      yield* unclocked(driver.firstUse.prepare(usedFor("quick-answer"))).pipe(
        Effect.catch((error) => refused(title, error)),
      );
    const result = yield* Effect.scoped(
      Effect.gen(function* () {
        const folder = yield* emptyFolder;
        return yield* driver.generate({
          ...request,
          folder,
          ...(model === undefined ? {} : { model }),
        });
      }),
    ).pipe(Effect.catch((error) => refused(title, error)));
    if (result.kind === "limit")
      return yield* new GenerateLimited(
        result.resetsAt === undefined ? {} : { resetsAt: result.resetsAt },
      );
    if (result.kind === "json") return result.value;
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
      result.text,
    ).pipe(Effect.mapError(() => new GenerateUnreadable()));
  });
  return Effect.gen(function* () {
    const { quickAnswers: chosen } = yield* deps.preferences.pipe(
      Effect.catch((error) =>
        unavailable("failed", "Matter's preferences can't be read", stackOf(error)),
      ),
    );
    const engine =
      chosen?.engine ??
      (yield* deps.defaultEngine.pipe(
        Effect.catch((error) =>
          unavailable("failed", "the agent chosen in Matter can't be read", stackOf(error)),
        ),
      ));
    if (!engine) return yield* unavailable("signed-out", "no agent is chosen yet");
    const fallback = chosen?.fallback;
    const first = on(engine, chosen?.model);
    if (!fallback) return yield* first;
    return yield* first.pipe(
      Effect.catchTag(["GENERATE_UNAVAILABLE", "GENERATE_LIMITED"], () =>
        on(fallback.engine, fallback.model),
      ),
    );
  });
};

/** A deadline of `ms` that stops while work it is told of runs
 * (`unclocked`): `expired` ends once that long has run outside it. */
const pausable = Effect.fnUntraced(function* (ms: number) {
  const began = yield* Clock.currentTimeMillis;
  const state = yield* Ref.make<{
    readonly paused: number;
    readonly since?: number;
    readonly resumed?: Deferred.Deferred<void>;
  }>({ paused: 0 });
  const unclocked = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.gen(function* () {
        const resumed = yield* Deferred.make<void>();
        const since = yield* Clock.currentTimeMillis;
        yield* Ref.update(state, ({ paused }) => ({ paused, since, resumed }));
        return resumed;
      }),
      () => work,
      (resumed) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          yield* Ref.update(state, ({ paused, since }) => ({
            paused: paused + now - (since ?? now),
          }));
          yield* Deferred.succeed(resumed, undefined);
        }),
    );
  const expired = Effect.gen(function* () {
    for (;;) {
      const { paused, resumed } = yield* Ref.get(state);
      if (resumed) {
        yield* Deferred.await(resumed);
        continue;
      }
      const left = began + ms + paused - (yield* Clock.currentTimeMillis);
      if (left <= 0) return;
      yield* Effect.sleep(left);
    }
  });
  return { unclocked, expired };
});
type Pausable = Effect.Success<ReturnType<typeof pausable>>;

export const makeQuickAnswers = <P, D>(deps: Deps<P, D>) => {
  // Unlike makeLanes, admission refuses work beyond this installation's queue cap.
  const lanes = new Map<string, { count: number; lane: Semaphore.Semaphore }>();
  /** One answer at a time for an installation, three more waiting, no fifth. */
  const inLane = <A, E>(installation: string, work: Effect.Effect<A, E>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const waiting = lanes.get(installation) ?? { count: 0, lane: Semaphore.makeUnsafe(1) };
        if (waiting.count >= QUICK_ANSWER_LIMITS.waiting + 1) return undefined;
        waiting.count++;
        lanes.set(installation, waiting);
        return waiting;
      }),
      (waiting): Effect.Effect<A, E | GenerateBusy> =>
        waiting === undefined ? Effect.fail(new GenerateBusy()) : waiting.lane.withPermit(work),
      (waiting) =>
        Effect.sync(() => {
          if (waiting && --waiting.count === 0) lanes.delete(installation);
        }),
    );
  /** The answer within its 90 seconds, a cold engine's start included, but
   * not what an engine downloads before its first use, which runs with the
   * clock stopped; and one line of Matter's log saying who gave it, or why
   * nobody did, and how long it took. */
  const timed = Effect.fn("QuickAnswers.timed")(function* (
    installation: string,
    title: string,
    request: QuickAnswerRequest,
  ) {
    const began = yield* Clock.currentTimeMillis;
    const told = yield* Ref.make<Told>({ by: "no agent", whys: [] });
    const logged = Effect.fnUntraced(function* (exit: Exit.Exit<unknown, GenerateFailure>) {
      const seconds = ((yield* Clock.currentTimeMillis) - began) / 1000;
      const { by, whys, report } = yield* Ref.get(told);
      const outcome = Exit.match(exit, {
        onSuccess: () => "answered",
        onFailure: (cause) =>
          Option.match(Cause.findErrorOption(cause), {
            onSome: (failure) => failure.code,
            onNone: () => (Cause.hasInterruptsOnly(cause) ? "interrupted" : "failed unexpectedly"),
          }),
      });
      deps.log(
        `${title} asked for a quick answer (${request.purpose.replace(/[\r\n\u2028\u2029]/g, " ")}): ${by}, ${outcome}${whys.length ? ` (${whys.join("; ")})` : ""} in ${seconds} s`,
        report,
      );
    });
    const deadline = yield* pausable(QUICK_ANSWER_LIMITS.seconds * 1000);
    return yield* Effect.raceFirst(
      answer(deps, installation, request, told, deadline.unclocked),
      deadline.expired.pipe(Effect.andThen(Effect.fail(new GenerateTimedOut()))),
    ).pipe(Effect.onExit(logged));
  });
  return Effect.fn("QuickAnswers.run")(
    (installation: string, title: string, request: QuickAnswerRequest) =>
      inLane(installation, timed(installation, title, request)),
  );
};
