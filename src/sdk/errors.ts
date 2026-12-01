import { ENVELOPE_KEYS, isCodedFailure, matterFailureOf } from "./coded-error.ts";
import { isJsonValue, type JsonValue } from "./json.ts";
import { WIRE_TEXT_MAX } from "./limits.ts";

export * from "./problems.ts";

/** A failure as it crosses from one process to another (a quark's, main,
 * the window): its message, and a coded failure's code, guidance and detail. */
export interface WireFailure {
  message: string;
  code?: string;
  guidance?: string;
  agentGuidance?: string;
  detail?: JsonValue;
}

export { WIRE_TEXT_MAX } from "./limits.ts";

const WIRE_CODE_MAX = 128;
const clip = (text: string) =>
  text.length > WIRE_TEXT_MAX ? `${text.slice(0, WIRE_TEXT_MAX - 1)}…` : text;

/** A thrown value as it crosses to another process: a coded failure with
 * its code, guidance and detail, which the other side raises again;
 * anything else as its message. */
export function failureOf(error: unknown): WireFailure {
  const message = clip(error instanceof Error ? error.message : String(error));
  if (!isCodedFailure(error) || error.code.length > WIRE_CODE_MAX) return { message };
  const { code, guidance, agentGuidance, detail } = error;
  return {
    message,
    code,
    ...(guidance !== undefined ? { guidance: clip(guidance) } : {}),
    ...(agentGuidance !== undefined ? { agentGuidance: clip(agentGuidance) } : {}),
    ...(detail !== undefined && isJsonValue(detail) ? { detail } : {}),
  };
}

/** A failure from another process, raised as it was thrown there: coded,
 * with its guidance and its detail (minus any field the envelope owns) when
 * it was coded, a plain `Error` otherwise. */
export function failureError(failure: Omit<WireFailure, "detail"> & { detail?: unknown }): Error {
  if (!failure.code) return new Error(failure.message);
  const { detail } = failure;
  const safe =
    detail && typeof detail === "object" && !Array.isArray(detail)
      ? Object.fromEntries(
          Object.entries(detail).filter(
            ([key]) => !(ENVELOPE_KEYS as readonly string[]).includes(key),
          ),
        )
      : undefined;
  return matterFailureOf({
    code: failure.code,
    message: failure.message,
    ...(failure.guidance ? { guidance: failure.guidance } : {}),
    ...(failure.agentGuidance ? { agentGuidance: failure.agentGuidance } : {}),
    ...(safe ? { detail: safe } : {}),
  });
}
