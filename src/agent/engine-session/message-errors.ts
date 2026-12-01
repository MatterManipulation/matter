import * as Schema from "effect/Schema";
import { matterFailure } from "../../sdk/coded-error.ts";

export class MessageEmpty extends matterFailure<MessageEmpty>()("MESSAGE_EMPTY", {
  message: "A message has words, attachments, items or gluons",
}) {}

export class ConversationMovedOn extends matterFailure<ConversationMovedOn>()(
  "CONVERSATION_MOVED_ON",
  {
    fields: { reason: Schema.Literals(["continue", "reset"]) },
    message: ({ reason }) =>
      reason === "continue"
        ? "The conversation has moved on since it stopped, so Matter doesn't tell it to go on."
        : "The conversation has moved on since it stopped, so it won't continue at the reset.",
  },
) {}

export class ScheduleRunUnwritten extends matterFailure<ScheduleRunUnwritten>()(
  "SCHEDULE_RUN_UNWRITTEN",
  {
    message: "Matter couldn't save the scheduled message.",
  },
) {}

export class ResetUnknown extends matterFailure<ResetUnknown>()("RESET_UNKNOWN", {
  fields: { engine: Schema.String },
  message: ({ engine }) => `${engine} didn't say when its limit resets.`,
}) {}

export class MessageNotReturning extends matterFailure<MessageNotReturning>()(
  "MESSAGE_NOT_RETURNING",
  {
    message: "This message isn't going back to a box.",
  },
) {}

export class MessageNotFound extends matterFailure<MessageNotFound>()("MESSAGE_NOT_FOUND", {
  message: "This isn't a message of yours here.",
}) {}

export class PageNotSaved extends matterFailure<PageNotSaved>()("PAGE_NOT_SAVED", {
  message: "The conversation couldn't be saved just now.",
  guidance: "Don't show the page again: it appears once the person chooses Try again.",
}) {}
