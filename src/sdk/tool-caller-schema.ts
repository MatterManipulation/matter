import * as Schema from "effect/Schema";

import { agentKeySchema } from "./agents.ts";

const address = Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(1_024));
/** Where Matter reaches an agent that called a quark's tool: Matter mints it
 * and reads it, the same across restarts, and it is that agent's
 * `Call.agent.id`. A card passes it on as it came (`client.handToDraft`'s
 * `to`), and nothing reads inside it. */
export type AgentAddress = typeof address.Type;

/** A caller as Matter keeps it, with the call's card (`./cards.ts`). */
export const toolCallerSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("own-agent"), key: agentKeySchema }),
  Schema.Struct({ kind: Schema.Literal("matter-agent"), address }),
  Schema.Struct({
    kind: Schema.Literal("agent"),
    address,
    /** The quark that runs it, and the name and place it gave it. */
    quark: Schema.Struct({
      id: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(256)),
      title: Schema.String.check(Schema.isMaxCodePoints(256)),
    }),
    name: Schema.String.check(Schema.isMaxCodePoints(256)),
    place: Schema.optional(Schema.String.check(Schema.isMaxCodePoints(1_024))),
  }),
  Schema.Struct({
    kind: Schema.Literal("outside"),
    session: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(64)),
  }),
]);
/**
 * Who called a quark's tool, as Matter stamped it from the caller's token,
 * never from the call's input: one of this quark's own agents (by its key),
 * Matter's agent, another quark's agent, or an agent outside Matter. Matter's
 * agent and another quark's come with an address the quark can tell things
 * to, and another quark's with the name and place its quark gave it. An
 * address lasts as long as its agent: one made again under the same key has
 * another. An agent outside Matter has no address, as Matter can't reach
 * one, but a `session` of its own: Matter mints one for each client that
 * connects to its endpoint, so every call of that client's session carries the
 * same, and no other client's does. A client that connects again (Matter or
 * the client restarted) has another.
 */
export type ToolCaller = typeof toolCallerSchema.Type;
