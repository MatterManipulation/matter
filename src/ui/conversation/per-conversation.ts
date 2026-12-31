import type { ConversationTarget } from "../../sdk/conversations.ts";
import { forgetAsksInFront } from "./ask-in-front.ts";
import { type DraftPlace, placeKey } from "./draft-place.ts";
import { forgetKeptDrafts } from "./kept-drafts.ts";
import { forgetKeptOutboxes } from "./kept-outbox.ts";
import { forgetLostAnswers } from "./lost-answers.ts";
import { forgetQuestionDrafts } from "./question-drafts.ts";
import { forgetStagedAttachments } from "./staged-attachments.ts";

const kept = new Set<Map<string, unknown>>();

/** One of something for each conversation on each computer, for as long as
 * Matter's window runs, made as it is first asked for: whichever window
 * draws that conversation, and however often it closes, reaches the same
 * one. What a draft holds is kept for a new conversation too (`DraftPlace`). */
export function perConversation<T, Place extends DraftPlace = ConversationTarget>(
  make: (conversation: Place, computer: string) => T,
) {
  const each = new Map<string, T>();
  kept.add(each as Map<string, unknown>);
  return (computer: string, conversation: Place): T => {
    const name = placeKey(computer, conversation);
    let found = each.get(name);
    if (found === undefined) {
      found = make(conversation, computer);
      each.set(name, found);
    }
    return found;
  };
}

/** Every conversation as new, its kept draft too, as a test that draws Matter's own starts. */
export function forgetConversations() {
  for (const each of kept) each.clear();
  forgetKeptDrafts();
  forgetKeptOutboxes();
  forgetAsksInFront();
  forgetLostAnswers();
  forgetQuestionDrafts();
  forgetStagedAttachments();
}
