import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { issuesText } from "../errors.ts";

/** Decodes what a build reads, strictly, or throws every problem with it in one line. */
export function decodeBuildSchema<S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  raw: unknown,
): S["Type"] {
  const result = Schema.decodeUnknownResult(schema, { onExcessProperty: "error", errors: "all" })(
    raw,
  );
  if (Result.isFailure(result)) throw new Error(issuesText(result.failure));
  return result.success;
}
