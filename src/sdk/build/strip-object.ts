import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

/** An object that drops the keys it doesn't name, inside a decode that refuses
 * unknown keys everywhere else: for what another party writes and may add to
 * (a coded failure's detail, MCP's own objects) within a format that is
 * Matter's and strict. Effect has no such option per object, so this is a
 * transformation from the object with any other keys. */
export function stripObject<const Fields extends Schema.Struct.Fields>(
  schema: Schema.Struct<Fields>,
) {
  const extended = Schema.StructWithRest(schema, [Schema.Record(Schema.String, Schema.Unknown)]);
  return extended.pipe(
    Schema.decodeTo(Schema.toType(schema), {
      decode: SchemaGetter.transform(
        (value) =>
          Object.fromEntries(
            Object.entries(value).filter(([key]) => Object.hasOwn(schema.fields, key)),
          ) as typeof schema.Type,
      ),
      encode: SchemaGetter.transform((value) => value as typeof extended.Type),
    }),
  );
}
