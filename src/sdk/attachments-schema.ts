import * as Schema from "effect/Schema";
import { ATTACHMENT_MAX_BYTES, ATTACHMENTS_PER_MESSAGE } from "./attachments.ts";
import { writtenJsonSchema } from "./written-json-schema.ts";

/** A kept copy's name: the file's own, made one safe path segment, so it
 * names nothing outside its own folder and keeps its extension for the
 * agent's tools. */
export const attachmentName = Schema.String.check(Schema.isMinCodePoints(1))
  .check(Schema.isMaxCodePoints(120))
  .check(
    Schema.makeFilter((value) => !/[/\\\p{Cc}]/u.test(value) && !value.startsWith("."), {
      message: "An attachment's name is one file name",
    }),
  );

/**
 * Something the person attached to a message: a copy Matter keeps at
 * `<home>/agent/attachments/<id>/<name>`, a place made from these two and
 * nothing else. An image is one by its bytes; anything else is a file. A
 * record kept from when a window of Matter's could be attached also names
 * that window, which its message and its agent's turn still say; nothing
 * makes one now.
 */
const attachmentWindowSchema = Schema.Struct({
  id: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(256)),
  title: Schema.String.check(Schema.isMaxCodePoints(256)),
  quark: Schema.NullOr(Schema.String.check(Schema.isMaxCodePoints(256))),
  view: Schema.NullOr(Schema.String.check(Schema.isMaxCodePoints(256))),
  params: Schema.optional(Schema.Unknown),
});

const kept = {
  id: Schema.String.check(Schema.isUUID()),
  name: attachmentName,
  kind: Schema.Literals(["image", "file"]),
  /** Its media type: an image's from its bytes, a file's from its name. */
  type: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(255)),
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).check(
    Schema.isLessThanOrEqualTo(ATTACHMENT_MAX_BYTES),
  ),
};

export const attachmentSchema = Schema.Struct({
  ...kept,
  window: Schema.optional(attachmentWindowSchema),
});

export const attachmentsSchema = Schema.mutable(Schema.Array(attachmentSchema))
  .check(Schema.isMinLength(1))
  .check(Schema.isMaxLength(ATTACHMENTS_PER_MESSAGE));

/**
 * The same records in their JSON form, for a quark's method to take and its
 * state to keep: a field that is absent is left out, and a window's params
 * are JSON. Matter reads them as `attachmentsSchema` when the message is sent.
 */
export const writtenAttachmentsSchema = Schema.Array(
  Schema.Struct({
    ...kept,
    window: Schema.optionalKey(
      Schema.Struct({
        ...attachmentWindowSchema.fields,
        params: Schema.optionalKey(writtenJsonSchema),
      }),
    ),
  }),
)
  .check(Schema.isMinLength(1))
  .check(Schema.isMaxLength(ATTACHMENTS_PER_MESSAGE));
