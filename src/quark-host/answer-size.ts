import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";
import { QUARK_LIMITS } from "../sdk/limits.ts";
import { failureContent } from "../sdk/mcp-results.ts";

/** How large an answer is, for each limit a call's answer meets: as JSON,
 * and as it fills an agent's context. A tool's answer and a task's are held
 * to the same. */
export const jsonBytes = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value ?? null), "utf8");

/** The bytes of an answer as it fills the agent's context: a text part's and
 * an embedded file's text as the agent reads it, everything else as the JSON
 * it arrives in, and none of the bytes of its images, audio and embedded
 * files, which only the call's own limit bounds. */
export function contextBytes(result: unknown): number {
  const { content, ...rest } = (result ?? {}) as { content?: unknown };
  const parts: unknown[] = Array.isArray(content) ? content : [];
  return parts.reduce<number>((total, part) => total + partBytes(part), jsonBytes(rest));
}
function partBytes(part: unknown): number {
  const record = (part ?? {}) as Record<string, unknown>;
  if (record.type === "image" || record.type === "audio") {
    const { data: _bytes, ...described } = record;
    return jsonBytes(described);
  }
  if (record.type === "text" && typeof record.text === "string")
    return Buffer.byteLength(record.text, "utf8") + jsonBytes({ ...record, text: "" });
  if (record.type !== "resource" || typeof record.resource !== "object" || record.resource === null)
    return jsonBytes(record);
  const { blob: _blob, ...described } = record.resource as Record<string, unknown>;
  return typeof described.text === "string"
    ? Buffer.byteLength(described.text, "utf8") +
        jsonBytes({ ...record, resource: { ...described, text: "" } })
    : jsonBytes({ ...record, resource: described });
}

/** A result past a limit, in the words for a read (`answered`) and for a
 * write (`ran`). The call has run by then: a write's refusal says so, with
 * `detail.effect`, since calling it again would act again. */
class ResultTooLarge extends matterFailure<ResultTooLarge>()("RESULT_TOO_LARGE", {
  fields: { description: Schema.String, effect: Schema.optionalKey(Schema.Literal("write")) },
  unsent: ["description"],
  message: ({ description }) => description,
  guidance: ({ effect }) =>
    effect === "write"
      ? "Check what it changed before calling it again."
      : "Ask for less where the tool takes a narrower input, a page or a query; where it takes none, tell the person this answer is too large to read.",
}) {}
const pastLimit = (answered: string, ran: string, effect?: "read" | "write") =>
  effect === "write"
    ? new ResultTooLarge({ description: ran, effect })
    : new ResultTooLarge({ description: answered });

/** Refuses a result of more than `limit` bytes, saying both sizes. */
export function tooLarge(what: string, bytes: number, limit: number, effect?: "read" | "write") {
  if (bytes <= limit) return;
  const kb = (count: number) => `${Math.ceil(count / 1024)} KB`;
  const most = `at most ${kb(limit)} goes through.`;
  throw pastLimit(
    `${what} answered ${kb(bytes)}; ${most}`,
    `${what} ran, but its answer was ${kb(bytes)}; ${most}`,
    effect,
  );
}

/** Refuses a call that attached more than `limit` of `things` ("images"),
 * saying both counts. */
export function tooMany(things: string, count: number, limit: number, effect?: "read" | "write") {
  if (count <= limit) return;
  const most = `at most ${limit} go through.`;
  throw pastLimit(
    `The call attached ${count} ${things}; ${most}`,
    `The call ran, but attached ${count} ${things}; ${most}`,
    effect,
  );
}

/** `result` within the bounds every answer an agent reads meets, or its
 * refusal: as Matter's tools answer and as a task's call ends, whichever way
 * it came. */
export function boundedResult(
  what: string,
  effect: "read" | "write",
  result: CallToolResult,
): CallToolResult {
  try {
    tooLarge(what, jsonBytes(result), QUARK_LIMITS.resultBytes, effect);
    tooLarge(what, contextBytes(result), QUARK_LIMITS.agentResultBytes, effect);
    return result;
  } catch (refused) {
    return failureContent(refused);
  }
}
