import * as Schema from "effect/Schema";
import { agentMessageTextSchema } from "../../sdk/agents.ts";
import { attachmentsSchema } from "../../sdk/attachments-schema.ts";
import { CONTEXT_ITEMS_PER_MESSAGE } from "../../sdk/context-items.ts";
import { contextItemSchema } from "../../sdk/context-items-schema.ts";
import type { ConversationTarget } from "../../sdk/conversations.ts";
import {
  conversationAddressSchema,
  conversationTargetSchema,
} from "../../sdk/conversations-schema.ts";
import { carriedGluonsSchema } from "../../sdk/gluons-schema.ts";
import { type DraftPlace, placeKey } from "./draft-place.ts";
import type { Outgoing } from "./outbox.ts";
import { stagedAttachmentsSchema } from "./staged-attachments.ts";
import { type WindowStorage, windowStore } from "./window-store.ts";

// The person's messages a conversation's window holds that its journal doesn't
// yet: one never sent (waiting for its computer), one its computer didn't
// answer, which goes again once it is back, and one whose outcome is unknown. Kept on the device beside the drafts, bound to the computer and the
// exact conversation (its life included), so a restart of the page finds them
// as they were. A side question's never: it ends with its agent. A message on
// its way as the page closed is kept as of unknown outcome: it may be there.

const PREFIX = "matter:ui:outbox:v1:";
/** The most conversations whose messages are kept: past it, the oldest goes. */
const OUTBOXES_KEPT = 100;
/** The most messages one conversation keeps. */
const KEPT_PER_CONVERSATION = 20;

const words = (max: number) => Schema.String.check(Schema.isMaxCodePoints(max));
const problemSchema = Schema.Struct({
  code: Schema.optional(words(128)),
  message: words(2_000),
  guidance: Schema.optional(words(2_000)),
});
const messageSchema = Schema.Struct({
  id: words(200).check(Schema.isMinCodePoints(1)),
  // The box's own bound, the send's: whatever the box takes is kept.
  text: agentMessageTextSchema,
  attachments: Schema.optional(attachmentsSchema),
  context: Schema.optional(
    Schema.mutable(Schema.Array(contextItemSchema)).check(
      Schema.isMaxLength(CONTEXT_ITEMS_PER_MESSAGE),
    ),
  ),
  gluons: Schema.optional(carriedGluonsSchema),
});
const keptSchema = Schema.Struct({
  at: Schema.Finite,
  place: conversationTargetSchema,
  outgoing: Schema.Array(
    Schema.Struct({
      message: messageSchema,
      stagedAttachments: Schema.optional(stagedAttachmentsSchema),
      at: Schema.Finite,
      owner: Schema.optional(conversationAddressSchema),
      standing: Schema.Union([
        Schema.Struct({
          state: Schema.Literal("waiting"),
          after: Schema.optional(words(200)),
        }),
        Schema.Struct({
          state: Schema.Literal("unknown"),
          problem: problemSchema,
          again: Schema.Boolean,
        }),
        Schema.Struct({
          state: Schema.Literal("resending"),
          tries: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        }),
      ]),
    }),
  ).check(Schema.isMaxLength(KEPT_PER_CONVERSATION)),
});
type Kept = typeof keptSchema.Type;

const store = windowStore(PREFIX, keptSchema, OUTBOXES_KEPT);
const storage = (): WindowStorage | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/** A place whose messages are kept: a conversation, never a side question
 * (it ends with its agent) nor one a quark's window hasn't started yet. */
const keeps = (place: DraftPlace): place is ConversationTarget =>
  place.kind !== "side" && place.kind !== "new";

/** What a conversation's window kept of its messages on their way, as they
 * stood: one that was on its way as the page closed, of unknown outcome. */
export function keptOutgoing(computer: string, place: DraftPlace): Outgoing[] {
  if (!keeps(place)) return [];
  const kept = store.read(placeKey(computer, place), storage());
  return (kept?.outgoing ?? []).map(
    (each): Outgoing => ({
      message: each.message as Outgoing["message"],
      ...(each.stagedAttachments?.length ? { stagedAttachments: each.stagedAttachments } : {}),
      at: each.at,
      standing: each.standing,
      ...(each.owner ? { owner: each.owner } : {}),
    }),
  );
}

/** What of a message is kept as it stands now: one on its way as unknown. */
const keptStanding = (going: Outgoing): Kept["outgoing"][number]["standing"] => {
  const { standing } = going;
  if (standing.state !== "sending") return standing;
  return (
    standing.was ?? {
      state: "unknown",
      problem: { message: "Matter closed while it was on its way." },
      again: true,
    }
  );
};

/** Keeps a conversation's messages on their way as they stand, none leaving
 * nothing. Whether they are kept: one that can't be (storage full or
 * blocked) leaves what was kept before as it was. */
export function keepOutgoing(
  computer: string,
  place: DraftPlace,
  outgoing: readonly Outgoing[],
): boolean {
  if (!keeps(place)) return true;
  const key = placeKey(computer, place);
  const own = storage();
  if (!outgoing.length) {
    try {
      store.remove(key, own);
    } catch {
      // Storage that refuses keeps what it had: the journal says on return.
    }
    return true;
  }
  return store.replace(
    key,
    {
      at: Date.now(),
      place,
      outgoing: outgoing.slice(-KEPT_PER_CONVERSATION).map((going) => ({
        message: going.message as Kept["outgoing"][number]["message"],
        ...(going.stagedAttachments?.length
          ? { stagedAttachments: [...going.stagedAttachments] }
          : {}),
        at: going.at,
        standing: keptStanding(going),
        ...(going.owner ? { owner: going.owner } : {}),
      })),
    },
    own,
  );
}

/** The conversations on `computer` whose kept messages include one waiting. */
export function placesWaitingOn(computer: string): ConversationTarget[] {
  const own = storage();
  if (!own) return [];
  try {
    return store.keys(own).flatMap((key) => {
      const kept = store.read(key, own);
      return kept &&
        key === placeKey(computer, kept.place) &&
        kept.outgoing.some((each) => each.standing.state === "waiting")
        ? [kept.place]
        : [];
    });
  } catch {
    return [];
  }
}

/** Every conversation on `computer` holding any kept outgoing message. */
export function placesOutgoingOn(computer: string): ConversationTarget[] {
  const own = storage();
  if (!own) return [];
  try {
    return store.keys(own).flatMap((key) => {
      const kept = store.read(key, own);
      return kept && key === placeKey(computer, kept.place) && kept.outgoing.length > 0
        ? [kept.place]
        : [];
    });
  } catch {
    return [];
  }
}

/** No messages kept anywhere, as a test that starts Matter's window again needs. */
export function forgetKeptOutboxes(own: WindowStorage | undefined = storage()): void {
  if (own) store.clear(own);
}
