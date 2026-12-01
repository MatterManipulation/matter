import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const uses = Schema.mutable(
  Schema.Array(
    Schema.Tuple([
      Schema.String.check(Schema.isBetweenCodePoints(1, 512)),
      Schema.Struct({
        count: Schema.Int.check(Schema.isGreaterThan(0)),
        last: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
      }),
    ]),
  ),
);
export const readUsesValue = (value: unknown) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(uses, { onExcessProperty: "error" })(value));
