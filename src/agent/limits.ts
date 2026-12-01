import { randomUUID } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { saveChoice } from "../home/agent-sessions.ts";
import { type HomeFiles, inHomeFiles } from "../home/home-files.ts";
import { MODEL_OPTION } from "../sdk/agent-state.ts";
import { isCodedFailure } from "../sdk/coded-error.ts";
import type { LimitFallback } from "../sdk/preferences.ts";
import type { Conversation } from "./conversation.ts";
import type { ConversationError } from "./conversation-failures.ts";
import { FallbackRefused } from "./conversation-failures.ts";
import { engineProblem, loggedAccount as failureAccount } from "./engine-failures.ts";
import type { EngineSession } from "./engine-session.ts";
import { type EngineId, engineSpec } from "./engines.ts";
import type { ResetLimit } from "./protocol.ts";

/** The turn a usage limit ended, by its id and the engine it ran on. */
export interface LimitedTurn {
  readonly turn: string;
  readonly engine: EngineId;
}

type Limited = Pick<
  EngineSession,
  | "lastIs"
  | "view"
  | "load"
  | "leave"
  | "close"
  | "release"
  | "continueCutOff"
  | "setOption"
  | "fromMatter"
  | "note"
  | "limitOf"
  | "letGo"
>;

/**
 * What follows a turn the plan's usage limit ended (`limit`): the person's
 * fallback takes the conversation over at once, when it names another engine
 * or model than the one that stopped, and Matter tells the agent to go on;
 * otherwise, or when the fallback can't take it, the conversation continues
 * by itself at the reset, where its engine said when that is (`continueAt`).
 * One that said no reset time waits for the person. All of it acts on that
 * turn alone: once the conversation is on another engine, or another turn
 * came after it, it does nothing. What waits stays held behind the limit
 * (`EngineSession.letGo`) until this decides: the fallback's word, or the
 * continuation at the reset, goes ahead of it; with neither, it goes now.
 */
export const afterLimit = Effect.fn("Conversation.afterLimit")(function* <S extends Limited>(
  conversation: Conversation<S>,
  limit: LimitedTurn,
  deps: {
    fallback(): Effect.Effect<LimitFallback | undefined, ConversationError>;
    continueAt(reset: ResetLimit): void;
    log(text: string): void;
  },
): Effect.fn.Return<void, never, HomeFiles> {
  const inHome = yield* inHomeFiles;
  yield* conversation.background(
    Effect.gen(function* () {
      const fallback = yield* deps.fallback();
      // Read the session only after preferences: a move while they load wins.
      const limited = conversation.session;
      if (!limited) return;
      const view = yield* limited.view;
      if (view.engine !== limit.engine || !(yield* limited.lastIs(limit.turn)))
        return deps.log("The conversation moved on before its fallback could take it over");
      const { turn } = limit;
      if (
        fallback &&
        !(
          view.engine === fallback.engine &&
          view.options.find((option) => option.id === MODEL_OPTION)?.current === fallback.model
        )
      ) {
        const result = yield* inHome(takeOver(conversation, limited, fallback, turn)).pipe(
          Effect.result,
        );
        if (result._tag === "Success") return;
        deps.log(`Its fallback didn't take it over: ${failureAccount(result.failure)}`);
        const session = conversation.session;
        if (session)
          yield* session
            .note(
              "problem",
              `${engineSpec(fallback.engine).title} couldn't take over: ${engineProblem(result.failure).message}`,
            )
            .pipe(
              Effect.catch((error) =>
                Effect.sync(() =>
                  deps.log(`The fallback's failure couldn't be saved: ${failureAccount(error)}`),
                ),
              ),
            );
      }
      // A fallback may already have moved it before failing. Reset belongs to
      // the session as it is now, bound by limitOf to the engine of that turn.
      const current = conversation.session;
      if (!current) return;
      yield* current.limitOf(turn).pipe(
        Effect.tap((reset) =>
          Effect.gen(function* () {
            // One that reset already as this decides has nothing to wait for.
            if (reset.at <= (yield* Clock.currentTimeMillis)) return yield* current.letGo(turn);
            deps.continueAt(reset);
          }),
        ),
        Effect.catch((error) =>
          isCodedFailure(error)
            ? Effect.sync(() => deps.log(`It won't continue by itself: ${error.message}`)).pipe(
                Effect.andThen(current.letGo(turn)),
              )
            : Effect.fail(error),
        ),
      );
    }),
  );
});

/** The conversation on the fallback's engine and model, then Matter's word
 * to go on after the limited `turn`, written only while that turn is still
 * the last: the person may have written meanwhile. Another engine gets the
 * model saved for its session as it moves there; its own engine takes it as
 * the person's choice would. */
const takeOver = Effect.fn("Conversation.takeOver")(function* <S extends Limited>(
  conversation: Conversation<S>,
  limited: S,
  fallback: LimitFallback,
  turn: string,
) {
  const before = yield* limited.view;
  const from = engineSpec(before.engine).title;
  if (before.engine === fallback.engine) yield* limited.setOption(MODEL_OPTION, fallback.model);
  else {
    yield* saveChoice(conversation.files, fallback.engine, MODEL_OPTION, fallback.model);
    yield* conversation.selection.choose(fallback.engine);
  }
  const session = yield* conversation.chosen();
  const view = yield* session.view;
  if (view.engine !== fallback.engine) return yield* Effect.fail(new FallbackRefused({}));
  const model =
    view.options
      .find((option) => option.id === MODEL_OPTION)
      ?.values.find((value) => value.value === fallback.model)?.name ?? fallback.model;
  yield* session.fromMatter(
    {
      kind: "matter",
      id: randomUUID(),
      text: `${from}'s usage limit is reached, so ${engineSpec(fallback.engine).title} · ${model} takes over, as the person chose. Go on where you left off.`,
    },
    turn,
  );
});
