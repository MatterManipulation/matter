import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { operationTool } from "./tool-names.ts";

const target = Schema.Struct({ quark: Schema.NonEmptyString, operation: Schema.NonEmptyString });

/** The tool a call of Matter's quark call (`matter_quark_call`) reaches, by
 * the name Matter serves it under, from the call's input as its engine
 * reported it: the `quark` and `operation` fields, which the endpoint calls
 * exactly. None when the input isn't whole JSON naming both, as one cut at
 * the transcript's cap: the call is then Matter's quark call itself. */
export function quarkCallTool(input: string | undefined): string | undefined {
  if (input === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return undefined;
  }
  const named = Option.getOrUndefined(Schema.decodeUnknownOption(target)(parsed));
  return named && operationTool(named.quark, named.operation);
}
