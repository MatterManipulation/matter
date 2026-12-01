import * as Schema from "effect/Schema";
import type { CallAgent } from "./call-agent.ts";
import { agentFrom } from "./confirmations.ts";

const words = Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(256));
/** As a journal keeps it and a quark's message carries it. */
export const agentStampSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("matter") }),
  Schema.Struct({ kind: Schema.Literal("quark"), quark: words, name: words }),
  Schema.Struct({ kind: Schema.Literal("outside"), name: Schema.optionalKey(words) }),
  /** An agent on another computer whose Matter is paired here, by the name
   * its device has in Remote access. */
  Schema.Struct({ kind: Schema.Literal("computer"), name: words }),
]);
/**
 * An agent as Matter stamped it on what it did for another (answered its
 * question, wrote to it through a quark): its kind, the quark whose it is by
 * that quark's title, and its name. Taken from the call it acted in
 * (`Call.agent`), never from words a quark or an agent chose; what anyone
 * reads of it is `agentWords`.
 */
export type AgentStamp = typeof agentStampSchema.Type;

/** What Matter stamps of the agent behind a call: no address, no access. */
export const agentStampOf = (agent: CallAgent): AgentStamp =>
  agent.kind === "matter"
    ? { kind: "matter" }
    : agent.kind === "quark"
      ? { kind: "quark", quark: agent.quark.title, name: agent.name }
      : { kind: "outside", ...(agent.name === undefined ? {} : { name: agent.name }) };

/**
 * A name or a title as Matter quotes it: on one line, at most 64
 * characters, its own double quotes turned to single ones and its square
 * brackets to round ones, so nothing in it closes the quote or makes a
 * speaker's bracket (`[The person]: …`) in the catch-up or a line to an engine.
 */
export function quoted(text: string): string {
  const line = text
    .replace(/[\p{Cc}\p{Z}]+/gu, " ")
    .trim()
    .replaceAll('"', "'")
    .replaceAll("[", "(")
    .replaceAll("]", ")");
  const points = [...line];
  return `"${points.length > 64 ? `${points.slice(0, 63).join("")}…` : line}"`;
}

/** A quark as Matter names it in a sentence: `the "Projects" quark`. */
export const quarkWords = (title: string): string => `the ${quoted(title)} quark`;

/**
 * How Matter names a stamped agent wherever it says who answered or wrote:
 * a fixed word of Matter's first, from its kind, and every title and name
 * quoted, so nothing in them reads as the person or another speaker. A
 * phrase to go inside a sentence: `Matter's agent`, `the "Code" quark's
 * agent "Fix login"`, `an agent outside Matter ("Cursor")`; `capitalized`
 * starts one.
 */
export function agentWords(stamp: AgentStamp): string {
  switch (stamp.kind) {
    case "matter":
      return "Matter's agent";
    case "quark":
      return `${quarkWords(stamp.quark)}'s agent ${quoted(stamp.name)}`;
    case "outside":
      return stamp.name === undefined
        ? "an agent outside Matter"
        : `an agent outside Matter (${quoted(stamp.name)})`;
    case "computer":
      return agentFrom(quoted(stamp.name));
  }
}

/** `phrase` starting a sentence. */
export const capitalized = (phrase: string): string =>
  phrase.charAt(0).toUpperCase() + phrase.slice(1);
