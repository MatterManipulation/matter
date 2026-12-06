import * as Effect from "effect/Effect";
import type { TakenBack } from "../sdk/agent-controls.ts";
import { CONTINUE_TEXT, continueId } from "../sdk/cut-off.ts";
import type { ConversationError } from "./conversation-failures.ts";
import type { EngineSession } from "./engine-session.ts";
import type {
  AppCallAnswer,
  AppDocument,
  ConversationItem,
  PickOutcome,
  ResetLimit,
  TurnNow,
} from "./protocol.ts";
import type { SubagentResult } from "./subagents.ts";
export type ConversationDelivery =
  | PickOutcome
  | TakenBack
  | AppCallAnswer
  | AppDocument
  | ResetLimit
  | TurnNow
  | SubagentResult
  | undefined;

/** What a conversation's session does with what main addressed to it,
 * Matter's agent's and a quark agent's alike; what its window asks goes by
 * `windowRequest`. */
export const deliver = Effect.fn("Conversation.deliver")(function* (
  session: ConversationSession,
  item: Exclude<ConversationItem, { kind: "window" }>,
): Effect.fn.Return<ConversationDelivery, ConversationError> {
  switch (item.kind) {
    case "under-call":
      yield* session.underCall(item.shown);
      return;
    case "turn-now":
      return { turn: yield* session.turnNow() };
    case "withhold":
      yield* session.withhold(item.pictures);
      return;
    case "page":
      yield* session.page(item.page);
      return;
    case "subagent":
      return yield* session.subagent(item.call);
    case "schedule-run":
      yield* session.scheduled(item.run);
      return;
    case "limit":
      return yield* session.limitOf(item.turn);
    case "report":
      yield* session.fromMatter({ kind: "matter", ...item.report });
      return;
    case "app": {
      const { request } = item;
      switch (request.op) {
        case "document":
          return yield* session.appDocument(request.call);
        case "call":
          return yield* session.appCall(
            request.document,
            request.app,
            request.name,
            request.arguments,
            request.unasked,
          );
        case "close":
          yield* session.appClosed(request.document);
          return;
        default:
          return request satisfies never;
      }
    }
    case "take-back":
      return yield* session.takeBack(item.message);
    case "copy-back":
      return yield* session.copyBack(item.message);
    case "act": {
      const { act } = item;
      switch (act.op) {
        case "answer":
          yield* session.answer(act.approval, act.option, act.note);
          return;
        case "reply":
          yield* session.reply(act.question, act.reply);
          return;
        case "set-mode":
          yield* session.setMode(act.mode);
          return;
        case "plan":
          yield* session.plan(act.on);
          return;
        case "implement":
          yield* session.implement(act.proposal, act.access);
          return;
        case "compact":
          yield* session.compact();
          return;
        case "continue-cut-off":
          // The person's Continue on a turn Matter's end cut off: once per
          // turn, under its ID, and only while it is still the last.
          yield* session.fromMatter(
            { kind: "matter", id: continueId(act.turn), text: CONTINUE_TEXT },
            act.turn,
          );
          return;
        case "stop-subagent":
          yield* session.stopSubagent(act.call);
          return;
        case "stop-command":
          yield* session.stopCommand(act.call);
          return;
        default:
          return act satisfies never;
      }
    }
    default:
      return item satisfies never;
  }
});
/** What a conversation takes from main. */
type ConversationSession = Pick<
  EngineSession,
  | "underCall"
  | "turnNow"
  | "withhold"
  | "page"
  | "scheduled"
  | "limitOf"
  | "fromMatter"
  | "appDocument"
  | "appCall"
  | "appClosed"
  | "answer"
  | "reply"
  | "setMode"
  | "plan"
  | "implement"
  | "compact"
  | "fromMatter"
  | "stopSubagent"
  | "stopCommand"
  | "takeBack"
  | "copyBack"
  | "subagent"
>;
