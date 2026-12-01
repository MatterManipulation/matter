import { CodedError, defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { Message, Sent, views } from "../ui/views.js";

export class AlreadySent extends CodedError<AlreadySent>()("ALREADY_SENT", {
  fields: { to: Schema.String },
  message: ({ to }) => `This was sent to ${to}.`,
  agentGuidance: "Don't send it again; send something else if the person asks.",
}) {}

export const Outbox = defineService("outbox", {
  state: Schema.Struct({ sent: Schema.Array(Sent) }),
  sent: {
    output: Schema.Array(Sent),
    tool: {
      title: "Read what was sent",
      description: "Messages sent so far, newest first, as `[{to, text, at}]`.",
      read: true,
    },
  },
  send: {
    input: Message.fields,
    output: Sent,
    errors: [AlreadySent],
    // Matter refuses it while off, before and around the confirmation.
    permission: "send",
    tool: {
      title: "Send a message",
      description: "Sends `text` to `to` once the person approves it; answers `{to, text, at}`.",
      outside: true,
      // Every send waits for the person's yes (Person.confirm): the mode asks nothing more.
      asks: true,
      card: views.sent,
    },
  },
});
