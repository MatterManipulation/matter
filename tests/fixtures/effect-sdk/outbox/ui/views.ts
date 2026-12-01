import { defineViews } from "@matter/sdk/window";
import { Message, Sent } from "../src/message.js";

/** The card under each send, drawn from the method's own schemas. */
export const views = defineViews({
  sent: { title: "Sent message", card: { input: Message, result: Sent } },
});
