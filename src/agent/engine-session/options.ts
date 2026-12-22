import { randomUUID } from "node:crypto";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { SessionInvalid } from "../../home/agent-sessions.ts";
import type { StoredFailure } from "../../home/file.ts";
import type { Entry, MessageDraft } from "../../home/transcript.ts";
import { modelFirst, offers } from "../../sdk/agent-choices.ts";
import { type AgentChoice, DEFAULT_CHOICE, MODEL_OPTION } from "../../sdk/agent-state.ts";
import { isCodedFailure } from "../../sdk/coded-error.ts";
import type { EngineOption } from "../drivers/engine.ts";
import {
  engineAccount as failureAccount,
  loggedAccount,
  engineProblem as problemOf,
} from "../engine-failures.ts";
import type { SessionFile } from "../engine-session.ts";
import { type AgentAccess, allowsNoMore, engineSpec } from "../engines.ts";
import type { Turns } from "../turns.ts";
import type { OptionView, SessionView } from "../view.ts";
import type { Ending, Live } from "./connection.ts";
import { type SessionError, type SessionFailure, failure as sessionFailure } from "./failures.ts";
import { applied, choosing } from "./state.ts";

/** A choice the engine did not confirm: `reason` is what the report says. */
class ChoiceNotConfirmed extends Data.TaggedError("ChoiceNotConfirmed")<{
  readonly reason: string;
}> {}

export type ChoiceTarget = { kind: "mode" } | { kind: "option"; id: string };

import type { SessionState } from "./state.ts";

interface Port
  extends Pick<
    SessionState,
    | "deps"
    | "title"
    | "live"
    | "gate"
    | "closed"
    | "view"
    | "scope"
    | "lane"
    | "set"
    | "updateSession"
    | "chosenMode"
  > {
  readonly turns: Turns;
  answered<A, E extends SessionError>(
    live: Live,
    effect: Effect.Effect<A, E>,
  ): Effect.Effect<A, SessionError>;
  note(tone: "info" | "problem", text: string): Effect.Effect<void, SessionError>;
  open(): Effect.Effect<void, SessionError>;
  drain(): Effect.Effect<void, SessionError>;
  /** What a live start does next: compacts if it owes its summary, else starts what waits. */
  goOn(): Effect.Effect<void, SessionError>;
  didntStart(error: unknown): SessionFailure<"ENGINE_START_FAILED">;
  end(live: Live, ending: Ending): Effect.Effect<void, SessionError>;
  unsaved(what: string, error: unknown): Effect.Effect<void, SessionError>;
  latest(id: string): Effect.Effect<Entry | undefined>;
  hold(draft: MessageDraft): Effect.Effect<void, SessionError>;
  record(entry: Entry, durable: boolean): Effect.Effect<boolean, SessionError>;
}
/** A session's mode and options, as the person and its engine change them. */
export interface SessionOptions {
  readonly setMode: (mode: string) => Effect.Effect<void, SessionError>;
  /** A mode a card's option chooses: only one the conversation offers. */
  readonly chooseOffered: (mode: string) => Effect.Effect<void, SessionError>;
  readonly plan: (on: boolean) => Effect.Effect<void, SessionError>;
  readonly followAccess: () => Effect.Effect<void, SessionError>;
  readonly showMode: (live: Live) => Effect.Effect<void>;
  readonly reported: (live: Live, mode: string) => Effect.Effect<void, SessionError>;
  readonly applyChoices: (live: Live, saved: SessionFile) => Effect.Effect<void, SessionError>;
  readonly setOption: (id: string, value: string) => Effect.Effect<void, SessionError>;
  readonly setChoice: (
    target: ChoiceTarget,
    choice: AgentChoice | undefined,
  ) => Effect.Effect<void>;
  /** Saves the choices its switches offer, so they show before it connects. */
  readonly cacheAdvertised: () => Effect.Effect<void, SessionFailure<"AGENT_SWITCHES_NOT_SAVED">>;
  readonly applyPending: (live: Live) => Effect.Effect<void, SessionError>;
  readonly follow: (except?: string) => Effect.Effect<void, SessionError>;
  readonly advertised: (options: readonly EngineOption[]) => Effect.Effect<void, SessionError>;
  readonly setOptions: (options: readonly EngineOption[]) => Effect.Effect<void>;
  readonly implement: (id: string, access?: AgentAccess) => Effect.Effect<void, SessionError>;
}
const START_MODE_GUIDANCE =
  "Choose its permissions below, or another way for agents to work in Settings → Providers.";
export const makeSessionOptions = Effect.fn("SessionOptions.make")(function* (
  port: Port,
): Effect.fn.Return<SessionOptions> {
  /** Plans whose Implement is under way: a second press finds it taken. */
  const implementing = yield* Ref.make<ReadonlySet<string>>(new Set());
  const spawn = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.catchCause((cause) => Effect.logWarning(cause)),
      Effect.forkIn(port.scope),
    );
  /** The person's permission mode, applied at every connect: the engine
   * must accept it, or the session doesn't start. The driver resolving is the
   * engine's confirmation. */
  const applyMode = Effect.fn("SessionOptions.applyMode")(function* (live: Live, mode: string) {
    if ((yield* Ref.get(live.mode)) !== mode)
      yield* Effect.gen(function* () {
        yield* answered(live, live.session.setMode(mode));
        live.catalogue = yield* live.session.catalogue;
        yield* landed(live, mode);
      }).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            // An engine that ended, or never answered, didn't refuse: why it ended says it.
            if (live.link.ended) return yield* Effect.fail(error);
            return yield* Effect.fail(
              sessionFailure("MODE_REFUSED", `${port.title} didn't take that way of asking you`, {
                guidance: "Press Restart, among the agent's controls.",
                detail: { mode, report: failureAccount(error) },
                cause: error,
              }),
            );
          }),
        ),
      );
    yield* showMode(live);
  });
  const showMode = Effect.fn("SessionOptions.showMode")(function* (
    live: Live,
  ): Effect.fn.Return<void> {
    const current = yield* Ref.get(live.mode);
    yield* port.set({
      mode:
        current === undefined
          ? undefined
          : {
              current,
              values: live.modes.map((mode) => ({
                value: mode.id,
                name: mode.name,
                ...(mode.description ? { description: mode.description } : {}),
              })),
              ...choiceFields((yield* port.view).mode?.choice),
            },
    });
  });
  /** The engine says it changed mode within the session (its own plan mode,
   * a plan exit the person approved): one that allows no more than the
   * person's mode (`chosenMode`), or with none found its read-only mode, is
   * followed. One that allows more was never chosen: it is refused, never the
   * session's, and the session stops for a choice in the person's mode, so
   * nothing runs or is answered in it. When what the person chose can't be
   * read, nothing is followed and the session ends with why. */
  const reported = Effect.fn("SessionOptions.reported")(function* (live: Live, mode: string) {
    const saved = yield* port
      .updateSession((file) => file)
      .pipe(Effect.catch((failure) => unreadable(live, mode, failure).pipe(Effect.as(undefined))));
    if (!saved) return;
    const bound = port.chosenMode(saved) ?? engineSpec(port.deps.engine).readOnlyMode;
    if (!allowsNoMore(port.deps.engine, mode, bound)) {
      port.deps.log(`it moved itself to the mode ${mode}, past the person's ${bound}`);
      return yield* stopForMode(
        live,
        bound,
        `${port.title} moved itself to ask you less than you chose, so it stopped. Choose its permissions below to go on.`,
      );
    }
    yield* landed(live, mode);
    yield* showMode(live);
    yield* cacheAdvertised().pipe(Effect.catch((error) => port.unsaved("choices", error)));
  });
  /** What the person chose couldn't be read as the engine reported `mode`:
   * nothing is followed, and the session ends with why. */
  const unreadable = Effect.fn("SessionOptions.unreadable")(function* (
    live: Live,
    mode: string,
    failure: SessionError,
  ) {
    port.deps.log(
      `it reported the mode ${mode}; the person's couldn't be read: ${failureAccount(failure)}`,
    );
    yield* port.end(live, {
      how: "held",
      view: { state: "failed", problem: problemOf(failure) },
      reason: `${port.title} stopped: Matter couldn't read the permissions you chose`,
      note: `${port.title} stopped because Matter couldn't read the permissions you chose for this conversation. Press Restart, among the agent's controls, to try again.`,
    });
  });
  /** The engine is in `mode` now: one Matter applied, or a report it followed.
   * The one write of the engine's mode after it opened. */
  const landed = (live: Live, mode: string) => Ref.set(live.mode, mode);
  const setMode = Effect.fn("SessionOptions.setMode")(function* (
    mode: string,
  ): Effect.fn.Return<void, SessionError> {
    return yield* changeChoice({ kind: "mode" }, mode);
  });
  /** A mode a card's option chooses (`SessionAsks.answer`): only one the
   * conversation's own list offers, as its chip shows them, and nothing is
   * recorded otherwise, where the chip's own pick of one it no longer offers
   * is still saved as the person's. */
  const chooseOffered = Effect.fn("SessionOptions.chooseOffered")(function* (
    mode: string,
  ): Effect.fn.Return<void, SessionError> {
    const offered = (yield* port.view).mode?.values.some((entry) => entry.value === mode);
    if (!offered)
      return yield* Effect.fail(
        sessionFailure("AGENT_MODE_UNAVAILABLE", `${port.title} doesn't offer this choice.`, {
          guidance: "Choose another.",
        }),
      );
    return yield* setMode(mode);
  });
  /** The person's Plan switch: on, its engine's plan mode; off, the mode it
   * had before plan mode, as Implement leaves it (`beforePlan`). */
  const plan = Effect.fn("SessionOptions.plan")(function* (
    on: boolean,
  ): Effect.fn.Return<void, SessionError> {
    const { readOnlyMode } = engineSpec(port.deps.engine);
    return yield* setMode(
      on ? readOnlyMode : beforePlan(yield* port.updateSession((file) => file)),
    );
  });
  /** How agents work changed: a live session with no mode of its own goes to
   * it, as its next connect would, so a stricter one holds now. Nothing is
   * kept, so it goes on following. */
  const followAccess = Effect.fn("SessionOptions.followAccess")(function* (): Effect.fn.Return<
    void,
    SessionError
  > {
    const waitedOnMode = yield* port.lane(
      Effect.gen(function* () {
        const live = yield* port.live;
        const saved = yield* port.updateSession((file) => file);
        // A mode of its own isn't how agents work: it stays.
        if (saved.mode) return false;
        const start = port.chosenMode(saved);
        if (!start || (yield* port.closed)) return false;
        // Stopped for a start mode its engine refused, or failed to open in
        // one it can't work in (`MODE_REFUSED`): this one may do.
        if (!live) {
          const { connection } = yield* port.view;
          return (
            (connection.state === "needsChoice" && connection.option === "mode") ||
            (connection.state === "failed" && connection.problem.code === "MODE_REFUSED")
          );
        }
        if ((yield* port.live) !== live) return false;
        // In its engine's own plan, which isn't saved: a plan is left by its Implement.
        if ((yield* Ref.get(live.mode)) === engineSpec(port.deps.engine).readOnlyMode) return false;
        if ((yield* port.turns.running) && !engineSpec(port.deps.engine).liveChoices)
          yield* setChoice({ kind: "mode" }, { state: "pending", when: "turn", value: start });
        else yield* applyChoice(live, { kind: "mode" }, start, START_MODE_GUIDANCE);
        return false;
      }),
    );
    if (waitedOnMode) yield* port.open();
  });
  /** A saved choice absent from the engine’s offered values. */
  function notOffered() {
    return {
      code: "AGENT_OPTION_UNAVAILABLE",
      message: `${port.title} doesn't offer this choice.`,
      guidance: "Choose another.",
    };
  }
  /** Applies the saved choices, exactly as chosen, and with no saved mode
   * the start mode for how the person chose agents work. One the session no
   * longer offers, or won't keep, stops it at `needsChoice` until another is
   * picked: a start mode the engine refuses too, never swapped for another. */
  const applyChoices = Effect.fn("SessionOptions.applyChoices")(function* (
    live: Live,
    saved: SessionFile,
  ): Effect.fn.Return<void, SessionError> {
    yield* Effect.gen(function* () {
      const mode = port.chosenMode(saved);
      if (mode)
        yield* applyChoice(
          live,
          { kind: "mode" },
          mode,
          saved.mode ? undefined : START_MODE_GUIDANCE,
        );
      if (live.link.ended)
        return yield* Effect.fail(port.didntStart(new Error("It ended as it started")));
      // The model first: what else it offers is its own.
      const before = (yield* port.view).options;
      let modelChanged = false;
      for (const [id, value] of modelFirst(saved.choices)) {
        const option = (yield* port.view).options.find((entry) => entry.id === id);
        if (!(option && offers(option.values, value)) && modelChanged) {
          yield* backToDefault(id, value, before);
          continue;
        }
        if (!(option && offers(option.values, value))) {
          port.deps.log(`the saved choice ${id} = ${value} isn't offered`);
          const problem = notOffered();
          yield* port.set({
            options: [
              ...(yield* port.view).options.filter((entry) => entry.id !== id),
              {
                ...(option ?? { id, name: id, current: "", values: [] }),
                choice: { state: "failed", value, problem },
              },
            ],
          });
          return yield* port.gate(live, choosing(id, value));
        }
        if (option.current === value) {
          yield* setChoice({ kind: "option", id }, undefined);
          continue;
        }
        yield* applyChoice(live, { kind: "option", id }, value);
        if (id === MODEL_OPTION) modelChanged = true;
      }
      if (live.link.ended)
        return yield* Effect.fail(port.didntStart(new Error("It ended as it started")));
      yield* port.gate(live, applied);
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          if (!isCodedFailure(error) || (yield* port.view).connection.state !== "needsChoice")
            return yield* Effect.fail(error);
        }),
      ),
    );
  });
  const setOption = Effect.fn("SessionOptions.setOption")(function* (
    id: string,
    value: string,
  ): Effect.fn.Return<void, SessionError> {
    return yield* changeChoice({ kind: "option", id }, value);
  });
  const changeChoice = Effect.fn("SessionOptions.changeChoice")(function* (
    target: ChoiceTarget,
    value: string,
  ) {
    // Keep the advertised choice the caller reviewed while earlier writes finish.
    const offeredOption =
      target.kind === "option"
        ? (yield* port.view).options.find((entry) => entry.id === target.id)
        : undefined;
    const option = target.kind === "mode" ? (yield* port.view).mode : offeredOption;
    return yield* port.lane(
      Effect.gen(function* () {
        return yield* choose(target, value, option, offeredOption);
      }),
    );
  });
  /** A choice the person made on what the switches showed them (`option`), in the lane. */
  const choose = Effect.fn("SessionOptions.choose")(function* (
    target: ChoiceTarget,
    value: string,
    option: OptionView | SessionView["mode"],
    offeredOption: OptionView | undefined,
  ) {
    if (yield* port.closed)
      return yield* Effect.fail(sessionFailure("AGENT_ENDED", "This agent is closed."));
    const offered = option ? offers(option.values, value) : false;
    const unavailable = Effect.fn("SessionOptions.unavailable")(function* () {
      const failure = sessionFailure(
        target.kind === "mode" ? "AGENT_MODE_UNAVAILABLE" : "AGENT_OPTION_UNAVAILABLE",
        `${port.title} doesn't offer this choice.`,
        { guidance: "Choose another." },
      );
      yield* setChoice(target, { state: "failed", value, problem: problemOf(failure) });
      // With no switch to show it on, the conversation says so.
      if (!option) yield* port.note("problem", `${failure.message} ${failure.guidance}`);
      return failure;
    });
    // An option it doesn't offer changes nothing.
    if (!offered && target.kind === "option") return yield* Effect.fail(yield* unavailable());
    if (offeredOption && !(yield* port.view).options.some((entry) => entry.id === offeredOption.id))
      yield* port.set({
        options: [...(yield* port.view).options, { ...offeredOption, values: [] }],
      });
    yield* setChoice(target, { state: "applying", value });
    yield* port
      .updateSession((file) =>
        target.kind === "mode"
          ? modeChosen(file, value, engineSpec(port.deps.engine).readOnlyMode)
          : { ...file, choices: { ...file.choices, [target.id]: value } },
      )
      .pipe(Effect.catch((error) => notSaved(target, value, choiceNotSaved(error))));
    // A mode is how much the agent may do: one it doesn't offer is still the
    // person's latest choice, saved so a reconnect stops again, and nothing
    // goes on in the one before until another is picked.
    if (!offered) {
      const failure = yield* unavailable();
      yield* stopForMode(yield* port.live, value);
      return yield* Effect.fail(failure);
    }
    const live = yield* port.live;
    if (
      !live ||
      (yield* port.view).connection.state === "connecting" ||
      ((yield* port.turns.running) && !engineSpec(port.deps.engine).liveChoices)
    ) {
      yield* setChoice(target, {
        state: "pending",
        when: live && (yield* port.view).connection.state !== "connecting" ? "turn" : "connection",
        value,
      });
      // The choice its engine ended to wait for connects it again.
      const waited = (yield* port.view).connection;
      if (
        !live &&
        waited.state === "needsChoice" &&
        waited.option === (target.kind === "mode" ? "mode" : target.id)
      )
        yield* spawn(port.open());
      return;
    }
    yield* applyPicked(live, target, value);
    // A start held for this choice goes on: compacting first if it owes its summary.
    const held = (yield* port.view).connection.state === "needsChoice";
    if (held) yield* applyChoices(live, yield* port.updateSession((file) => file));
    else if (target.kind === "option") yield* follow(target.id);
    yield* spawn(held ? port.goOn() : port.drain());
  });
  /** The person's pick, on the engine: a model takes each other choice it
   * doesn't offer back to its default (`afterModel`), whether it applies at
   * once or waited for its turn to end (`applyPending`). */
  const applyPicked = Effect.fn("SessionOptions.applyPicked")(function* (
    live: Live,
    target: ChoiceTarget,
    value: string,
  ) {
    const before = (yield* port.view).options;
    yield* applyChoice(live, target, value);
    if (target.kind === "option" && target.id === MODEL_OPTION) yield* afterModel(live, before);
  });
  /** The person changed the model: each other saved choice it doesn't offer
   * goes back to its default, on the engine too where the option is still
   * there, and the conversation says so. Only a model change does this; a
   * choice the engine stops offering otherwise waits for a pick. */
  const afterModel = Effect.fn("SessionOptions.afterModel")(function* (
    live: Live,
    before: readonly OptionView[],
  ) {
    const saved = yield* port.updateSession((file) => file);
    for (const [id, value] of Object.entries(saved.choices)) {
      const option = (yield* port.view).options.find((entry) => entry.id === id);
      if (id === MODEL_OPTION || (option && offers(option.values, value))) continue;
      yield* backToDefault(id, value, before);
      if (option && option.current !== DEFAULT_CHOICE)
        yield* applyChoice(live, { kind: "option", id }, DEFAULT_CHOICE);
    }
  });
  /** Forgets the saved choice `id` the model doesn't offer, as it read on
   * the switches `before` the model changed, and says so. */
  const backToDefault = Effect.fn("SessionOptions.backToDefault")(function* (
    id: string,
    value: string,
    before: readonly OptionView[],
  ) {
    yield* port.updateSession((file) => {
      if (file.choices[id] !== value) return file;
      const { [id]: _gone, ...choices } = file.choices;
      return { ...file, choices };
    });
    yield* setChoice({ kind: "option", id }, undefined);
    const was = before.find((entry) => entry.id === id);
    const model = (yield* port.view).options.find((entry) => entry.id === MODEL_OPTION);
    const modelName = model?.values.find((entry) => entry.value === model.current)?.name;
    const valueName = was?.values.find((entry) => entry.value === value)?.name ?? value;
    yield* port.note(
      "info",
      `${was?.name ?? id} is back to its default: ${modelName ?? "this model"} doesn't offer ${valueName}.`,
    );
  });
  /** A mode the session doesn't offer or won't take stops it until the
   * person picks another: its engine ends, so nothing goes on in the mode
   * before, neither a turn running nor one the engine would begin itself,
   * and their pick connects it again. */
  const stopForMode = (live: Live | undefined, value: string, note?: string) =>
    live
      ? port.end(live, {
          how: "held",
          view: { state: "needsChoice", option: "mode", saved: value },
          reason: `${port.title} needs you to choose when it asks you`,
          ...(note ? { note } : {}),
        })
      : Effect.void;
  const setChoice = Effect.fn("SessionOptions.setChoice")(function* (
    target: ChoiceTarget,
    choice: AgentChoice | undefined,
  ): Effect.fn.Return<void> {
    const withChoice = <
      T extends {
        choice?: AgentChoice;
      },
    >(
      option: T,
    ) => {
      const { choice: _choice, ...rest } = option;
      return { ...rest, ...choiceFields(choice) };
    };
    if (target.kind === "mode") {
      const mode = (yield* port.view).mode;
      if (mode) yield* port.set({ mode: withChoice(mode) });
    } else
      yield* port.set({
        options: (yield* port.view).options.map((option) =>
          option.id === target.id ? withChoice(option) : option,
        ),
      });
  });
  /** `guidance` says what to do when the engine refuses it. */
  const applyChoice = Effect.fn("SessionOptions.applyChoice")(function* (
    live: Live,
    target: ChoiceTarget,
    value: string,
    guidance = "Choose another.",
  ) {
    yield* setChoice(target, { state: "applying", value });
    yield* Effect.gen(function* () {
      if (target.kind === "mode") yield* applyMode(live, value);
      else if ((yield* applyOption(live, target.id, value)) !== value)
        return yield* Effect.fail(
          new ChoiceNotConfirmed({ reason: "The engine kept another value." }),
        );
      if ((yield* port.live) !== live)
        return yield* Effect.fail(
          new ChoiceNotConfirmed({ reason: "The connection ended before confirming the choice." }),
        );
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          const report = error instanceof ChoiceNotConfirmed ? error.reason : failureAccount(error);
          // An engine that ended refused nothing: its end is what the person hears.
          if (live.link.ended) {
            const problem = {
              code: "ENGINE_ENDED" as const,
              message: `${port.title} stopped before taking this choice.`,
              guidance: "Choose it again once it's back.",
              report,
            };
            yield* setChoice(target, { state: "failed", value, problem });
            // A choice it never answered ended it from here: nothing else says so.
            yield* port.end(live, { how: "ended", report });
            return yield* Effect.fail(
              sessionFailure(problem.code, problem.message, {
                guidance: problem.guidance,
                detail: { report },
                cause: error,
              }),
            );
          }
          port.deps.log(
            `it didn't accept ${value}: ${error instanceof ChoiceNotConfirmed ? report : loggedAccount(error)}`,
          );
          const problem = {
            code:
              target.kind === "mode"
                ? ("MODE_REFUSED" as const)
                : ("AGENT_OPTION_REFUSED" as const),
            message: `${port.title} didn't accept this choice.`,
            guidance,
            report,
          };
          yield* setChoice(target, { state: "failed", value, problem });
          yield* port.gate(live, choosing(target.kind === "mode" ? "mode" : target.id, value));
          if (target.kind === "mode") yield* stopForMode(live, value);
          return yield* Effect.fail(
            sessionFailure(problem.code, problem.message, {
              guidance: problem.guidance,
              detail: { report },
              cause: error,
            }),
          );
        }),
      ),
    );
    if (target.kind === "option" && value === DEFAULT_CHOICE)
      yield* port
        .updateSession((file) => {
          const { [target.id]: _default, ...choices } = file.choices;
          return { ...file, choices };
        })
        .pipe(Effect.catch((error) => notSaved(target, value, choiceNotSaved(error))));
    yield* cacheAdvertised().pipe(Effect.catch((failure) => notSaved(target, value, failure)));
    yield* setChoice(target, undefined);
  });
  /** A choice whose session file wasn't written, as the person reads it: a
   * value that doesn't fit says so itself, and a file that couldn't be
   * written is one line, with what the write said in its report. */
  const choiceNotSaved = (error: StoredFailure) =>
    error instanceof SessionInvalid
      ? error
      : sessionFailure("AGENT_CHOICE_NOT_SAVED", "Matter couldn't save this choice.", {
          detail: { report: failureAccount(error) },
          cause: error,
        });
  /** The choice stays on its switch as failed, why in the log, and its caller fails with it. */
  const notSaved = <E>(target: ChoiceTarget, value: string, failure: E) =>
    Effect.sync(() => port.deps.log(`a choice wasn't saved: ${failureAccount(failure)}`)).pipe(
      Effect.andThen(setChoice(target, { state: "failed", value, problem: problemOf(failure) })),
      Effect.andThen(Effect.fail(failure)),
    );
  const cacheAdvertised = Effect.fn("SessionOptions.cacheAdvertised")(function* () {
    const view = yield* port.view;
    const advertised = {
      options: view.options.map(({ choice: _choice, ...option }) => option),
      ...(view.mode ? { mode: { current: view.mode.current, values: view.mode.values } } : {}),
    };
    yield* port
      .updateSession((file) =>
        JSON.stringify(file.advertised) === JSON.stringify(advertised)
          ? file
          : { ...file, advertised },
      )
      .pipe(
        Effect.mapError((error) =>
          sessionFailure("AGENT_SWITCHES_NOT_SAVED", "Matter couldn't save the choices offered", {
            detail: { report: failureAccount(error) },
            cause: error,
          }),
        ),
      );
  });
  const applyPending = Effect.fn("SessionOptions.applyPending")(function* (
    live: Live,
  ): Effect.fn.Return<void, SessionError> {
    const mode = (yield* port.view).mode?.choice;
    if (mode?.state === "pending") yield* applyChoice(live, { kind: "mode" }, mode.value);
    if (live.link.ended) return;
    // Each read as it is now: a model applied first may have let one go.
    for (const { id } of (yield* port.view).options) {
      const choice = (yield* port.view).options.find((option) => option.id === id)?.choice;
      if (choice?.state === "pending")
        yield* applyPicked(live, { kind: "option", id }, choice.value);
    }
  });
  /** The engine changed its options itself, or with one the person set
   * (`except`): the switches follow, as they do for an approval the person
   * gave, and so does each saved choice it still offers, so the next connect
   * doesn't bring back a value nobody picked now. A saved choice it no
   * longer offers at all (another model, other thinking levels) waits for a
   * pick, unless the person's model change took it (`afterModel`). */
  const follow = Effect.fn("SessionOptions.follow")(function* (
    except?: string,
  ): Effect.fn.Return<void, SessionError> {
    // Read inside the change, so a choice saved meanwhile is the one compared.
    let followed: OptionView[] = [];
    let gone:
      | {
          option: string;
          saved: string;
        }
      | undefined;
    const view = yield* port.view;
    yield* Effect.gen(function* () {
      yield* port.updateSession((file) => {
        followed = [];
        gone = undefined;
        const choices = { ...file.choices };
        for (const [id, value] of Object.entries(file.choices)) {
          const option = view.options.find((entry) => entry.id === id);
          if (id === except || !option || option.choice || option.current === value) continue;
          if (!offers(option.values, value)) {
            gone ??= { option: id, saved: value };
            continue;
          }
          followed.push(option);
          // The engine's own is saved as no choice.
          if (option.current === DEFAULT_CHOICE) delete choices[id];
          else choices[id] = option.current;
        }
        return followed.length ? { ...file, choices } : file;
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          for (const option of followed)
            yield* port.unsaved(`${option.name.toLowerCase()} choice`, error);
        }),
      ),
    );
    if (gone) {
      yield* setChoice(
        { kind: "option", id: gone.option },
        {
          state: "failed",
          value: gone.saved,
          problem: notOffered(),
        },
      );
      const holding = gone;
      const live = yield* port.live;
      if (live) yield* port.gate(live, choosing(holding.option, holding.saved));
    }
  });
  /** Asks the engine for the value; what its catalogue says the option is now. */
  const applyOption = Effect.fn("SessionOptions.applyOption")(function* (
    live: Live,
    id: string,
    value: string,
  ) {
    yield* answered(live, live.session.setOption({ id, value }));
    live.catalogue = yield* live.session.catalogue;
    const options = live.catalogue.options;
    yield* setOptions(options);
    yield* advertised(options);
    return options.find((option) => option.id === id)?.current;
  });
  const answered = Effect.fn("SessionOptions.answered")(function* <T, E extends SessionError>(
    live: Live,
    request: Effect.Effect<T, E>,
  ) {
    return yield* port.answered(live, request).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) && live.link.ended
          ? Effect.fail(
              sessionFailure("ENGINE_ENDED", `${port.title} stopped before taking this choice.`, {
                guidance: "Choose it again once it's back.",
              }),
            )
          : Effect.failCause(cause),
      ),
    );
  });
  const advertised = Effect.fn("SessionOptions.advertised")(function* (
    options: readonly EngineOption[],
  ): Effect.fn.Return<void, SessionError> {
    const view = yield* port.view;
    return yield* port.deps.advertised?.({
      options: options.map(optionView),
      ...(view.mode ? { mode: { current: view.mode.current, values: view.mode.values } } : {}),
    }) ?? Effect.void;
  });
  const setOptions = Effect.fn("SessionOptions.setOptions")(function* (
    options: readonly EngineOption[],
  ): Effect.fn.Return<void> {
    const view = yield* port.view;
    const next = options.map(optionView).map((option) => {
      const choice = view.options.find((previous) => previous.id === option.id)?.choice;
      return { ...option, ...choiceFields(choice) };
    });
    for (const previous of (yield* port.view).options)
      if (previous.choice && !next.some((option) => option.id === previous.id))
        next.push({ ...previous, values: [] });
    yield* port.set({ options: next });
  });
  /** The person's Implement on a plan the engine proposed: the engine
   * leaves plan mode for the mode the conversation had before it, and the
   * plan is carried out; a read-only agent's, once the person confirmed it,
   * for `access`, how agents work as they saw it named, refused should that
   * have changed since. An engine that still holds that very plan carries its turn
   * on into the work (Claude); otherwise a message of its own asks for it,
   * the plan's text with it, after any turn running now, so a plan works
   * after a restart or in a new session too. The plan reads as implemented
   * once the work is asked for; one whose mode couldn't change stays open. */
  const implement = Effect.fn("SessionOptions.implement")(function* (
    id: string,
    access?: AgentAccess,
  ): Effect.fn.Return<void, SessionError> {
    const proposal = yield* port.latest(id);
    if (
      proposal?.kind !== "proposal" ||
      proposal.state !== "open" ||
      (yield* Ref.get(implementing)).has(id)
    )
      return yield* Effect.fail(
        sessionFailure("PLAN_NOT_OPEN", "This plan was carried out or replaced already.", {
          guidance: "Ask the agent for a new plan.",
        }),
      );
    yield* Ref.update(implementing, (ids) => new Set(ids).add(id));
    yield* Effect.gen(function* () {
      yield* port.lane(
        Effect.gen(function* () {
          return yield* implementNow(proposal, access);
        }),
      );
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Ref.update(
            implementing,
            (ids) => new Set([...ids].filter((entry) => entry !== id)),
          );
        }),
      ),
    );
    yield* port.drain();
  });
  const implementNow = Effect.fn("SessionOptions.implementNow")(function* (
    proposal: Extract<
      Entry,
      {
        kind: "proposal";
      }
    >,
    access: AgentAccess | undefined,
  ) {
    const mode = yield* afterPlan(yield* port.updateSession((file) => file), access);
    const live = yield* port.live;
    const plan = yield* port.turns.planOf(proposal.id);
    const { carriesOn } =
      live && plan
        ? yield* live.link
            .scoped(
              live.session.implement
                ? live.session.implement(plan, mode)
                : live.session.setMode(mode).pipe(Effect.as({ carriesOn: false })),
            )
            .pipe(
              Effect.mapError((error) => {
                const report = failureAccount(error);
                port.deps.log(`it didn't start on a plan: ${loggedAccount(error)}`);
                return sessionFailure(
                  "IMPLEMENT_REFUSED",
                  `${port.title} didn't start on this plan`,
                  { detail: { report }, cause: error },
                );
              }),
            )
        : { carriesOn: false };
    // Kept as the person's mode, as a change from the switch would be.
    yield* choose({ kind: "mode" }, mode, (yield* port.view).mode, undefined);
    // Asked for before it reads as carried out: a plan whose new state
    // couldn't be written is still carried out, and Try again writes it.
    if (!carriesOn)
      yield* port.hold({
        kind: "user",
        id: randomUUID(),
        text: "Implement this plan.",
        context: [{ kind: "text", title: "The plan", text: proposal.text }],
      });
    yield* port.record({ ...proposal, state: "implemented" }, true);
  });
  /** The mode Implement returns to: the one the conversation had before
   * plan mode, never more. One the person kept is that mode; one plan mode
   * replaced, the mode they left for it; with neither, how they chose agents
   * work. A read-only agent's goes as the person confirmed, exactly. */
  const afterPlan = Effect.fn("SessionOptions.afterPlan")(function* (
    saved: SessionFile,
    confirmed: AgentAccess | undefined,
  ) {
    const { modes } = engineSpec(port.deps.engine);
    if (port.deps.readOnly) {
      const mode = confirmed && modes[confirmed];
      if (mode === undefined || mode !== port.deps.startMode())
        return yield* Effect.fail(
          sessionFailure(
            "IMPLEMENT_ACCESS_CHANGED",
            "When it asks you changed since this plan was confirmed.",
            { guidance: "Press Implement again to see how it will work now." },
          ),
        );
      return mode;
    }
    return beforePlan(saved);
  });
  /** The mode before plan mode: the one the person kept, when it isn't plan
   * mode; else the mode they left for it; with neither, the mode they have
   * with none saved (`chosenMode`: a read-only agent's stays read-only), and
   * asking before each change before they chose. */
  function beforePlan(saved: SessionFile) {
    const { readOnlyMode, modes } = engineSpec(port.deps.engine);
    if (saved.mode !== undefined && saved.mode !== readOnlyMode) return saved.mode;
    const { mode: _plan, ...unsaved } = saved;
    return saved.beforePlan ?? port.chosenMode(unsaved) ?? modes.asks;
  }

  return {
    setMode,
    chooseOffered,
    plan,
    followAccess,
    showMode,
    reported,
    applyChoices,
    setOption,
    setChoice,
    cacheAdvertised,
    applyPending,
    follow,
    advertised,
    setOptions,
    implement,
  };
});
/** The person's mode saved: plan mode keeps the mode it came from, which
 * Implement returns to; any other mode ends that. */
function modeChosen(file: SessionFile, mode: string, plan: string): SessionFile {
  const { beforePlan, ...rest } = file;
  if (mode !== plan) return { ...rest, mode };
  const before = file.mode === plan ? beforePlan : file.mode;
  return { ...rest, mode, ...(before ? { beforePlan: before } : {}) };
}

const choiceFields = (choice: AgentChoice | undefined) => (choice ? { choice } : {});

/** An option as the switches show it. */
function optionView(option: EngineOption): OptionView {
  return {
    id: option.id,
    name: option.name,
    current: option.current,
    values: option.values,
    ...(option.default !== undefined ? { default: option.default } : {}),
  };
}
