import * as Schema from "effect/Schema";
import { isJsonValue } from "./json.ts";
import { VIEW_NAME } from "./views.ts";

/** One place in a quark's own window: one of its views and its params, which
 * the quark host checks against the installed view before anything opens.
 * Apart from views.ts, which a quark's window build reads on its own. */
export const placeSchema = Schema.Struct({
  view: Schema.String.check(Schema.isPattern(VIEW_NAME)),
  // What crosses to Matter as JSON: a bigint, a function or a cycle throws here.
  params: Schema.optional(
    Schema.Record(Schema.String, Schema.Unknown).check(
      Schema.makeFilter(isJsonValue, { message: "params must be JSON values" }),
    ),
  ),
});
