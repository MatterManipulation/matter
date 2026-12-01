import type { ToolCaller } from "./tool-caller-schema.ts";

export type { AgentAddress, ToolCaller } from "./tool-caller-schema.ts";

/** Who called, as a card knows it: in another client the card's own host
 * says nothing of the session, so an agent outside Matter is that alone. */
export type CardCaller = Exclude<ToolCaller, { kind: "outside" }> | { kind: "outside" };
