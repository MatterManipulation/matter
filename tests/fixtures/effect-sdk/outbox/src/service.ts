import { CodedError, defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { views } from "../ui/views.js";
import { Message, Sent } from "./message.js";

export { Message, Sent };

export class AlreadySent extends CodedError<AlreadySent>()("ALREADY_SENT", {
  fields: { to: Schema.String },
  message: ({ to }) => `This was sent to ${to}.`,
  agentGuidance: "Don't send it again; send something else if the person asks.",
}) {}

export class NotDelivered extends CodedError<NotDelivered>()("NOT_DELIVERED", {
  fields: { cause: Schema.Defect() },
  message: "It wasn't delivered.",
  guidance: "Try again later.",
}) {}

export const Outbox = defineService("outbox", {
  state: Schema.Struct({ sent: Schema.Array(Sent) }),
  send: {
    input: Message.fields,
    output: Sent,
    errors: [AlreadySent, NotDelivered],
    // Matter refuses it while off, before and around the confirmation.
    permission: "send",
    tool: {
      title: "Send a message",
      description: "Sends `text` to `to` once the person approves it; answers `{to, text, at}`.",
      outside: true,
      card: views.sent,
    },
  },
});
