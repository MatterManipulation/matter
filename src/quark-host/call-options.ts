import type * as Effect from "effect/Effect";
import type { AgentEngine } from "../sdk/agents.ts";
import type { WireCallPart } from "../sdk/call-parts.ts";
import type { Asker as CallerLookup } from "../sdk/confirmations.ts";
import type { MethodCall } from "../sdk/desktop.ts";
import { isJsonValue } from "../sdk/json.ts";
import type { QuarkPlace } from "../sdk/places.ts";
import type { ServiceCaller } from "../sdk/service-caller.ts";
import type { ToolCaller } from "../sdk/tool-caller.ts";
import type { StampedAgent } from "./own-agent.ts";
import type { PersonTurns } from "./person-turns.ts";
import type { OuterCall } from "./process-handle.ts";

/** The host reads the same caller as the SDK’s lookup, within its call fiber. */
export type Asker = Effect.Effect<Awaited<ReturnType<CallerLookup>>, Error>;

/** What Matter's card turning an undecided allowed action on needs of the
 * agent behind a direct call, as the host's own tool runner knows it
 * (`AgentTools.runTool`). Only such a call carries it, so no call a quark
 * makes, no window's and none of Matter's own raises that card. */
export interface PermissionAsk {
  /** Who the agent that called is and the mode it works in now, as one
   * value: the life of its conversation and its engine's own mode (Plan
   * apart from Asks). The card is bound to it as it is raised, and read
   * again at the yes, before anything is written; `gone` once it is. */
  readonly standing: Effect.Effect<string>;
  /** The engine it runs on, for the card's "Asked by". */
  readonly engine: Effect.Effect<AgentEngine | undefined>;
}

/** How a call is made, beside the call itself: who is behind it, what hears it. */
export interface CallOptions {
  /** An agent's direct call: an undecided allowed action asks the person. */
  readonly ask?: PermissionAsk;
  /** Puts Matter's own line under the call where its conversation shows it:
   * what the person decided on Matter's card for it. */
  readonly told?: (line: string) => Effect.Effect<void>;
  readonly turns?: PersonTurns;
  readonly matter?: true;
  /** What an agent's tool attached after its value. */
  readonly parts?: (parts: readonly WireCallPart[]) => void;
  /** An agent's tool call, by Matter's ID for it. */
  readonly toolCall?: string;
  /** For an agent's tool call: shows under it the window its handler opened at `place`. */
  readonly opened?: (place: QuarkPlace) => Effect.Effect<void>;
  /** The agent behind the call where it began, carried unchanged. */
  readonly callAgent?: StampedAgent;
  readonly agent?: "read" | "write";
  readonly sent?: () => void;
  readonly caller?: ToolCaller;
  /** Who is behind the call (an agent, the person, a quark), whom a request it asks is for. */
  readonly asker?: Asker;
  /** The call it was made within, whose allowed actions what this call asks
   * the person is checked against too, which hears their answers, and whose
   * end ends what this call puts to the person. */
  readonly outer?: OuterCall;
  /** A consumer quark's call: which quark, for the provider to hear. */
  readonly from?: ServiceCaller;
  /** The run a window's call was made for: refused once the quark has left it. */
  readonly run?: number;
}

/** A call a consumer's process asked for, as its shape is checked. */
export function methodCallOf(raw: unknown): MethodCall {
  const { service, member, input } = (raw ?? {}) as Record<string, unknown>;
  if (
    typeof raw !== "object" ||
    typeof service !== "string" ||
    typeof member !== "string" ||
    (input !== undefined && !isJsonValue(input))
  )
    throw new Error("A dependency call is { service, member, input? }, its input JSON");
  return { service, member, ...(input === undefined ? {} : { input }) };
}
