import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { OpenedWindow, ToolCard } from "./cards-schema.ts";
import type { QuarkViewProps } from "./contracts.ts";
import { isJsonValue, type JsonValue } from "./json.ts";
import { QUARK_LIMITS } from "./limits.ts";
import type { CardCaller } from "./tool-caller.ts";

export type { OpenedWindow, ToolCard } from "./cards-schema.ts";

/** Registration `_meta` key naming the card a tool's call shows. */
export const CARD_META = "matter/card";

/** Calls one of the quark's own tools by its own name (`"send"`), through
 * every check an agent's call meets, and answers its MCP result: in Matter as
 * the person's window, in another client through its host. */
export type CallTool = (
  name: string,
  input?: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<CallToolResult>;

/** What a card view's component receives: the call's input and structured
 * result, parsed by the card's schemas, the agent that called, as the tool's
 * handler got it, the call by the ID its handler got too, and `callTool`. In
 * Matter, its services and live state are the window's too; in another
 * client, `callTool` is how it reaches its quark. */
export interface CardProps<Input, Result> extends QuarkViewProps {
  input: Input;
  result: Result;
  /** The agent that called, as Matter stamped it: one of the quark's own by
   * its key; Matter's or another quark's with the `address` of the
   * conversation the card sits in, which is the agent's `Call.agent.id` and
   * what `client.handToDraft`'s `to` takes. In another client it is
   * `{ kind: "outside" }`. */
  caller: CardCaller;
  /** The call it is drawn under, the same while it runs and once it answered:
   * its tool's handler got this ID as `Call.toolCall`. None in another client. */
  call?: { id: string };
  callTool: CallTool;
}

/** What Matter hands a card's component before its schemas parse it: no
 * result while its call runs. */
export type CardSurfaceProps = QuarkViewProps & {
  input: unknown;
  result?: unknown;
  caller: CardCaller;
  call?: { id: string };
  callTool: CallTool;
};

/** The most a card's input and result keep together, as JSON characters:
 * past it, the call's record keeps no data, and the card says so. */
export const CARD_DATA_LIMIT = QUARK_LIMITS.cardDataBytes;

/** What a kept card draws: running, answered, or too large to have kept. */
export type CardShowing =
  | { kind: "running"; input: JsonValue }
  | { kind: "answered"; input: JsonValue; result: JsonValue }
  | { kind: "too-large" };

export function cardShowing(card: ToolCard): CardShowing {
  if (!card.data) return { kind: "too-large" };
  return card.phase === "running"
    ? { kind: "running", input: card.data.input }
    : { kind: "answered", input: card.data.input, result: card.data.result };
}

/** The card of one call, running (no result yet) or answered, with its data
 * when it fits under the cap. */
export function toolCard(
  at: Omit<ToolCard, "data" | "phase">,
  input: JsonValue,
  result: JsonValue | undefined,
): ToolCard {
  if (result === undefined) {
    const data = { input };
    return fits(data) ? { ...at, phase: "running", data } : { ...at, phase: "running" };
  }
  const data = { input, result };
  return fits(data) ? { ...at, data } : at;
}

export const fits = (data: unknown) => JSON.stringify(data).length <= CARD_DATA_LIMIT;

/** The record of a window opened at `view` and `params`, or none where its
 * params aren't JSON or don't fit a card's cap. */
export function openedWindow(
  quark: OpenedWindow["quark"],
  computer: string | undefined,
  view: string | null,
  params: unknown,
): OpenedWindow | undefined {
  const where = computer === undefined ? {} : { computer };
  if (view === null) return { quark, ...where };
  if (!isJsonValue(params) || !fits(params)) return undefined;
  return { quark, ...where, at: { view, params } };
}
