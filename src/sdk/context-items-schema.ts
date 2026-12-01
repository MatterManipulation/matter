import * as Schema from "effect/Schema";
import { CONTEXT_LIMITS } from "./context-items.ts";
import { urlSchema, writtenUrlSchema } from "./url-schema.ts";

const title = Schema.String.check(Schema.isMinCodePoints(1))
  .check(Schema.isMaxCodePoints(CONTEXT_LIMITS.titleChars))
  .check(Schema.makeFilter((value) => !!value.trim()));

/** Absolute on the system it was written on. */
const path = Schema.String.check(Schema.isMinCodePoints(1))
  .check(Schema.isMaxCodePoints(CONTEXT_LIMITS.pathChars))
  .check(Schema.makeFilter((value) => !value.includes("\0"), { message: "A path has no NUL" }));

const link = urlSchema(true).check(Schema.isMaxCodePoints(CONTEXT_LIMITS.urlChars));
const writtenLink = writtenUrlSchema(true).check(Schema.isMaxCodePoints(CONTEXT_LIMITS.urlChars));

const bytes = (text: string) => new TextEncoder().encode(text).length;

const text = Schema.String.check(Schema.isMinCodePoints(1)).check(
  Schema.makeFilter((value) => bytes(value) <= CONTEXT_LIMITS.textBytes, {
    message: `A text item is at most ${CONTEXT_LIMITS.textBytes} bytes`,
  }),
);

/** A file, or a folder (`folder`), by its path. */
const file = Schema.Struct({
  kind: Schema.Literal("file"),
  path,
  title: Schema.optional(title),
  folder: Schema.optional(Schema.Literal(true)),
});

const web = Schema.Struct({
  kind: Schema.Literal("link"),
  url: link,
  title: Schema.optional(title),
});

/** A quoted passage's answer, by its record's ID, where the sent quote takes the person back. */
const source = Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(256));

const words = Schema.Struct({
  kind: Schema.Literal("text"),
  title,
  text,
  source: Schema.optional(source),
});

const fits = <T extends Schema.Top>(schema: T) =>
  schema.check(
    Schema.makeFilter((item) => bytes(JSON.stringify(item)) <= CONTEXT_LIMITS.itemBytes, {
      message: `An item is at most ${CONTEXT_LIMITS.itemBytes} bytes as JSON`,
    }),
  );

/**
 * What a message carries beside its words, set apart as data: a file, a
 * link, or text, such as a passage the person quoted. A quark's live items
 * go as gluons (`gluonRefSchema`), not as these.
 */
export const contextItemSchema = fits(Schema.Union([file, web, words]));

/**
 * The same items in their JSON form, for a quark's method to take and its
 * state to keep: a field that is absent is left out, and a link stays as
 * written. Matter reads them as `contextItemSchema` when the message is sent.
 */
export const writtenContextItemSchema = fits(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("file"),
      path,
      title: Schema.optionalKey(title),
      folder: Schema.optionalKey(Schema.Literal(true)),
    }),
    Schema.Struct({
      kind: Schema.Literal("link"),
      url: writtenLink,
      title: Schema.optionalKey(title),
    }),
    Schema.Struct({
      kind: Schema.Literal("text"),
      title,
      text,
      source: Schema.optionalKey(source),
    }),
  ]),
);

export type Quote = typeof words.Type;
