import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

/** Upstream messages tolerate unknown fields; loose records retain them. */
export function parse<S extends Schema.ConstraintDecoder<unknown>>(schema: S, input: unknown) {
  const result = Schema.decodeUnknownResult(schema)(input);
  return Result.isSuccess(result)
    ? { success: true as const, data: result.success }
    : { success: false as const, data: undefined, error: result.failure };
}
