import * as Schema from "effect/Schema";
import { AGENT_MESSAGE_MAX } from "../../sdk/agents.ts";
import { ATTACHMENTS_PER_MESSAGE } from "../../sdk/attachments.ts";
import { CONTEXT_ITEMS_PER_MESSAGE } from "../../sdk/context-items.ts";
import { contextItemSchema } from "../../sdk/context-items-schema.ts";
import { carriedGluonsSchema } from "../../sdk/gluons-schema.ts";
import type { Attached } from "./kept-drafts.ts";
import { stagedAttachmentsSchema } from "./staged-attachments.ts";
/** What of a draft comes back after a restart: its words, and the chips
 * that hold their item themselves (quotes and paths). A file attached is a
 * copy Matter clears as it starts, and a gluon is held apart from the draft:
 * neither comes back. */
export const keptSchema = Schema.Struct({
  text: Schema.String.check(Schema.isMaxCodePoints(AGENT_MESSAGE_MAX)),
  chips: Schema.mutable(
    Schema.Array(
      Schema.Union([
        Schema.Struct({
          kind: Schema.Literal("quote"),
          id: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(256)),
          quote: contextItemSchema,
        }),
        Schema.Struct({
          kind: Schema.Literal("path"),
          id: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(4_096)),
          item: contextItemSchema,
        }),
      ]),
    ),
  ).check(Schema.isMaxLength(CONTEXT_ITEMS_PER_MESSAGE)),
  at: Schema.Finite,
});

/** What a draft carries besides its words, kept apart by its own owner
 * (`attaching.ts`): the names of its server-kept files, whose copies Matter
 * clears as it starts, so the box can say they didn't come back; its staged
 * files kept on this device while its computer is away; and its gluons, whole. */
export const attachedSchema: Schema.Codec<Attached> = Schema.Struct({
  files: Schema.mutable(
    Schema.Array(
      Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(1_024)),
    ),
  ).check(Schema.isMaxLength(ATTACHMENTS_PER_MESSAGE)),
  staged: Schema.optional(stagedAttachmentsSchema),
  gluons: carriedGluonsSchema,
});
