import * as Schema from "effect/Schema";

/** The most folds kept for one conversation: past it, the first the person touched goes. */
export const FOLDS_KEPT = 500;

const id = Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(1024));
export const keptSchema = Schema.Struct({
  folds: Schema.mutable(Schema.Array(Schema.Tuple([id, Schema.Boolean]))).check(
    Schema.isMaxLength(FOLDS_KEPT),
  ),
  scroll: Schema.optional(Schema.Struct({ row: id, above: Schema.Finite })),
  at: Schema.Finite,
});
