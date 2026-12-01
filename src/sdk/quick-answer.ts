import * as Schema from "effect/Schema";

/** Bounds on a quark's use of the person's model plan. */
export const QUICK_ANSWER_LIMITS = {
  promptCodePoints: 32_000,
  purposeCodePoints: 200,
  schemaBytes: 16_384,
  waiting: 3,
  seconds: 90,
} as const;

/** A scripted quick-answer request, with the output as JSON Schema, within
 * `QUICK_ANSWER_LIMITS`: the quark's own SDK refuses a larger one before it
 * is sent, and main's channel one that came anyway. */
export const quickAnswerRequestSchema = Schema.Struct({
  prompt: Schema.String.check(Schema.isMaxCodePoints(QUICK_ANSWER_LIMITS.promptCodePoints)),
  schema: Schema.Record(Schema.String, Schema.Unknown).check(
    Schema.makeFilter(
      (schema) =>
        new TextEncoder().encode(JSON.stringify(schema)).length <=
          QUICK_ANSWER_LIMITS.schemaBytes || "A JSON Schema of at most 16 KB",
    ),
  ),
  purpose: Schema.String.check(Schema.isMaxCodePoints(QUICK_ANSWER_LIMITS.purposeCodePoints)),
});
export type QuickAnswerRequest = typeof quickAnswerRequestSchema.Type;
