import type { CodedEnvelope } from "./errors.ts";

/** A secret card returns only whether the named key was saved, never its value. */
export type SecretAskReply = { ok: true; set: string } | CodedEnvelope;
