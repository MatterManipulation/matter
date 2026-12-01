import * as Schema from "effect/Schema";
import { AGENT_ACCESS } from "./agents.ts";

const known = { id: Schema.String, access: Schema.Literals(AGENT_ACCESS) };

/** The agent behind a call as it crosses to a quark's process: what
 * `CallAgent` says and no key more, so whose agent it is under which key
 * (`own-agent.ts`) can't ride along. */
export const callAgentSchema = Schema.Union([
  Schema.Struct({
    ...known,
    kind: Schema.Literal("matter"),
    /** What a card says asked, as Matter knows it. */
    name: Schema.String,
  }),
  Schema.Struct({
    ...known,
    kind: Schema.Literal("quark"),
    /** The quark whose agent it is, as a card names it. */
    quark: Schema.Struct({ id: Schema.String, title: Schema.String }),
    /** What a card says asked, as Matter knows it. */
    name: Schema.String,
  }),
  Schema.Struct({
    ...known,
    kind: Schema.Literal("outside"),
    session: Schema.String,
    /** What its client called itself as it connected, if it said, or the
     * paired computer's device name for a remote call or linked helper. */
    name: Schema.optionalKey(Schema.String),
    /** Stable identity of a linked helper across tree close and reopen (while
     * `id` rotates per open life so `gone` ends each run cleanly). */
    conversation: Schema.optionalKey(Schema.String),
    /** Matter's own approval card stands before each changing tool call: set
     * only for a linked helper running here whose mode is known to be Asks. */
    matterAsks: Schema.optionalKey(Schema.Literal(true)),
  }),
]);

/**
 * The agent behind a call, as Matter knows it absolutely, stamped where the
 * call began and carried unchanged through every quark it reached, never
 * from anything a quark says: Matter's agent, one of a quark's agents (with
 * the quark whose it is), or an agent outside Matter (by its client's
 * session). `id` names it for one life of its conversation, the same
 * whichever quark it reaches: compare and keep that, and tell it by handing
 * the whole agent to `Agents.tell`. Whether it is one of this quark's own,
 * and under which key, is `Call.ownAgent`: nothing here says, so no handler
 * can match a key another installation's agent shares; the `id` of a quark's
 * agent is still written from its installation and key, which a quark that
 * took the string apart could read. `access` is how the
 * person lets it work as the call began: on its own, deciding when to ask,
 * or asking before each change, which plan mode, a mode Matter doesn't know
 * and an agent it can't see are too. `Agents.changes` hears when it
 * changes and when the agent is gone.
 */
export type CallAgent = typeof callAgentSchema.Type;
