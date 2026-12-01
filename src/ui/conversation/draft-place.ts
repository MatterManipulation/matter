import { type ConversationTarget, targetKey } from "../../sdk/conversations.ts";

/** Where the person writes a message: a conversation, or one a quark's window
 * starts before its agent exists (`NewConversation`), by the key the quark
 * gives it. What a draft holds (its words, chips, attachments) is kept by this. */
export type DraftPlace = ConversationTarget | { kind: "new"; installation: string; draft: string };

/** A place on `computer` by which one it is: a conversation by `targetKey`,
 * a new one by its quark and key, so neither is ever taken for the other,
 * and two computers' Matter conversations, both `{ kind: "matter" }`, are two. */
export function placeKey(computer: string, place: DraftPlace): string {
  return JSON.stringify([
    computer,
    place.kind === "new" ? ["new", place.installation, place.draft] : targetKey(place),
  ]);
}
