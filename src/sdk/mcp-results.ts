import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { isCodedFailure } from "./coded-error.ts";
import type { CodedEnvelope } from "./errors.js";
import { codedFailureSchema } from "./problems-schema.ts";

/** A result of one text part, the shape most tool results take. */
const oneText = (text: string) => ({ content: [{ type: "text" as const, text }] });

export function jsonContent(data: unknown) {
  return oneText(JSON.stringify(data));
}

/** Prose as the result itself, not JSON-encoded, for a tool whose answer is
 * the text, such as a markdown guide. */
export function textContent(text: string) {
  return oneText(text);
}

/** An image as an MCP `image` part, base64 with its MIME type: how a capture
 * reaches the agent with no further read. */
export function imageContent(data: string, mimeType: string) {
  return { content: [{ type: "image" as const, data, mimeType }] };
}

function errorContent(message: string) {
  return { ...oneText(JSON.stringify({ error: message })), isError: true as const };
}

/** A failure as the tool's result: coded when it was expected, an error otherwise. */
export function failureContent(err: unknown) {
  return codedResult(err) ?? errorContent(err instanceof Error ? err.message : String(err));
}

/** An expected failure as the tool's result: `{ ok:false, code, message,
 * guidance?, ...detail }`, the one shape agents branch on. Undefined for an
 * unexpected failure, which stays an error. */
export function codedResult(err: unknown) {
  // A raw error's `code` is never trusted here: a database or query error
  // passing through a tool is not a domain outcome.
  if (!isCodedFailure(err)) return undefined;
  // An agent's next step is its own where it has one, else the person's.
  const next = err.agentGuidance ?? err.guidance;
  // The envelope's own fields after the detail, so no detail key, however
  // it was built, can shadow them; guidance last, as part of that contract.
  return jsonContent({
    ...err.detail,
    ok: false as const,
    code: err.code,
    message: err.message,
    ...(next === undefined ? {} : { guidance: next }),
  });
}

/** The coded failure a tool's result carries, as `codedResult` made it. */
export function codedFailureIn(result: Pick<CallToolResult, "content">): CodedEnvelope | undefined {
  const first = result.content[0];
  if (first?.type !== "text") return undefined;
  try {
    const parsed = Schema.decodeUnknownResult(codedFailureSchema, { onExcessProperty: "error" })(
      JSON.parse(first.text),
    );
    return Result.isSuccess(parsed) ? parsed.success : undefined;
  } catch {
    return undefined;
  }
}
