import type { CodedEnvelope, Problem } from "../sdk/errors.ts";

/** A problem as an agent reads it: coded, with its own next step where it
 * has one, else the person's. One with no code takes `fallbackCode`, or is
 * none. */
export function envelopeOf(problem: Problem, fallbackCode: string): CodedEnvelope;
export function envelopeOf(problem: Problem): CodedEnvelope | undefined;
export function envelopeOf(
  { code, message, guidance, agentGuidance }: Problem,
  fallbackCode?: string,
): CodedEnvelope | undefined {
  const coded = code || fallbackCode;
  if (!coded) return undefined;
  const next = agentGuidance ?? guidance;
  return { ok: false, code: coded, message, ...(next ? { guidance: next } : {}) };
}
