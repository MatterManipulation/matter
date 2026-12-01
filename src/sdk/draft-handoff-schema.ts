import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ATTACHMENT_MAX_BYTES, ATTACHMENTS_PER_MESSAGE } from "./attachments.ts";
import { matterFailure } from "./coded-error.ts";
import { CONTEXT_LIMITS, QUOTES_PER_MESSAGE } from "./context-items.ts";
import { AGENT_ADDRESS_MAX } from "./notifications.ts";
import { issuesText } from "./problems.ts";

/**
 * What a quark's window hands an agent's conversation to go with the
 * person's next message there (`QuarkClient.handToDraft`): passages of text,
 * each a chip of its own, and images Matter keeps a copy of. Whatever came
 * from a page is the page's words, and the agent reads it as data.
 */
const draftHandoffSchema = Schema.Struct({
  /** `Call.agent.id` of the Matter or quark agent to hand to; an outside
   * agent has no conversation here. Omitted, it goes to Matter's agent. */
  to: Schema.optional(
    Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(AGENT_ADDRESS_MAX)),
  ),
  items: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        title: Schema.Trim.check(Schema.isMinCodePoints(1)).check(
          Schema.isMaxCodePoints(CONTEXT_LIMITS.titleChars),
        ),
        text: Schema.String.check(Schema.isMinCodePoints(1)).check(
          Schema.makeFilter(
            (text) => new TextEncoder().encode(text).length <= CONTEXT_LIMITS.itemBytes / 2,
            { message: `A passage is at most ${CONTEXT_LIMITS.itemBytes / 2} bytes` },
          ),
        ),
      }),
    ),
  ).check(Schema.isMaxLength(QUOTES_PER_MESSAGE)),
  images: Schema.optional(
    Schema.mutable(
      Schema.Array(
        Schema.Struct({
          name: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(120)),
          bytes: Schema.declare<Uint8Array>(
            (bytes): bytes is Uint8Array =>
              bytes instanceof Uint8Array && bytes.byteLength <= ATTACHMENT_MAX_BYTES,
            { message: "An image of at most 32 MB" },
          ),
        }),
      ),
    ).check(Schema.isMaxLength(ATTACHMENTS_PER_MESSAGE)),
  ),
}).check(
  Schema.makeFilter((handoff) => handoff.items.length + (handoff.images?.length ?? 0) > 0, {
    message: "Nothing to hand",
  }),
);

class DraftHandoffInvalid extends matterFailure<DraftHandoffInvalid>()("INVALID_INPUT", {
  fields: { report: Schema.String },
  message: "That isn't something a message carries.",
}) {}

/** Checks what a window hands to a conversation, keeping its refusal coded. */
export function decodeDraftHandoff(input: unknown) {
  const parsed = Schema.decodeUnknownResult(draftHandoffSchema, { onExcessProperty: "error" })(
    input,
  );
  if (Result.isFailure(parsed))
    throw new DraftHandoffInvalid({ report: issuesText(parsed.failure) });
  return parsed.success;
}
