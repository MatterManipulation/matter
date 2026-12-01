import * as Schema from "effect/Schema";

// Not in `conversations.ts`: the window loads that, and holds no Effect Schema until Effect is a module it shares.
import { agentKeySchema } from "./agents.ts";

import { installationSchema } from "./quark-id.ts";

/** An agent record's own ID, minted once when Matter first records it: an
 * agent made again under the same key is another record, with another ID. */
export const agentRecordIdSchema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/));

/** A side question's own ID, minted as Matter makes it. */
export const conversationIdSchema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/));

/** A side question: a disposable read-only conversation started from
 * another's context, addressed by its own ID alone. */
export const sideAddressSchema = Schema.Struct({
  kind: Schema.Literal("side"),
  side: conversationIdSchema,
});

const side = sideAddressSchema;
const matter = Schema.Struct({ kind: Schema.Literal("matter") });

/** One life of a quark's agent's conversation, by its installation, key and record. */
export const quarkConversationSchema = Schema.Struct({
  kind: Schema.Literal("quark"),
  installation: installationSchema,
  key: agentKeySchema,
  record: agentRecordIdSchema,
});

/** A conversation a side question is asked from, or a helper is started
 * from: Matter's agent's, or one life of a quark's agent. */
export const sideFromSchema = Schema.Union([matter, quarkConversationSchema]);

/** A helper's own ID, minted as its parent's agent starts it. */
export const helperIdSchema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/));

/** A tree of helpers an agent on another computer started here: the paired
 * device that computer's Matter is here (`devices.json`'s ID), and the ID
 * that computer gave the helper it started, the tree's root. Its own agent
 * is on that computer: nothing here holds a conversation for it. */
export const computerTreeSchema = Schema.Struct({
  kind: Schema.Literal("computer"),
  device: Schema.String.check(Schema.isUUID()),
  tree: helperIdSchema,
});

/** A helper: a conversation another agent started on another engine, by
 * its tree (its parent's address, or another computer's tree) and its own
 * ID. Its parent carries a quark agent's record, so a helper of a life made
 * again is gone with that life. */
export const helperAddressSchema = Schema.Struct({
  kind: Schema.Literal("helper"),
  parent: Schema.Union([matter, quarkConversationSchema, computerTreeSchema]),
  helper: helperIdSchema,
});

/** Which conversation something belongs to: Matter's agent's, a side
 * question, one life of a quark's agent, by its installation, key and
 * record, or a helper one of those started. An agent made again under the same key is
 * another record: nothing addressed to the one before reaches it, and a
 * record is matched exactly, never looked up again by its key. */
export const conversationAddressSchema = Schema.Union([
  matter,
  side,
  quarkConversationSchema,
  helperAddressSchema,
]);

export type ConversationAddress = typeof conversationAddressSchema.Type;

/** One life of a quark's agent's conversation. */
export type QuarkConversation = Extract<ConversationAddress, { kind: "quark" }>;

/** A conversation Matter holds beside the ones it lists: a side question,
 * or a helper. */
export type OwnConversation = Extract<ConversationAddress, { kind: "side" | "helper" }>;

/** A side question's conversation. */
export type SideConversation = Extract<ConversationAddress, { kind: "side" }>;

/** A helper's conversation. */
export type HelperConversation = Extract<ConversationAddress, { kind: "helper" }>;

/** A conversation that can start a helper or ask a side question. */
export type ParentConversation = Extract<ConversationAddress, { kind: "matter" | "quark" }>;

/** A tree of helpers another computer's agent started here. */
export type ComputerTree = typeof computerTreeSchema.Type;

/** Whose helpers a helper is among: a conversation's here, or another
 * computer's tree. */
export type HelperTree = HelperConversation["parent"];

/** Which conversation a window reads: Matter's agent's, or a quark's agent by
 * its key, whichever life it has now, as the address it answers with names. */
export const conversationTargetSchema = Schema.Union([
  matter,
  side,
  helperAddressSchema,
  Schema.Struct({
    kind: Schema.Literal("quark"),
    installation: installationSchema,
    key: agentKeySchema,
  }),
]);

export type ConversationTarget = typeof conversationTargetSchema.Type;

/** A quark's agent's conversation by its key, whichever life it has now. */
export type QuarkConversationTarget = Extract<ConversationTarget, { kind: "quark" }>;
