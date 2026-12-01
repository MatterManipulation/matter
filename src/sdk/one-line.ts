import * as Schema from "effect/Schema";
import { isOneLine } from "./one-line-rule.ts";

/** Text of one line, as a row or an agent's pointer line draws it: no line
 * breaks or other control characters. */
export const oneLine = (max: number) =>
  Schema.String.check(Schema.isMinCodePoints(1))
    .check(Schema.isMaxCodePoints(max))
    .check(Schema.makeFilter(isOneLine, { message: "One line, with no control characters" }));
