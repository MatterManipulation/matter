import * as Schema from "effect/Schema";
import type { Attachment } from "../../sdk/attachments.ts";
import { matterFailure } from "../../sdk/coded-error.ts";
import { QUOTES_PER_MESSAGE, type Quote } from "../../sdk/context-items.ts";
import type { ConversationTarget } from "../../sdk/conversations.ts";
import { filesRoom, keepInDraft } from "./attaching.ts";
import type { Chip } from "./message-draft.ts";
import { quotesIn, withChips } from "./outbox.ts";

class DraftFull extends matterFailure<DraftFull>()("DRAFT_FULL", {
  fields: { quotesLeft: Schema.Number, filesLeft: Schema.Number },
  unsent: ["quotesLeft", "filesLeft"],
  message: ({ quotesLeft, filesLeft }) =>
    `That message can take only ${quotesLeft} more quotes and ${filesLeft} more files.`,
  guidance: "Send it or remove some, then try again.",
}) {}

/** Whether `quotes` passages and `files` files fit the draft of
 * `conversation` on `computer` beside what it carries: throws DRAFT_FULL when they don't. */
export function draftFits(
  computer: string,
  conversation: ConversationTarget,
  quotes: number,
  files: number,
) {
  const quotesLeft = QUOTES_PER_MESSAGE - quotesIn(computer, conversation);
  const filesLeft = filesRoom(computer, conversation);
  if (quotes > quotesLeft || files > filesLeft) throw new DraftFull({ quotesLeft, filesLeft });
}

/**
 * What a quark's window handed a conversation, into its draft as chips after
 * what the draft holds: each passage, then each file Matter kept, in order.
 * The person's words stay as they are, and nothing is sent. All of it goes
 * in, or, when it doesn't fit, none of it.
 */
export function handIntoDraft(
  computer: string,
  conversation: ConversationTarget,
  quotes: readonly Quote[],
  attachments: readonly Attachment[],
) {
  draftFits(computer, conversation, quotes.length, attachments.length);
  const keys = keepInDraft(computer, conversation, attachments);
  withChips(computer, conversation, [
    ...quotes.map((quote): Chip => ({ kind: "quote", id: crypto.randomUUID(), quote })),
    ...keys.map((key): Chip => ({ kind: "file", id: key })),
  ]);
}
