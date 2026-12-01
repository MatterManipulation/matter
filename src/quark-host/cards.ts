import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { CallShows } from "../agent/protocol.ts";
import { toolCard } from "../sdk/cards.ts";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import type { ConversationAddress } from "../sdk/conversations.ts";
import { issuesText } from "../sdk/errors.ts";
import { GLUON_LIMITS, GLUONS_META, type GluonRef, gluonKey } from "../sdk/gluons.ts";
import { gluonItemSchema } from "../sdk/gluons-schema.ts";
import type { JsonValue } from "../sdk/json.ts";
import { isJsonValue } from "../sdk/json.ts";
import { codedFailureIn } from "../sdk/mcp-results.ts";
import { type AgentTool, AgentTools } from "./agent-tools.ts";
import { type AgentGone, type Caller, toolCallerFor } from "./callers.ts";
import { OwnAgents, type PortFailure } from "./ports.ts";
import { QuarkLogs } from "./quark-log.ts";

/** Where a call is when it shows: started and running, answered with the
 * tool's own result, or ended without one (cancelled, interrupted, declined). */
export type CallMoment = "running" | { result: CallToolResult } | "ended";

/** What the place of a card that drew while its call ran says once the call
 * ended with no answer to draw: the coded failure's own message (declined,
 * cancelled, timed out), or Matter's words where there is none. */
function goneLine(moment: Exclude<CallMoment, "running">): string {
  if (moment === "ended") return "It stopped before it answered.";
  return codedFailureIn(moment.result)?.message ?? "It failed before it answered.";
}

/** Whether a call's answer is a failure: an error, or a coded refusal. */
const failed = (result: CallToolResult) =>
  result.isError === true || codedFailureIn(result) !== undefined;

/** Whether `tool`'s card draws while its call runs (`running` on its view). */
export const drawsRunning = ({ quark, operation }: AgentTool) =>
  operation.card !== undefined && quark.manifest.cards?.[operation.card]?.running === true;

/**
 * What a quark tool's call `call` shows under it, and the conversation it
 * goes to: its card, when the tool names one and answered with its own
 * structured result, and the quark's own items its handler attached
 * (`Call.attach({ gluon })`, carried as `GLUONS_META`). A card that draws while the call runs shows from its
 * start, with no result, and goes (`card: null`) when the call ends with no
 * answer to draw, saying why (`ended`) when it failed, was declined,
 * cancelled or stopped. An agent outside Matter has no conversation here: its
 * client draws the card itself, from the tool's MCP App.
 */
export const shownOf = (
  tool: AgentTool,
  caller: Caller,
  call: string,
  input: unknown,
  moment: CallMoment,
): Effect.Effect<
  { to: ConversationAddress; shows: CallShows } | undefined,
  PortFailure | AgentGone,
  AgentTools | QuarkLogs | OwnAgents
> =>
  Effect.gen(function* () {
    if (caller.kind !== "agent") return undefined;
    const { quark, operation } = tool;
    const view = operation.card;
    const running = drawsRunning(tool);
    const answer = typeof moment === "object" && !failed(moment.result) ? moment.result : undefined;
    const marked = answer ? markedGluons(quark, answer._meta?.[GLUONS_META]) : { gluons: [] };
    if ("problem" in marked)
      yield* (yield* QuarkLogs).write(
        quark.manifest.id,
        "error",
        `A tool's answer marked gluons Matter can't show: ${marked.problem}`,
        undefined,
      );
    const gluons = "gluons" in marked && marked.gluons.length ? marked.gluons : undefined;
    const revision = yield* (yield* AgentTools).revisionOf(quark.installation);
    const structured = answer?.structuredContent;
    const drawn = view !== undefined && revision !== undefined && isJsonValue(input);
    /** Answered, running, or gone (`null`), or none to show. */
    const result: JsonValue | "running" | null | undefined = !drawn
      ? undefined
      : answer && isJsonValue(structured)
        ? structured
        : !running
          ? undefined
          : moment === "running"
            ? "running"
            : null;
    if (result === undefined && !gluons) return undefined;
    // The life of the agent that made the call: one made again under its key never shows it.
    const to = caller.conversation;
    if (result === undefined || !view || !revision) return gluons && { to, shows: { gluons } };
    if (result === null) {
      // An answer it can't draw takes it away with nothing to say.
      const ended = moment !== "running" && !answer ? { ended: goneLine(moment) } : {};
      return { to, shows: { card: null, ...ended, ...(gluons ? { gluons } : {}) } };
    }
    const title = quark.manifest.cards?.[view]?.title;
    const at = {
      quark: { id: quark.manifest.id, title: quark.manifest.title },
      view,
      ...(title ? { title } : {}),
      revision,
      caller: yield* toolCallerFor(caller, quark.installation, (yield* OwnAgents).describe),
      call,
    };
    const card = toolCard(at, input as JsonValue, result === "running" ? undefined : result);
    return { to, shows: { card, ...(gluons ? { gluons } : {}) } };
  });

const markSchema = Schema.mutable(Schema.Array(gluonItemSchema)).check(
  Schema.isMaxLength(GLUON_LIMITS.carried),
);

/**
 * The gluons a tool's answer marked, stamped as its quark's own: none
 * marked, each kind one it offers, each once, or why the mark can't be shown,
 * which is the quark's mistake and never the agent's.
 */
export function markedGluons(
  quark: Pick<QuarkDescriptor, "manifest" | "installation">,
  mark: unknown,
): { gluons: GluonRef[] } | { problem: string } {
  if (mark === undefined) return { gluons: [] };
  const parsed = Schema.decodeUnknownResult(markSchema, { onExcessProperty: "error" })(mark);
  if (!Result.isSuccess(parsed))
    return {
      problem: `${GLUONS_META} takes at most ${GLUON_LIMITS.carried} of the quark's own items: ${issuesText(parsed.failure)}`,
    };
  const offered = quark.manifest.gluons ?? {};
  const strange = parsed.success.find((item) => !Object.hasOwn(offered, item.kind));
  if (strange) return { problem: `${JSON.stringify(strange.kind)} isn't a gluon kind it offers` };
  const owner = {
    id: quark.manifest.id,
    installation: quark.installation,
    title: quark.manifest.title,
  };
  const gluons = parsed.success.map((item) => ({ quark: owner, ...item }));
  if (new Set(gluons.map(gluonKey)).size !== gluons.length)
    return { problem: "it names one item twice" };
  return { gluons };
}
