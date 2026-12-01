import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

/** A URL as it was written: checked, never changed, so it crosses and is
 * kept as JSON. `httpOnly` takes http and https alone, written with their
 * two slashes. */
export const writtenUrlSchema = (httpOnly = false) =>
  Schema.String.check(
    Schema.makeFilter(
      (value) => {
        const trimmed = value.trim();
        if (!URL.canParse(trimmed)) return false;
        return (
          !httpOnly ||
          (/^https?:\/\//i.test(trimmed) && /^https?:$/.test(new URL(trimmed).protocol))
        );
      },
      { message: "Expected a valid URL" },
    ),
  );

/** A URL as the URL parser reads it, kept as written but for what the parser
 * ignores: the space around it, and tabs and line breaks inside it (a link
 * pasted across lines). */
export const urlSchema = (httpOnly = false) =>
  writtenUrlSchema(httpOnly).pipe(
    Schema.decodeTo(Schema.String, {
      decode: SchemaGetter.transform((value) => value.trim().replace(/[\t\n\r]/g, "")),
      encode: SchemaGetter.transform((value) => value),
    }),
  );
